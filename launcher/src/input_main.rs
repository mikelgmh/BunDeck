//! `bundeck-input` — captura teclados/numpads por dispositivo y habla con el
//! daemon por NDJSON en stdio.
//!
//! Protocolo (CONGELADO, ver `input::proto`):
//! - stdout (solo protocolo, jamás logs): `hello`, `devices`, `key`,
//!   `grab-result`, `perm` (y `pong` aditivo como respuesta a `ping`).
//! - stdin: `{"c":"list"}`, `{"c":"grab","dev":"<id>","swallow":true}`,
//!   `{"c":"grab","dev":"<id>","swallow":true,"usages":[89,90]}`,
//!   `{"c":"release","dev":"<id>"}`, `{"c":"ping"}`.
//!   (`usages` ausente = legacy/todo; presente incluso vacío = solo esos.)
//! - stderr: log humano.
//!
//! Ciclo de vida: al arrancar emite `hello` + `devices` (+ `perm` si el SO ya
//! informa de un problema). Vigila conexiones/desconexiones re-emitiendo
//! `devices` cuando cambia la lista. Al morir (stdin cerrado = el daemon nos
//! suelta, o SIGTERM) suelta todos los grabs y sale con 0.
//!
//! Uso manual:
//! ```sh
//! bundeck-input
//! {"c":"list"}
//! {"c":"grab","dev":"<id>","swallow":true}
//! ```

mod input;

use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use input::proto::{InCmd, OutEvent};
use input::{devices_fingerprint, now_ms};

fn emit(line: &str) {
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

fn log(msg: impl AsRef<str>) {
    eprintln!("[bundeck-input] {}", msg.as_ref());
}

/// Re-emite `perm` cuando el estado del SO cambia (p. ej. el hook
/// `WH_KEYBOARD_LL` de Windows solo se instala al primer grab con swallow:
/// si falla, el daemon y la UI deben ver `perm hook=denied` aunque el
/// arranque fuera limpio). Sin cambios no emite nada.
fn sync_perms(backend: &mut Box<dyn input::Backend>, last: &mut Vec<input::PermInfo>) {
    let cur = backend.perm_probe();
    for p in input::perm_diff(last, &cur) {
        emit(&OutEvent::perm(&p).to_line());
    }
    *last = cur;
}

fn main() {
    let mut backend = input::create_backend();

    emit(&OutEvent::hello().to_line());

    let devs = backend.list();
    let mut last_perms: Vec<input::PermInfo> = Vec::new();
    for p in backend.perm_probe() {
        emit(&OutEvent::perm(&p).to_line());
        last_perms.push(p);
    }
    emit(&OutEvent::devices(&devs).to_line());
    let mut last_fp = devices_fingerprint(&devs);
    let mut last_scan = Instant::now();

    // Lector de stdin en hilo aparte: la línea se parsea allí y el bucle
    // principal (dueño del backend y de stdout) la consume sin bloquear.
    enum StdinMsg {
        Cmd(String),
        Eof,
    }
    let (tx, rx) = mpsc::channel::<StdinMsg>();
    std::thread::Builder::new()
        .name("bundeck-input-stdin".into())
        .spawn(move || {
            let stdin = std::io::stdin();
            for line in stdin.lock().lines() {
                match line {
                    Ok(l) => {
                        if tx.send(StdinMsg::Cmd(l)).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = tx.send(StdinMsg::Eof);
        })
        .ok();

    log("listo (protocolo 0.1.0)");
    let mut running = true;
    while running {
        // 1. Comandos del daemon.
        for msg in rx.try_iter() {
            match msg {
                StdinMsg::Eof => {
                    log("stdin cerrado: el daemon nos soltó; liberando grabs");
                    running = false;
                    break;
                }
                StdinMsg::Cmd(line) => match InCmd::parse(&line) {
                    None => {}
                    Some(Ok(cmd)) => match cmd {
                        InCmd::List => {
                            let devs = backend.list();
                            last_fp = devices_fingerprint(&devs);
                            last_scan = Instant::now();
                            emit(&OutEvent::devices(&devs).to_line());
                        }
                        InCmd::Grab { dev, swallow, usages } => {
                            let ok = backend.grab(&dev, swallow, usages);
                            log(if ok {
                                format!("grab {dev} swallow={swallow}")
                            } else {
                                format!("grab {dev} FALLIDO (id desconocido o sin permiso)")
                            });
                            emit(&OutEvent::grab_result(&dev, ok).to_line());
                            sync_perms(&mut backend, &mut last_perms);
                        }
                        InCmd::Release { dev } => {
                            backend.release(&dev);
                            log(format!("release {dev}"));
                            sync_perms(&mut backend, &mut last_perms);
                        }
                        InCmd::Ping => {
                            emit(&OutEvent::Pong { ts: now_ms() }.to_line());
                        }
                    },
                    Some(Err(e)) => {
                        log(format!("línea stdin inválida (ignorada): {e}"));
                    }
                },
            }
        }
        if !running {
            break;
        }

        // 2. Teclas pendientes.
        for k in backend.poll() {
            emit(&OutEvent::key(&k).to_line());
        }

        // 3. Re-scan de hotplug cada 2 s; re-emite `devices` si cambia.
        if last_scan.elapsed() >= Duration::from_secs(2) {
            last_scan = Instant::now();
            let devs = backend.list();
            let fp = devices_fingerprint(&devs);
            if fp != last_fp {
                last_fp = fp;
                log(format!("cambio de dispositivos: {} ahora", devs.len()));
                emit(&OutEvent::devices(&devs).to_line());
            }
            // El estado del hook puede degradarse en caliente (Windows lo
            // retira si el hilo tarda): se re-emite si cambió.
            sync_perms(&mut backend, &mut last_perms);
        }

        // 4. Bomba de mensajes del SO (necesaria para el hook en Windows).
        backend.pump_messages();

        std::thread::sleep(Duration::from_millis(10));
    }

    backend.release_all();
    log("fin");
}
