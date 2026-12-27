//! `bundeck-input` — captures keyboards/numpads per device and talks to the
//! daemon over NDJSON on stdio.
//!
//! Protocol (FROZEN, see `input::proto`):
//! - stdout (protocol only, never logs): `hello`, `devices`, `key`,
//!   `grab-result`, `perm` (plus additive `pong` as the reply to `ping`).
//! - stdin: `{"c":"list"}`, `{"c":"grab","dev":"<id>","swallow":true}`,
//!   `{"c":"grab","dev":"<id>","swallow":true,"usages":[89,90]}`,
//!   `{"c":"release","dev":"<id>"}`, `{"c":"ping"}`.
//!   (`usages` absent = legacy/everything; present, even empty = only those.)
//! - stderr: human log.
//!
//! Lifecycle: on startup it emits `hello` + `devices` (+ `perm` if the OS already
//! reports a problem). It watches connections/disconnections, re-emitting
//! `devices` when the list changes. On exit (stdin closed = the daemon
//! releases us, or SIGTERM) it releases all grabs and exits 0.
//!
//! Manual use:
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

/// Re-emits `perm` when the OS state changes (e.g. the Windows
/// `WH_KEYBOARD_LL` hook is only installed on the first grab with swallow:
/// if it fails, the daemon and the UI must see `perm hook=denied` even if
/// startup was clean). Emits nothing when unchanged.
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

    // stdin reader on its own thread: the line is parsed there and the
    // main loop (owner of the backend and stdout) consumes it without blocking.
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
        // 1. Daemon commands.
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

        // 2. Pending keys.
        for k in backend.poll() {
            emit(&OutEvent::key(&k).to_line());
        }

        // 3. Hotplug re-scan every 2 s; re-emits `devices` on change.
        if last_scan.elapsed() >= Duration::from_secs(2) {
            last_scan = Instant::now();
            let devs = backend.list();
            let fp = devices_fingerprint(&devs);
            if fp != last_fp {
                last_fp = fp;
                log(format!("cambio de dispositivos: {} ahora", devs.len()));
                emit(&OutEvent::devices(&devs).to_line());
            }
            // The hook state can degrade at runtime (Windows
            // removes it if the thread is slow): re-emit on change.
            sync_perms(&mut backend, &mut last_perms);
        }

        // 4. OS message pump (required for the hook on Windows).
        backend.pump_messages();

        std::thread::sleep(Duration::from_millis(10));
    }

    backend.release_all();
    log("fin");
}
