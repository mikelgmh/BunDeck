//! BunDeck launcher — tray ligero headless (sin ventana GPUI).
//!
//! Responsabilidades del proceso:
//! - Asegurar que el daemon gestionado está corriendo (spawn si hace falta).
//! - Icono de bandeja en Windows (`tray.rs`): abrir el panel web en el
//!   navegador, iniciar/detener/reiniciar el daemon, buscar actualizaciones
//!   y salir. Sin ventana propia: el panel visual vive en la web.
//! - Autostart del SO según los settings del daemon (`autostart.rs`).
//!   La web (`SettingsDialog` → `system.autostart` / `system.start_minimized`)
//!   es el interruptor; aquí solo se aplica al SO. Sin esa sincronización el
//!   "iniciar con el sistema" del front no haría nada.
//! - Hotkeys globales (`shortcuts.rs`), login de Spotify bajo demanda y
//!   auto-update gestionado (`updater.rs` + `bundeck-updater`).
//!
//! Sin rastro de terminal en release (`windows_subsystem = "windows"`;
//! en dev se conserva la consola para los logs).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod autostart;
mod capture;
mod instance;
mod monitor;
mod shortcuts;
mod strings;
mod tray;
pub mod updater;
mod update_notify;

use std::fs::OpenOptions;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// Petición de actualización del front (la escribe el daemon).
/// El tray la consume y la borra: `{"action":"check"|"download"|"apply","version":"1.2.3"}`.
const UPDATE_REQUEST_FILE: &str = "update-request.json";
/// Estado de actualización para el front (lo escribe el tray, lo lee el daemon).
const UPDATE_STATUS_FILE: &str = "update-status.json";

/// El front pidió un chequeo de updates (tray o `update-request.json`).
static CHECK_REQUESTED: AtomicBool = AtomicBool::new(false);
/// El daemon debe seguir en marcha (false tras "Detener" del tray).
static EXPECT_RUNNING: AtomicBool = AtomicBool::new(true);
/// Notificador de globos del tray para el hilo de fondo (se fija al arrancar
/// el tray; sin HWND los globos son no-op).
static NOTIFIER: OnceLock<tray::TrayNotifier> = OnceLock::new();

/// Globo del tray si hay notificador (best-effort, nunca falla el bucle).
fn notify_balloon(manual: bool, ev: &update_notify::UpdateNotice) {
    let Some((title, body)) = update_notify::balloon_for(manual, ev) else {
        return;
    };
    if let Some(n) = NOTIFIER.get() {
        n.balloon(&title, &body);
    }
}

fn auto_updates_enabled() -> bool {
    std::env::var("DEV_MODE").as_deref() != Ok("true")
}

fn launcher_version() -> Option<String> {
    option_env!("BUNDECK_VERSION")
        .filter(|version| !version.trim().is_empty())
        .map(str::to_string)
}

/// ¿Pide el usuario la versión y salir? (`--version` / `-V`).
/// Lo usa el gate fail-fast de CI igual que `bundeck-daemon --version`:
/// un binario que mienta sobre su versión no debe publicarse.
pub fn is_version_flag(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| a == "--version" || a == "-V")
}

/// Línea `--version`: versión horneada (build.rs) o "dev".
pub fn launcher_version_line() -> String {
    match launcher_version() {
        Some(v) => format!("bundeck-launcher {v}"),
        None => "bundeck-launcher dev".to_string(),
    }
}

/// Log persistente: en release no hay consola y el log en memoria se pierde
/// cuando el launcher es reemplazado por el self-update.
fn persist_update_log(message: &str) {
    let path = updater::user_data_dir().join("launcher-update.log");
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_secs())
            .unwrap_or_default();
        let _ = writeln!(file, "{now} {message}");
    }
}

/// ¿Hay que descargar/aplicar `latest` teniendo `active.json` en `active`?
/// Falso si ya es la activa aunque el daemon responda con otra versión: en
/// ese caso el daemon es viejo o ajeno (p. ej. de desarrollo ocupando los
/// puertos) y hay que re-spawnearlo, no re-aplicar (evita el bucle
/// aplicar -> salir -> aplicar donde el panel se abría y se cerraba solo).
fn update_apply_needed(active: Option<&str>, latest: &str) -> bool {
    active != Some(latest)
}

/// ¿Hay que reiniciar el daemon gestionado porque no coincide con la
/// versión ya activa?
fn daemon_restart_needed(
    active: Option<&str>,
    latest: &str,
    installed: Option<&str>,
) -> bool {
    active == Some(latest) && installed != Some(latest)
}

/// Use the older of the launcher and daemon versions so a partially updated
/// installation still receives the complete release bundle.
fn oldest_component_version(daemon: &str) -> String {
    match launcher_version() {
        Some(launcher) if updater::is_newer(&launcher, daemon) => launcher,
        _ => daemon.to_string(),
    }
}

/// Estado resumido para el front (vía daemon `GET /api/v1/update/status`).
/// Best-effort: nunca debe fallar el bucle principal por esto.
fn write_update_status(status: &serde_json::Value) {
    let root = updater::install_root();
    let tmp = root.join(format!("{UPDATE_STATUS_FILE}.tmp"));
    let dest = root.join(UPDATE_STATUS_FILE);
    if let Ok(data) = serde_json::to_string(status) {
        if std::fs::write(&tmp, data).is_ok() {
            let _ = std::fs::remove_file(&dest);
            let _ = std::fs::rename(&tmp, &dest);
        }
    }
}

/// Petición del front escrita por el daemon. Se consume (borra) al leerla.
fn take_update_request() -> Option<serde_json::Value> {
    let path = updater::install_root().join(UPDATE_REQUEST_FILE);
    let raw = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    serde_json::from_str(&raw).ok()
}

/// Actualización íntegra descargada, pendiente de instalar al reiniciar.
fn pending_complete_version() -> Option<String> {
    let pending = updater::pending_update_version()?;
    let root = updater::install_root();
    updater::staged_update_is_complete(&root, &pending).then_some(pending)
}

/// ¿Hay un update a medias o un self-update en curso?
/// Mientras sea true, una segunda instancia debe salir en silencio en vez de
/// ofrecer "cerrar y arrancar" (mataría al recién relanzado por el helper).
fn update_in_progress_suspected() -> bool {
    let root = updater::install_root();
    if updater::self_update_in_progress(&root) {
        return true;
    }
    pending_complete_version().is_some()
}

/// ¿El PID parece el launcher (no un PID reutilizado)? Comprueba la línea de
/// comandos: debe mencionar bundeck-launcher.
#[cfg(windows)]
fn is_launcher_process(pid: u32) -> bool {
    use std::os::windows::process::CommandExt;
    let filter = format!("ProcessId = {pid}");
    let script = format!(
        "$p=Get-CimInstance Win32_Process -Filter '{filter}'; \
         if ($p -and $p.CommandLine -match '(?i)bundeck-launcher') {{ 'yes' }}"
    );
    std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(0x08000000)
        .output()
        .map(|output| String::from_utf8_lossy(&output.stdout).trim() == "yes")
        .unwrap_or(false)
}

#[cfg(windows)]
fn terminate_process(pid: u32) -> bool {
    use std::os::windows::process::CommandExt;
    // Sin /T a propósito: /T mataría también al daemon recién actualizado
    // (el flujo Restart del update lo quiere conservar).
    std::process::Command::new("taskkill")
        .args(["/PID".to_string(), pid.to_string(), "/F".to_string()])
        .creation_flags(0x08000000)
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

/// Reemplazo explícito (`--replace`): cierra la instancia anterior y sigue.
/// Es la única vía que mata a otra instancia, y nunca la usa el arranque
/// normal (ver `acquire_single_instance_headless`): así desaparece el bucle
/// "ya ejecutándose → Sí → vuelve a salir".
#[cfg(windows)]
fn explicit_replace_previous() {
    match instance::InstanceLock::acquire() {
        Ok(lock) if lock.is_owner() => {}
        Ok(lock) => {
            let pid = lock.existing_instance().map(|m| m.pid);
            drop(lock);
            if let Some(pid) = pid {
                if instance::is_process_alive(pid) && is_launcher_process(pid) {
                    eprintln!("[launcher] --replace: cerrando instancia anterior (PID {pid}).");
                    let _ = monitor::shutdown_daemon();
                    terminate_process(pid);
                    for _ in 0..60 {
                        match instance::InstanceLock::acquire() {
                            Ok(next) if next.is_owner() => {
                                std::mem::forget(next);
                                return;
                            }
                            Ok(next) => drop(next),
                            Err(_) => {}
                        }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    eprintln!("[launcher] --replace: la instancia anterior no liberó el control.");
                }
            }
        }
        Err(e) => eprintln!("[launcher] --replace: no se pudo comprobar la instancia: {e}"),
    }
}

/// Adquiere la instancia única SIN diálogos y SIN matar a nadie.
///
/// - Lock libre → `Some` (somos los dueños).
/// - Lock ocupado + update en curso → `None` (salir en silencio: el helper
///   del self-update acaba de relanzar y matarlo rompería la actualización).
/// - Lock ocupado + dueño vivo → `None` (la anterior sigue mandando; el
///   llamador abre el navegador si fue arranque manual y sale).
/// - Metadata stale (PID muerto) → espera breve y reintenta; si se libera,
///   `Some`, si no, `None` (nunca taskkill a ciegas).
fn acquire_single_instance_headless() -> Option<instance::InstanceLock> {
    match instance::InstanceLock::acquire() {
        Ok(lock) if lock.is_owner() => Some(lock),
        Ok(lock) => {
            if update_in_progress_suspected() {
                eprintln!("[launcher] actualización en curso: saliendo sin interferir.");
                persist_update_log("Segunda instancia durante update: salida silenciosa.");
                return None;
            }
            if let Some(existing) = lock.existing_instance() {
                if !instance::is_process_alive(existing.pid) {
                    // Stale: el dueño murió sin liberar. Espera a que el SO
                    // libere el mutex y reintenta, sin matar nada.
                    drop(lock);
                    for _ in 0..30 {
                        std::thread::sleep(Duration::from_millis(200));
                        match instance::InstanceLock::acquire() {
                            Ok(next) if next.is_owner() => return Some(next),
                            Ok(next) => drop(next),
                            Err(_) => {}
                        }
                    }
                    eprintln!("[launcher] otra instancia conserva el control; saliendo.");
                    return None;
                }
                eprintln!(
                    "[launcher] ya en ejecución (PID {}); esta copia sale.",
                    existing.pid
                );
            } else {
                eprintln!("[launcher] ya en ejecución; esta copia sale.");
            }
            None
        }
        Err(error) => {
            eprintln!("[launcher] no se pudo comprobar la instancia: {error}");
            None
        }
    }
}

/// Decisión pura (testeable): ¿debe la segunda instancia abrir el navegador?
/// Nunca: abrir una URL huérfana contra un daemon que no es el nuestro deja
/// el "navegador abierto pero desconectado". La instancia dueña ya gestiona
/// el panel; la segunda sale en silencio (enfocar la existente sería ideal,
/// pero abrir URL ciega está prohibido).
pub fn second_instance_should_open_browser(_minimized: bool) -> bool {
    false
}

/// Abre el panel web (best-effort), pero NUNCA a ciegas y NUNCA contra una
/// API rancia: si la versión en uso difiere de `active.json` (zombie o exe
/// sin reemplazar), no se abre el navegador; se registra el motivo en
/// `launcher-update.log` y se expone en `update-status.json` (el front lo
/// enseña vía `/api/v1/update/status` en vez de declararse "conectado").
fn open_dashboard() {
    let expected = monitor::expected_daemon_version();
    let installed = monitor::installed_version();
    if !monitor::dashboard_open_allowed(expected.as_deref(), installed.as_deref()) {
        let msg = format!(
            "Panel NO abierto: {}",
            monitor::stale_status_error(
                expected.as_deref().unwrap_or("?"),
                installed.as_deref().unwrap_or("?"),
            )
        );
        eprintln!("[launcher] {msg}");
        persist_update_log(&msg);
        write_update_status(&serde_json::json!({
            "stage": "Panel bloqueado: versión fantasma.",
            "done": false,
            "error": monitor::stale_status_error(
                expected.as_deref().unwrap_or("?"),
                installed.as_deref().unwrap_or("?"),
            ),
            "staged_version": null,
        }));
        return;
    }
    if !monitor::wait_for_dashboard_ready(15) {
        let msg = "Panel no abierto: el daemon no confirmó API Ok en ~15s (¿zombie ocupando puertos? ver launcher-update.log).";
        eprintln!("[launcher] {msg}");
        persist_update_log(msg);
        return;
    }
    let url = dashboard_url_for_open();
    if let Err(e) = open::that(&url) {
        eprintln!("[launcher] no se pudo abrir el navegador ({url}): {e}");
    } else {
        persist_update_log(&format!("Panel abierto en {url}."));
    }
}

/// URL del panel a abrir. En producción es SIEMPRE el embebido del daemon
/// gestionado: un Astro de desarrollo en :4321 no debe secuestrar la
/// apertura (al usuario le mostraba la UI dev apuntando a un daemon ajeno).
/// Solo en DEV_MODE se prefiere :4321; si el embebido está caído pero hay
/// Astro vivo, se abre este como fallback.
fn dashboard_url_for_open() -> String {
    let snap = monitor::snapshot(false);
    if autostart::dev_mode() {
        return snap.dashboard_url.clone();
    }
    let embedded = format!("http://localhost:{}", monitor::frontend_port());
    if snap.frontend.state == monitor::State::Ok && snap.frontend.detail != ":4321" {
        return snap.dashboard_url.clone();
    }
    if snap.frontend.state == monitor::State::Ok {
        persist_update_log("Embebido caído: abriendo Astro de desarrollo (:4321).");
        return snap.dashboard_url.clone();
    }
    embedded
}

/// Resultado del chequeo, para avisar por el tray (lo decide `update_notify`).
enum CheckOutcome {
    /// Hay algo nuevo que descargar (o ya staged pendiente de aplicar).
    Available(updater::UpdateCheck),
    /// Sin nada nuevo (incluido "ya activa pero el daemon era otro").
    UpToDate { current: String },
    /// No se pudo comprobar (típico: sin red o daemon sin versión).
    Failed,
}

/// Chequeo de updates contra el manifiesto oficial. Devuelve el chequeo si
/// hay algo nuevo que descargar (o ya staged pendiente de aplicar).
fn run_update_check() -> CheckOutcome {
    if !auto_updates_enabled() {
        return CheckOutcome::Failed;
    }
    let installed = match monitor::installed_version() {
        Some(v) => v,
        None => {
            eprintln!("[launcher] update: daemon sin versión (¿caído?); se reintenta luego.");
            return CheckOutcome::Failed;
        }
    };
    let current = oldest_component_version(&installed);
    match updater::check_for_update(&current) {
        Ok(Some(check)) => {
            persist_update_log(&format!(
                "Actualización detectada: {} -> {} ({})",
                check.current, check.latest, check.asset.bundle
            ));
            let root = updater::install_root();
            let active = updater::active_version(&root);
            if !update_apply_needed(active.as_deref(), check.latest.as_str()) {
                // Ya activa: si el daemon responde otra versión, es viejo o
                // ajeno → re-spawnear el gestionado, no re-aplicar.
                if daemon_restart_needed(
                    active.as_deref(),
                    check.latest.as_str(),
                    Some(installed.as_str()),
                ) {
                    persist_update_log(&format!(
                        "v{} ya activa pero el daemon responde {installed}: reiniciando daemon.",
                        check.latest
                    ));
                    let _ = monitor::shutdown_daemon();
                    monitor::wait_for_api_down();
                    let _ = monitor::ensure_daemon_spawned();
                }
                return CheckOutcome::UpToDate { current };
            }
            CheckOutcome::Available(check)
        }
        Ok(None) => {
            persist_update_log("Componentes al día.");
            CheckOutcome::UpToDate { current }
        }
        Err(e) => {
            eprintln!("[launcher] update: no se pudo comprobar el manifiesto: {e}");
            persist_update_log(&format!("Falló el chequeo de actualizaciones: {e}"));
            CheckOutcome::Failed
        }
    }
}

/// Descarga + verifica + deja staged. Actualiza `update-status.json` para el front.
/// Devuelve true si la versión quedó staged y completa.
fn run_update_download(check: &updater::UpdateCheck) -> bool {
    use std::sync::{Arc, Mutex};
    let progress = Arc::new(Mutex::new(updater::UpdateProgress::default()));
    // Bomba de progreso para el front: vuelca el estado a disco cada 500ms.
    let pump = progress.clone();
    let latest = check.latest.clone();
    let pump_handle = std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        let done = match pump.lock() {
            Ok(p) => {
                write_update_status(&serde_json::json!({
                    "stage": p.stage,
                    "downloaded": p.downloaded,
                    "total": p.total,
                    "done": p.done,
                    "error": p.error,
                    "staged_version": p.staged_version,
                    "latest": latest,
                }));
                p.done || p.error.is_some()
            }
            Err(_) => true,
        };
        if done {
            break;
        }
    });
    let result = updater::download_and_stage(check, &progress);
    let _ = pump_handle.join();
    match result {
        Ok(_) => {
            persist_update_log(&format!("Descarga lista: v{}.", check.latest));
            write_update_status(&serde_json::json!({
                "stage": format!("Lista la versión {}", check.latest),
                "done": true,
                "error": null,
                "staged_version": check.latest,
                "latest": check.latest,
            }));
            true
        }
        Err(e) => {
            eprintln!("[launcher] update: descarga falló: {e}");
            persist_update_log(&format!("Update falló: {e}"));
            false
        }
    }
}

/// Aplica una versión staged: backup, shutdown, activar, health-check,
/// rollback si falla. Si el launcher cambió, hace handoff al helper y sale
/// del proceso (el helper relanza ya actualizado).
fn run_update_apply(version: &str) {
    monitor::UPDATE_IN_PROGRESS.store(true, Ordering::SeqCst);
    let mut lines: Vec<String> = Vec::new();
    let result = updater::apply_staged(&mut |line| lines.push(line), version);
    monitor::UPDATE_IN_PROGRESS.store(false, Ordering::SeqCst);
    for line in &lines {
        persist_update_log(line);
    }
    let root = updater::install_root();
    match result {
        Ok(()) => {
            persist_update_log(&format!("BunDeck {version} activo."));
            write_update_status(&serde_json::json!({
                "stage": format!("BunDeck {version} activo."),
                "done": true,
                "error": null,
                "staged_version": null,
                "applied_version": version,
                "latest": version,
            }));
            updater::clear_pending_update(&root, version);
            if updater::staged_has_launcher(&root, version) {
                // Self-update: el helper reemplaza el exe tras salir.
                match updater::handoff_self_update(version) {
                    Ok(()) => {
                        persist_update_log("Reiniciando launcher para self-update.");
                        std::process::exit(0);
                    }
                    Err(e) => {
                        eprintln!("[launcher] no se pudo lanzar el actualizador: {e}");
                        persist_update_log(&format!("No se pudo lanzar el actualizador: {e}"));
                    }
                }
            }
        }
        Err(e) => {
            eprintln!("[launcher] no se pudo aplicar v{version}: {e}");
            persist_update_log(&format!("No se pudo aplicar v{version}: {e}"));
            write_update_status(&serde_json::json!({
                "stage": "No se pudo instalar la actualización.",
                "done": false,
                "error": e,
                "staged_version": version,
            }));
        }
    }
}

/// Aplica el stage pendiente al arrancar (si el proceso se cerró antes de
/// completar la activación). Devuelve true si hizo handoff de self-update
/// (el llamador debe salir: el helper relanza).
fn apply_pending_at_startup() -> bool {
    let Some(version) = pending_complete_version() else {
        return false;
    };
    let root = updater::install_root();
    let current = monitor::installed_version()
        .or_else(|| updater::active_version_or_recover(&root))
        .or_else(|| updater::active_version(&root))
        .unwrap_or_else(|| "0.0.0".to_string());
    if !updater::is_newer(&current, &pending_complete_version().as_deref().unwrap_or(&version)) {
        updater::clear_pending_update(&root, &version);
        return false;
    }
    // Si se publicó algo más nuevo mientras estábamos cerrados, no aplicar
    // el stage viejo: el chequeo automático bajará el último.
    if let Ok(Some(latest)) = updater::check_for_update(&current) {
        if latest.latest != version {
            updater::clear_pending_update(&root, &version);
            return false;
        }
    }
    let updating = monitor::UPDATE_IN_PROGRESS.load(Ordering::SeqCst);
    if updating {
        return false;
    }
    run_update_apply(&version);
    false
}

/// Gate de versión en ARRANQUE (sin esperar al update-check diferido ni a red):
/// si la API responde Ok pero con una versión distinta de la activa
/// (`active.json`), es un zombie viejo/ajeno ocupando los puertos → shutdown
/// + respawn inmediato del daemon correcto. Sin esto, desinstalar 1.30 e
/// instalar 1.31 dejaba la app en "navegador abierto pero desconectado".
fn reconcile_daemon_version_at_startup() {
    let expected = monitor::expected_daemon_version();
    let installed = monitor::installed_version();
    if monitor::daemon_needs_respawn_for_mismatch(expected.as_deref(), installed.as_deref()) {
        let msg = format!(
            "Mismatch al arrancar: API v{} pero activa v{}; apagando zombie y respawneando.",
            installed.as_deref().unwrap_or("?"),
            expected.as_deref().unwrap_or("?")
        );
        eprintln!("[launcher] {msg}");
        persist_update_log(&msg);
        let _ = monitor::shutdown_daemon();
        monitor::wait_for_api_down();
        let (lines, _) = monitor::ensure_daemon_spawned();
        for line in lines {
            eprintln!("[launcher] {line}");
            persist_update_log(&line);
        }
    }
}
/// ¿Arranque minimizado? El autostart del SO registra el exe con `--minimized`
/// cuando `system.start_minimized` está activo: en ese modo no se abre el
/// navegador ni se pregunta nada (salida silenciosa si hay otra instancia).
pub fn boot_minimized(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| a == autostart::MINIMIZED_FLAG)
}

fn handle_tray_event(ev: tray::TrayEvent) {
    match ev {
        tray::TrayEvent::OpenPanel => open_dashboard(),
        tray::TrayEvent::StartDaemon => {
            EXPECT_RUNNING.store(true, Ordering::SeqCst);
            let (lines, _) = monitor::ensure_daemon_spawned();
            for line in lines {
                eprintln!("[launcher] {line}");
            }
        }
        tray::TrayEvent::StopDaemon => {
            EXPECT_RUNNING.store(false, Ordering::SeqCst);
            if !monitor::shutdown_daemon() {
                eprintln!("[launcher] no se pudo pedir el apagado: ¿ya está detenido?");
            }
        }
        tray::TrayEvent::RestartDaemon => {
            EXPECT_RUNNING.store(true, Ordering::SeqCst);
            let stopped = monitor::shutdown_daemon();
            if stopped {
                monitor::wait_for_api_down();
            }
            let (lines, _) = monitor::ensure_daemon_spawned();
            for line in lines {
                eprintln!("[launcher] {line}");
            }
        }
        tray::TrayEvent::CheckUpdates => {
            CHECK_REQUESTED.store(true, Ordering::SeqCst);
            // El chequeo corre en segundo plano; abrir el panel muestra el
            // progreso en el diálogo del sistema (el tray solo pone globos).
            open_dashboard();
        }
        tray::TrayEvent::Quit => {
            if monitor::shutdown_daemon() {
                persist_update_log("Apagado solicitado desde Salir.");
            }
            // El icono lo limpia quien gestiona el tray (main); aquí basta salir.
            std::process::exit(0);
        }
    }
}

/// Bucle de fondo: autostart del SO, vigilancia del daemon, Spotify bajo
/// demanda, peticiones del front y chequeo periódico de updates.
fn background_loop() {
    let mut last_autostart = Instant::now() - Duration::from_secs(3600);
    let mut last_update_check = Instant::now();
    let mut first_update_check_done = false;
    let mut spotify_served: Option<String> = None;
    // Racha de respawns por mismatch sin resolver + si ya se avisó del gate.
    // Si el exe en disco no es el de active.json, respawnear no sirve de
    // nada: tras MAX_MISMATCH_RESPAWNS se deja de insistir en silencio y se
    // pide reinstalar (ver stale_binary_message).
    let mut mismatch_streak: u32 = 0;
    let mut mismatch_gate_logged = false;

    // Asegura el daemon al arrancar (salvo que el tray pidiera detenerlo).
    if EXPECT_RUNNING.load(Ordering::SeqCst) {
        let (lines, spawned) = monitor::ensure_daemon_spawned();
        for line in lines {
            eprintln!("[launcher] {line}");
            // Solo se persiste lo relevante (un spawn): el sondeo cada 5s
            // no debe inundar el log cuando el daemon está caído.
            if spawned {
                persist_update_log(&line);
            }
        }
    }

    loop {
        // 1) Autostart del SO según `system.autostart` (solo actúa si cambió;
        //    en DEV_MODE solo registra). Ritmo ~10s: antes era cada 2s.
        if last_autostart.elapsed() >= Duration::from_secs(10) {
            last_autostart = Instant::now();
            autostart::sync_from_daemon();
        }

        // 2) Vigilancia del daemon: si debe correr y cayó (y no hay apply en
        //    curso que explique la caída), re-spawnear. Si la API responde
        //    pero con versión distinta de la activa (zombie), ensure_daemon_
        //    spawned ya lo detecta y respawnea el correcto.
        let updating = monitor::UPDATE_IN_PROGRESS.load(Ordering::SeqCst);
        if EXPECT_RUNNING.load(Ordering::SeqCst) && !updating {
            let snap = monitor::snapshot(true);
            if snap.api.state != monitor::State::Ok {
                let (lines, spawned) = monitor::ensure_daemon_spawned();
                for line in lines {
                    eprintln!("[launcher] {line}");
                    if spawned {
                        persist_update_log(&line);
                    }
                }
            } else {
                // API Ok: gate de versión en cada vuelta (barato: 1 GET local).
                // Cubre el caso zombie que apareció DESPUÉS del arranque.
                let expected = monitor::expected_daemon_version();
                let installed = monitor::installed_version();
                if monitor::daemon_needs_respawn_for_mismatch(
                    expected.as_deref(),
                    installed.as_deref(),
                ) {
                    if !monitor::mismatch_respawn_allowed(mismatch_streak) {
                        // Gate: el exe en disco no cambia por más que se
                        // respawnee (instalador sin reemplazar). Un aviso en
                        // launcher-update.log + error en update-status.json
                        // (visible en /api/v1/update/status) y silencio hasta
                        // que converja: NUNCA servir UI contra el daemon viejo.
                        if !mismatch_gate_logged {
                            mismatch_gate_logged = true;
                            let msg = monitor::stale_binary_message(
                                expected.as_deref().unwrap_or("?"),
                                installed.as_deref().unwrap_or("?"),
                            );
                            eprintln!("[launcher] {msg}");
                            persist_update_log(&msg);
                            write_update_status(&serde_json::json!({
                                "stage": "Bloqueado por versión fantasma: reinstala.",
                                "done": false,
                                "error": monitor::stale_status_error(
                                    expected.as_deref().unwrap_or("?"),
                                    installed.as_deref().unwrap_or("?"),
                                ),
                                "staged_version": pending_complete_version(),
                            }));
                        }
                    } else {
                        mismatch_streak += 1;
                        let msg = format!(
                            "Watchdog: API v{} != activa v{}; apagando zombie y respawneando (intento {mismatch_streak}/{}).",
                            installed.as_deref().unwrap_or("?"),
                            expected.as_deref().unwrap_or("?"),
                            monitor::MAX_MISMATCH_RESPAWNS,
                        );
                        eprintln!("[launcher] {msg}");
                        persist_update_log(&msg);
                        let _ = monitor::shutdown_daemon();
                        monitor::wait_for_api_down();
                        let (lines, _) = monitor::ensure_daemon_spawned();
                        for line in lines {
                            eprintln!("[launcher] {line}");
                            persist_update_log(&line);
                        }
                    }
                } else {
                    // Converge (o instalación legacy sin activa que juzgar):
                    // la racha se resetea y el gate se rearma.
                    mismatch_streak = 0;
                    mismatch_gate_logged = false;
                }
            }
            // 3) Spotify bajo demanda (solo con API en línea y sin host vivo).
            if snap.api.state == monitor::State::Ok && !monitor::host_alive() {
                match monitor::spotify_login_pending() {
                    Some(requested_at) if spotify_served.as_deref() != Some(&requested_at) => {
                        if monitor::open_spotify_auth_window() {
                            spotify_served = Some(requested_at);
                            persist_update_log("Spotify: ventana de login abierta en este equipo.");
                        }
                    }
                    None => {
                        spotify_served = None;
                    }
                    _ => {}
                }
            }
        }

        // 4) Peticiones del front (las escribe el daemon en disco).
        if let Some(req) = take_update_request() {
            let action = req.get("action").and_then(|v| v.as_str()).unwrap_or("");
            let version = req.get("version").and_then(|v| v.as_str()).map(str::to_string);
            match action {
                "check" => CHECK_REQUESTED.store(true, Ordering::SeqCst),
                "download" => {
                    if let Some(v) = version {
                        CHECK_REQUESTED.store(true, Ordering::SeqCst);
                        let _ = v;
                    } else {
                        CHECK_REQUESTED.store(true, Ordering::SeqCst);
                    }
                }
                "apply" => {
                    let ver = version.or_else(pending_complete_version);
                    if let Some(v) = ver {
                        run_update_apply(&v);
                    }
                }
                _ => {}
            }
        }

        // 5) Chequeo periódico: al arrancar (30s de cortesía para que suba el
        //    daemon) y luego cada 6h, o cuando lo pida el tray/front.
        let manual = CHECK_REQUESTED.swap(false, Ordering::SeqCst);
        let due = !first_update_check_done && last_update_check.elapsed() >= Duration::from_secs(30)
            || first_update_check_done && last_update_check.elapsed() >= Duration::from_secs(6 * 60 * 60)
            || manual;
        if due && auto_updates_enabled() {
            last_update_check = Instant::now();
            first_update_check_done = true;
            // Política de actualizaciones: NUNCA auto-aplicar. Se comprueba y
            // descarga en segundo plano y se deja staged: se aplica al
            // próximo arranque del launcher (`apply_pending_at_startup`) o
            // cuando el usuario lo fuerza (web → `update-request.json`).
            if manual {
                notify_balloon(true, &update_notify::UpdateNotice::CheckStarted);
            }
            match run_update_check() {
                CheckOutcome::Available(check) => {
                    let root = updater::install_root();
                    let mut downloaded =
                        updater::staged_update_is_complete(&root, &check.latest);
                    if !downloaded {
                        downloaded = run_update_download(&check);
                        if !downloaded {
                            notify_balloon(
                                manual,
                                &update_notify::UpdateNotice::DownloadFailed {
                                    version: check.latest.clone(),
                                },
                            );
                        }
                    }
                    if downloaded {
                        if let Some(staged) = pending_complete_version() {
                            if staged == check.latest {
                                persist_update_log(&format!(
                                    "v{staged} lista: se aplicará al reiniciar o desde Actualizaciones del panel."
                                ));
                                write_update_status(&serde_json::json!({
                                    "stage": format!("Lista la versión {staged}"),
                                    "done": true,
                                    "error": null,
                                    "staged_version": staged,
                                    "latest": check.latest,
                                }));
                                notify_balloon(
                                    manual,
                                    &update_notify::UpdateNotice::StagedReady { version: staged },
                                );
                            }
                        }
                    }
                }
                CheckOutcome::UpToDate { current } => {
                    notify_balloon(
                        manual,
                        &update_notify::UpdateNotice::UpToDate { current },
                    );
                }
                CheckOutcome::Failed => {
                    notify_balloon(manual, &update_notify::UpdateNotice::CheckFailed);
                }
            }
        }

        std::thread::sleep(Duration::from_secs(5));
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    // `--version` / `-V`: imprime la versión horneada y sale sin tocar
    // mutex, daemon ni red (gate fail-fast de CI).
    if is_version_flag(&args) {
        println!("{}", launcher_version_line());
        return;
    }
    let minimized = boot_minimized(&args);
    #[cfg(windows)]
    let replace = args.iter().skip(1).any(|a| a == "--replace");

    #[cfg(windows)]
    if replace {
        explicit_replace_previous();
    }

    // El mutex vive durante todo el proceso. Sin diálogos y sin matar a otra
    // instancia: si hay dueño, esta copia sale EN SILENCIO sin abrir el
    // navegador (abrir URL huérfana = "navegador abierto pero desconectado").
    // Ni siquiera en arranque manual: la dueña ya gestiona el panel.
    let Some(_instance_lock) = acquire_single_instance_headless() else {
        if second_instance_should_open_browser(minimized) {
            open_dashboard();
        } else {
            eprintln!("[launcher] otra instancia en marcha; salida silenciosa (sin abrir navegador).");
            persist_update_log("Segunda instancia: salida silenciosa sin abrir navegador.");
        }
        return;
    };

    // Repara un `active.json` corrupto (kill durante el update) antes de
    // resolver el daemon: sin esto el arranque se queda sin daemon ("se abre
    // y se cierra solo" de forma permanente).
    {
        let root = updater::install_root();
        if updater::active_version(&root).is_none() {
            if let Some(fixed) = updater::ensure_active_sane(&root) {
                persist_update_log(&format!("active.json reparado al arranque: v{fixed}"));
            }
        }
        // El self-update terminó (somos el dueño del mutex): el daemon aún
        // puede estar arrancando, así que se limpia el lock en fondo cuando la
        // API confirme la versión activa, con tope de 90s.
        std::thread::spawn(move || {
            for _ in 0..90 {
                let expected =
                    updater::active_version_or_recover(&root).or_else(|| updater::active_version(&root));
                if let (Some(exp), Some(inst)) = (expected, monitor::installed_version()) {
                    if exp == inst {
                        updater::clear_self_update_lock(&root);
                        persist_update_log(&format!("self-update completado: v{exp} en línea."));
                        return;
                    }
                }
                std::thread::sleep(std::time::Duration::from_secs(1));
            }
            updater::clear_self_update_lock(&root);
        });
    }

    // Instalación fresca/plana sin versions/: se archiva en
    // `versions/<current>/` con flip atómico de active.json (la misma
    // migración que hacen installer.iss y los scripts). A partir de aquí
    // el launcher arranca SIEMPRE el daemon de active.version.
    {
        let root = updater::install_root();
        if let Some(migrated) = updater::ensure_versioned_layout(&root) {
            persist_update_log(&format!("Instalación plana migrada a versions/{migrated}."));
        }
    }

    // Aplica el stage pendiente de una sesión anterior antes de arrancar.
    if auto_updates_enabled() && apply_pending_at_startup() {
        return;
    }

    // Gate anti-zombie INMEDIATO (sin esperar al update-check de 30s ni a red):
    // si quedó un daemon viejo ocupando los puertos (p. ej. desinstalar 1.30
    // con el proceso vivo e instalar 1.31), se apaga y se respawnea el de
    // versions/<activa>/ antes de abrir nada.
    reconcile_daemon_version_at_startup();

    // Atajos globales (hilo dedicado; no bloquea el arranque).
    shortcuts::start_shortcuts();

    // Captura global de atajos para la grabadora de la web (hilo dedicado;
    // empuje por WS desde el daemon, sin sondeo).
    capture::start_capture();

    // Hilo de fondo: autostart, vigilancia, Spotify, updates, peticiones.
    std::thread::spawn(background_loop);

    #[cfg(windows)]
    {
        let (rx, tray_ctl) = tray::start_tray();
        // El hilo de fondo avisa por globos: fija el notificador ya (los
        // globos usan el HWND del tray; sin icono son no-op).
        let _ = NOTIFIER.set(tray_ctl.notifier());
        let mut tray_ctl = Some(tray_ctl);
        if minimized {
            eprintln!("[launcher] arranque minimizado: solo tray.");
        } else {
            // Arranque manual: abre el panel web directamente (ya no hay
            // ventana GPUI que mostrar).
            open_dashboard();
        }
        // Bucle de eventos del tray (bloqueante): sin ventana, el coste en
        // reposo es un hilo en GetMessageW + el fondo cada 5s.
        for ev in &rx {
            // Salir limpia el icono antes de terminar el proceso.
            if matches!(ev, tray::TrayEvent::Quit) {
                if let Some(ctl) = tray_ctl.take() {
                    ctl.shutdown();
                }
                handle_tray_event(ev);
            } else {
                handle_tray_event(ev);
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        use tao::event::{Event, StartCause};
        use tao::event_loop::{ControlFlow, EventLoop};

        // tao bombea el runloop de Cocoa en el hilo principal: sin esto los
        // clics del icono de la barra de menús no se entregan. El icono se
        // crea también aquí (tray-icon lo exige en el hilo principal).
        let event_loop = EventLoop::new();
        let (rx, tray_ctl) = tray::start_tray();
        // Los globos del hilo de fondo son no-op fuera de Windows; el menú
        // ya es la vía de aviso en macOS.
        let _ = NOTIFIER.set(tray_ctl.notifier());
        let mut tray_ctl = Some(tray_ctl);
        if minimized {
            eprintln!("[launcher] arranque minimizado: solo barra de menús.");
        } else {
            // Arranque manual: abre el panel web directamente (igual que en
            // Windows; en macOS antes arrancaba mudo).
            open_dashboard();
        }
        // Sondeo del canal del tray a 4 Hz (mismo patrón que el helper de
        // Spotify): el puente de tray.rs reenvía aquí clics y menú.
        event_loop.run(move |event, _, control_flow| {
            *control_flow =
                ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(250));
            if matches!(
                event,
                Event::NewEvents(StartCause::ResumeTimeReached { .. })
            ) {
                for ev in rx.try_iter() {
                    // Salir limpia el icono antes de terminar el proceso.
                    if matches!(ev, tray::TrayEvent::Quit) {
                        if let Some(ctl) = tray_ctl.take() {
                            ctl.shutdown();
                        }
                    }
                    // `Quit` apaga el daemon y sale del proceso dentro de
                    // `handle_tray_event`; el resto sigue el bucle.
                    handle_tray_event(ev);
                }
            }
        });
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        // Sin tray fuera de Windows/macOS: el fondo ya corre en su hilo; aquí se
        // aparca el principal vigilando que el daemon siga (el fondo ya lo
        // hace; este park solo evita salir).
        loop {
            std::thread::sleep(Duration::from_secs(60));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_ya_activa_no_se_reaplica_solo_se_reinicia_daemon() {
        // Sin activa o con otra activa: hay que aplicar.
        assert!(update_apply_needed(None, "1.29.1"));
        assert!(update_apply_needed(Some("1.29.0"), "1.29.1"));
        // Ya activa: no aplicar aunque el daemon diga otra versión (el
        // daemon es viejo/ajeno; re-aplicar reiniciaría el launcher en
        // bucle y el panel se cerraría solo).
        assert!(!update_apply_needed(Some("1.29.1"), "1.29.1"));
        // Daemon al día: tampoco reiniciar.
        assert!(!daemon_restart_needed(
            Some("1.29.1"),
            "1.29.1",
            Some("1.29.1")
        ));
        // Daemon viejo/ausente con activa ya en latest: reiniciar daemon.
        assert!(daemon_restart_needed(
            Some("1.29.1"),
            "1.29.1",
            Some("1.29.0")
        ));
        assert!(daemon_restart_needed(Some("1.29.1"), "1.29.1", None));
        // Activa distinta de latest: toca aplicar, no reiniciar daemon.
        assert!(!daemon_restart_needed(
            Some("1.29.0"),
            "1.29.1",
            Some("1.29.0")
        ));
        assert!(!daemon_restart_needed(None, "1.29.1", Some("1.29.0")));
    }

    #[test]
    fn minimized_flag_solo_con_arg_exact() {
        let bin = "bundeck-launcher".to_string();
        assert!(!boot_minimized(&[bin.clone()]));
        assert!(boot_minimized(&[
            bin.clone(),
            autostart::MINIMIZED_FLAG.to_string()
        ]));
        // Prefijos o asignaciones no valen: el SO registra el flag exacto.
        assert!(!boot_minimized(&[bin.clone(), "--minimized=yes".to_string()]));
        assert!(!boot_minimized(&[bin, "--Minimized".to_string()]));
    }

    #[test]
    fn segunda_instancia_nunca_abre_navegador() {
        // Anti-zombie: la segunda instancia sale en silencio SIEMPRE (ni en
        // arranque manual abre URL huérfana contra un daemon que no es suyo).
        assert!(!second_instance_should_open_browser(false));
        assert!(!second_instance_should_open_browser(true));
    }

    #[test]
    fn version_flag_solo_con_flag_exacta() {
        let bin = "bundeck-launcher".to_string();
        assert!(!is_version_flag(&[bin.clone()]));
        assert!(is_version_flag(&[bin.clone(), "--version".to_string()]));
        assert!(is_version_flag(&[bin.clone(), "-V".to_string()]));
        // Prefijos o asignaciones no valen.
        assert!(!is_version_flag(&[bin.clone(), "--version=1.2.3".to_string()]));
        assert!(!is_version_flag(&[bin, "--minimized".to_string()]));
    }

    #[test]
    fn version_line_lleva_nombre_y_version() {
        // Con BUNDECK_VERSION horneada (CI) la línea la contiene; en dev
        // dice "dev" en vez de mentir con una versión vieja.
        let line = launcher_version_line();
        assert!(line.starts_with("bundeck-launcher "));
        assert!(line.len() > "bundeck-launcher ".len());
    }

    #[test]
    fn fail_loud_no_abre_panel_ni_respawnea_tras_agotar_rachas() {
        // Decisión cableada en open_dashboard() y en el watchdog: con
        // mismatch la API es rancia y no se sirve UI "conectada" contra ella.
        assert!(monitor::dashboard_open_allowed(Some("1.33.0"), Some("1.33.0")));
        assert!(monitor::dashboard_open_allowed(None, Some("1.30.0")));
        assert!(!monitor::dashboard_open_allowed(
            Some("1.33.0"),
            Some("1.30.0")
        ));
        // Tras MAX_MISMATCH_RESPAWNS el gate queda activo: log + status con
        // error, sin más respawns silenciosos.
        for streak in 0..monitor::MAX_MISMATCH_RESPAWNS {
            assert!(monitor::mismatch_respawn_allowed(streak));
            assert!(!monitor::stale_gate_active(streak));
        }
        assert!(!monitor::mismatch_respawn_allowed(monitor::MAX_MISMATCH_RESPAWNS));
        assert!(monitor::stale_gate_active(monitor::MAX_MISMATCH_RESPAWNS));
    }
}
