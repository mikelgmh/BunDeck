//! BunDeck launcher — lightweight headless tray (no GPUI window).
//!
//! Process responsibilities:
//! - Ensure the managed daemon is running (spawn when needed).
//! - Tray icon on Windows (`tray.rs`): open the web panel in the
//!   browser, start/stop/restart the daemon, check for updates
//!   and quit. No window of its own: the visual panel lives on the web.
//! - OS autostart per the daemon settings (`autostart.rs`).
//!   The web app (`SettingsDialog` → `system.autostart` / `system.start_minimized`)
//!   is the switch; here it is only applied to the OS. Without that sync the
//!   front's "start with the system" would do nothing.
//! - Global hotkeys (`shortcuts.rs`), on-demand Spotify login and
//!   managed auto-update (`updater.rs` + `bundeck-updater`).
//!
//! No terminal trace in release (`windows_subsystem = "windows"`;
//! in dev the console is kept for the logs).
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
mod virtual_deck_supervisor;

use std::fs::OpenOptions;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// Update request from the front (written by the daemon).
/// The tray consumes and deletes it: `{"action":"check"|"download"|"apply","version":"1.2.3"}`.
const UPDATE_REQUEST_FILE: &str = "update-request.json";
/// Update status for the front (written by the tray, read by the daemon).
const UPDATE_STATUS_FILE: &str = "update-status.json";

/// The front asked for an update check (tray or `update-request.json`).
static CHECK_REQUESTED: AtomicBool = AtomicBool::new(false);
/// The daemon must stay up (false after the tray's "Detener").
static EXPECT_RUNNING: AtomicBool = AtomicBool::new(true);
/// Tray-balloon notifier for the background thread (set at tray startup;
/// without an HWND balloons are no-ops).
static NOTIFIER: OnceLock<tray::TrayNotifier> = OnceLock::new();

/// Tray balloon when a notifier exists (best-effort, never fails the loop).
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

/// Is the user asking for the version and exit? (`--version` / `-V`).
/// The CI fail-fast gate uses it just like `bundeck-daemon --version`:
/// a binary lying about its version must not be published.
pub fn is_version_flag(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| a == "--version" || a == "-V")
}

/// `--version` line: baked-in version (build.rs) or "dev".
pub fn launcher_version_line() -> String {
    match launcher_version() {
        Some(v) => format!("bundeck-launcher {v}"),
        None => "bundeck-launcher dev".to_string(),
    }
}

/// Persistent log: in release there is no console and the in-memory log is lost
/// when the launcher is replaced by the self-update.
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

/// Must `latest` be downloaded/applied when `active.json` already holds `active`?
/// False when it already is the active one, even if the daemon answers another version: then
/// the daemon is stale or foreign (e.g. a dev one holding the
/// ports) and it must be respawned, not re-applied (avoids the
/// apply -> exit -> apply loop where the panel opened and closed by itself).
fn update_apply_needed(active: Option<&str>, latest: &str) -> bool {
    active != Some(latest)
}

/// Must the managed daemon restart because it does not match the
/// already-active version?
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

/// Summarized status for the front (via daemon `GET /api/v1/update/status`).
/// Best-effort: must never fail the main loop over this.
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

/// Front request written by the daemon. Consumed (deleted) when read.
fn take_update_request() -> Option<serde_json::Value> {
    let path = updater::install_root().join(UPDATE_REQUEST_FILE);
    let raw = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    serde_json::from_str(&raw).ok()
}

/// Whole update downloaded, pending install on restart.
fn pending_complete_version() -> Option<String> {
    let pending = updater::pending_update_version()?;
    let root = updater::install_root();
    updater::staged_update_is_complete(&root, &pending).then_some(pending)
}

/// Is an update half-done or a self-update under way?
/// While true, a second instance must exit silently instead of
/// offering "close and start" (it would kill the one just relaunched by the helper).
fn update_in_progress_suspected() -> bool {
    let root = updater::install_root();
    if updater::self_update_in_progress(&root) {
        return true;
    }
    pending_complete_version().is_some()
}

/// Does the PID look like the launcher (not a reused PID)? Checks the
/// command line: it must mention bundeck-launcher.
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
    // No /T on purpose: /T would also kill the just-updated daemon
    // (the update flow's Restart wants to keep it).
    std::process::Command::new("taskkill")
        .args(["/PID".to_string(), pid.to_string(), "/F".to_string()])
        .creation_flags(0x08000000)
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

/// Explicit replacement (`--replace`): closes the previous instance and continues.
/// The only path that kills another instance, and normal startup never uses it
/// (see `acquire_single_instance_headless`): that kills the
/// "already running → Yes → exits again" loop.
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

/// Acquires the single instance WITHOUT dialogs and WITHOUT killing anyone.
///
/// - Free lock → `Some` (we own it).
/// - Held lock + update under way → `None` (exit silently: the self-update
///   helper just relaunched and killing it would break the update).
/// - Held lock + live owner → `None` (the previous one still rules; the
///   caller opens the browser on manual startup and exits).
/// - Stale metadata (dead PID) → brief wait and retry; when freed,
///   `Some`, otherwise `None` (never blind taskkill).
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
                    // Stale: the owner died without releasing. Wait for the OS to
                    // free the mutex and retry, killing nothing.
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

/// Pure decision (testable): should the second instance open the browser?
/// Never: opening an orphan URL against a daemon that is not ours leaves
/// a "browser open but disconnected" state. The owning instance already manages
/// the panel; the second exits silently (focusing the existing one would be ideal,
/// but opening a blind URL is forbidden).
pub fn second_instance_should_open_browser(_minimized: bool) -> bool {
    false
}

/// Opens the web panel (best-effort), but NEVER blind and NEVER against a
/// stale API: when the running version differs from `active.json` (zombie or
/// unreplaced exe), the browser does not open; the reason is logged to
/// `launcher-update.log` and exposed in `update-status.json` (the front shows
/// it via `/api/v1/update/status` instead of declaring itself "connected").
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

/// Panel URL to open. In production it is ALWAYS the managed daemon's
/// embedded one: a dev Astro on :4321 must not hijack the opening
/// (it showed the user the dev UI pointing at a foreign daemon).
/// Only in DEV_MODE is :4321 preferred; if the embedded server is down but
/// Astro is up, open it as fallback.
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

/// Check result, for notifying via the tray (decided by `update_notify`).
enum CheckOutcome {
    /// Something new to download (or already staged pending apply).
    Available(updater::UpdateCheck),
    /// Nothing new (including "already active but the daemon was another one").
    UpToDate { current: String },
    /// Could not check (typical: no network or a versionless daemon).
    Failed,
}

/// Update check against the official manifest. Returns the check when
/// there is something new to download (or already staged pending apply).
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
                // Already active: when the daemon answers another version it is stale or
                // foreign → respawn the managed one, do not re-apply.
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

/// Downloads + verifies + stages. Updates `update-status.json` for the front.
/// Returns true when the version ended up staged and complete.
fn run_update_download(check: &updater::UpdateCheck) -> bool {
    use std::sync::{Arc, Mutex};
    let progress = Arc::new(Mutex::new(updater::UpdateProgress::default()));
    // Progress pump for the front: dumps the status to disk every 500ms.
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

/// Applies a staged version: backup, shutdown, activate, health-check,
/// rollback on failure. When the launcher changed, hand off to the helper and exit
/// the process (the helper relaunches already updated).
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
                // Self-update: the helper replaces the exe after we exit.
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

/// Applies the pending stage at startup (when the process closed before
/// completing activation). Returns true on a self-update handoff
/// (the caller must exit: the helper relaunches).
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
    // When something newer was published while we were closed, do not apply
    // the old stage: the auto-check will fetch the latest.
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

/// Version gate at STARTUP (no waiting for the deferred update-check or network):
/// when the API answers Ok but with a version other than the active one
/// (`active.json`), it is a stale/foreign zombie holding the ports → shutdown
/// + immediate respawn of the right daemon. Without this, uninstalling 1.30 and
/// installing 1.31 left the app in "browser open but disconnected".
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
/// Minimized startup? OS autostart registers the exe with `--minimized`
/// when `system.start_minimized` is on: in that mode the browser never opens
/// and nothing is asked (silent exit when another instance exists).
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
            // The check runs in the background; opening the panel shows the
            // progress in the system dialog (the tray only shows balloons).
            open_dashboard();
        }
        tray::TrayEvent::Quit => {
            // Stop supervised Virtual Decks too: no orphan windows
            // outlive the launcher (item 241 supervisor).
            virtual_deck_supervisor::stop_all();
            if monitor::shutdown_daemon() {
                persist_update_log("Apagado solicitado desde Salir.");
            }
            // The icon is cleaned by whoever manages the tray (main); here exiting suffices.
            std::process::exit(0);
        }
        // Virtual Deck submenu (item 241): show spawns the process and
        // keeps it shown across polls; hide/stop terminates it (hide ==
        // stop by design: the binary has no hidden-window mode).
        tray::TrayEvent::VirtualDeckShow(id) => {
            virtual_deck_supervisor::set_shown(&id, true);
        }
        tray::TrayEvent::VirtualDeckHide(id) => {
            virtual_deck_supervisor::set_shown(&id, false);
        }
        tray::TrayEvent::VirtualDeckToggleTop(id) => {
            virtual_deck_supervisor::toggle_always_on_top(&id);
        }
        tray::TrayEvent::VirtualDeckStop(id) => {
            virtual_deck_supervisor::stop_one(&id);
        }
    }
}

/// Background loop: OS autostart, daemon watch, on-demand Spotify,
/// front requests and periodic update checks.
fn background_loop() {
    let mut last_autostart = Instant::now() - Duration::from_secs(3600);
    let mut last_update_check = Instant::now();
    let mut first_update_check_done = false;
    let mut spotify_served: Option<String> = None;
    // Unresolved-mismatch respawn streak + whether the gate was already announced.
    // When the exe on disk is not the active.json one, respawning is useless:
    // after MAX_MISMATCH_RESPAWNS stop insisting silently and ask for
    // a reinstall (see stale_binary_message).
    let mut mismatch_streak: u32 = 0;
    let mut mismatch_gate_logged = false;

    // Ensures the daemon at startup (unless the tray asked to stop it).
    if EXPECT_RUNNING.load(Ordering::SeqCst) {
        let (lines, spawned) = monitor::ensure_daemon_spawned();
        for line in lines {
            eprintln!("[launcher] {line}");
            // Only the relevant part is persisted (a spawn): the 5s poll must
            // not flood the log while the daemon is down.
            if spawned {
                persist_update_log(&line);
            }
        }
    }

    loop {
        // 1) OS autostart per `system.autostart` (acts only on change;
        //    in DEV_MODE it only logs). ~10s cadence: it used to be every 2s.
        if last_autostart.elapsed() >= Duration::from_secs(10) {
            last_autostart = Instant::now();
            autostart::sync_from_daemon();
        }

        // 1b) Virtual Deck supervision (item 241): reconcile process
        // spawn/stop against the daemon definitions every lap (~5 s):
        // autostart decks come up with the launcher, paused/deleted
        // ones are reaped, web "Probar" requests spawn on demand.
        virtual_deck_supervisor::poll_from_daemon();

        // 2) Daemon watch: when it must run and fell (and no apply is under
        //    way explaining the fall), respawn. When the API answers but with a
        //    different version than the active one (zombie), ensure_daemon_
        //    spawned already detects it and respawns the right one.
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
                // API Ok: version gate on every lap (cheap: 1 local GET).
                // Covers a zombie that appeared AFTER startup.
                let expected = monitor::expected_daemon_version();
                let installed = monitor::installed_version();
                if monitor::daemon_needs_respawn_for_mismatch(
                    expected.as_deref(),
                    installed.as_deref(),
                ) {
                    if !monitor::mismatch_respawn_allowed(mismatch_streak) {
                        // Gate: the exe on disk never changes no matter how much
                        // it is respawned (installer never replaced it). A notice in
                        // launcher-update.log + error in update-status.json
                        // (visible at /api/v1/update/status) and silence until
                        // convergence: NEVER serve UI against the stale daemon.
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
                    // Converges (or a legacy install with no active version to judge):
                    // the streak resets and the gate re-arms.
                    mismatch_streak = 0;
                    mismatch_gate_logged = false;
                }
            }
            // 3) On-demand Spotify (only with the API up and no live host).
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

        // 4) Front requests (the daemon writes them to disk).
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

        // 5) Periodic check: at startup (30s courtesy so the daemon comes up)
        //    and then every 6h, or whenever the tray/front asks.
        let manual = CHECK_REQUESTED.swap(false, Ordering::SeqCst);
        let due = !first_update_check_done && last_update_check.elapsed() >= Duration::from_secs(30)
            || first_update_check_done && last_update_check.elapsed() >= Duration::from_secs(6 * 60 * 60)
            || manual;
        if due && auto_updates_enabled() {
            last_update_check = Instant::now();
            first_update_check_done = true;
            // Update policy: NEVER auto-apply. Check and download in the
            // background and leave staged: applied at the next launcher
            // startup (`apply_pending_at_startup`) or when the user forces it
            // (web → `update-request.json`).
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
    // `--version` / `-V`: prints the baked-in version and exits without touching
    // mutex, daemon or network (CI fail-fast gate).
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

    // The mutex lives for the whole process. No dialogs, no killing another
    // instance: with an owner, this copy exits SILENTLY without opening
    // the browser (an orphan URL = "browser open but disconnected").
    // Not even on manual startup: the owner already manages the panel.
    let Some(_instance_lock) = acquire_single_instance_headless() else {
        if second_instance_should_open_browser(minimized) {
            open_dashboard();
        } else {
            eprintln!("[launcher] otra instancia en marcha; salida silenciosa (sin abrir navegador).");
            persist_update_log("Segunda instancia: salida silenciosa sin abrir navegador.");
        }
        return;
    };

    // Repairs a corrupt `active.json` (kill during the update) before
    // resolving the daemon: without this startup ends daemon-less ("opens
    // and closes by itself" forever).
    {
        let root = updater::install_root();
        if updater::active_version(&root).is_none() {
            if let Some(fixed) = updater::ensure_active_sane(&root) {
                persist_update_log(&format!("active.json reparado al arranque: v{fixed}"));
            }
        }
        // The self-update finished (we own the mutex): the daemon may still
        // be starting, so the lock is cleared in the background once the
        // API confirms the active version, capped at 90s.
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

    // Fresh/flat install without versions/: archived into
    // `versions/<current>/` with an atomic active.json flip (the same
    // migration installer.iss and the scripts perform). From here on
    // the launcher ALWAYS starts the active.version daemon.
    {
        let root = updater::install_root();
        if let Some(migrated) = updater::ensure_versioned_layout(&root) {
            persist_update_log(&format!("Instalación plana migrada a versions/{migrated}."));
        }
    }

    // Applies the previous session's pending stage before starting.
    if auto_updates_enabled() && apply_pending_at_startup() {
        return;
    }

    // IMMEDIATE anti-zombie gate (no waiting for the 30s update-check or network):
    // when a stale daemon holds the ports (e.g. uninstalling 1.30 with the
    // process alive and installing 1.31), shut it down and respawn
    // versions/<active>/'s before opening anything.
    reconcile_daemon_version_at_startup();

    // Global shortcuts (dedicated thread; never blocks startup).
    shortcuts::start_shortcuts();

    // Global shortcut capture for the web recorder (dedicated thread;
    // pushed over WS by the daemon, no polling).
    capture::start_capture();

    // Background thread: autostart, watch, Spotify, updates, requests.
    std::thread::spawn(background_loop);

    #[cfg(windows)]
    {
        let (rx, tray_ctl) = tray::start_tray();
        // The background thread notifies by balloons: set the notifier now (balloons
        // use the tray HWND; without an icon they are no-ops).
        let _ = NOTIFIER.set(tray_ctl.notifier());
        let mut tray_ctl = Some(tray_ctl);
        if minimized {
            eprintln!("[launcher] arranque minimizado: solo tray.");
        } else {
            // Manual startup: open the web panel directly (there is no GPUI
            // window to show anymore).
            open_dashboard();
        }
        // Tray event loop (blocking): with no window, the idle cost is
        // one thread in GetMessageW + the background every 5s.
        for ev in &rx {
            // Quitting cleans the icon before ending the process.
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

        // tao pumps the Cocoa runloop on the main thread: without this, menu-bar
        // icon clicks are never delivered. The icon is also created here
        // (tray-icon requires it on the main thread).
        let event_loop = EventLoop::new();
        let (rx, tray_ctl) = tray::start_tray();
        // Background-thread balloons are no-ops off Windows; the menu is
        // already the notice path on macOS.
        let _ = NOTIFIER.set(tray_ctl.notifier());
        let mut tray_ctl = Some(tray_ctl);
        if minimized {
            eprintln!("[launcher] arranque minimizado: solo barra de menús.");
        } else {
            // Manual startup: open the web panel directly (same as on
            // Windows; on macOS it used to start mute).
            open_dashboard();
        }
        // Tray-channel polling at 4 Hz (same pattern as the Spotify
        // helper): the tray.rs bridge forwards clicks and menu here.
        event_loop.run(move |event, _, control_flow| {
            *control_flow =
                ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(250));
            if matches!(
                event,
                Event::NewEvents(StartCause::ResumeTimeReached { .. })
            ) {
                for ev in rx.try_iter() {
                    // Quitting cleans the icon before ending the process.
                    if matches!(ev, tray::TrayEvent::Quit) {
                        if let Some(ctl) = tray_ctl.take() {
                            ctl.shutdown();
                        }
                    }
                    // `Quit` stops the daemon and exits the process inside
                    // `handle_tray_event`; the rest keeps looping.
                    handle_tray_event(ev);
                }
            }
        });
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        // No tray off Windows/macOS: the background already runs on its thread; here
        // the main thread just parks watching the daemon stay up (the background
        // already does; this park only avoids exiting).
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
        // No active version, or a different active one: must apply.
        assert!(update_apply_needed(None, "1.29.1"));
        assert!(update_apply_needed(Some("1.29.0"), "1.29.1"));
        // Already active: never apply even when the daemon says another version (the
        // daemon is stale/foreign; re-applying would restart the launcher in a
        // loop and the panel would close by itself).
        assert!(!update_apply_needed(Some("1.29.1"), "1.29.1"));
        // Daemon up to date: do not restart either.
        assert!(!daemon_restart_needed(
            Some("1.29.1"),
            "1.29.1",
            Some("1.29.1")
        ));
        // Stale/absent daemon with active already at latest: restart the daemon.
        assert!(daemon_restart_needed(
            Some("1.29.1"),
            "1.29.1",
            Some("1.29.0")
        ));
        assert!(daemon_restart_needed(Some("1.29.1"), "1.29.1", None));
        // Active differs from latest: apply, do not restart the daemon.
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
        // Prefixes or assignments do not count: the OS registers the exact flag.
        assert!(!boot_minimized(&[bin.clone(), "--minimized=yes".to_string()]));
        assert!(!boot_minimized(&[bin, "--Minimized".to_string()]));
    }

    #[test]
    fn segunda_instancia_nunca_abre_navegador() {
        // Anti-zombie: the second instance ALWAYS exits silently (not even on
        // manual startup does it open an orphan URL against a foreign daemon).
        assert!(!second_instance_should_open_browser(false));
        assert!(!second_instance_should_open_browser(true));
    }

    #[test]
    fn version_flag_solo_con_flag_exacta() {
        let bin = "bundeck-launcher".to_string();
        assert!(!is_version_flag(&[bin.clone()]));
        assert!(is_version_flag(&[bin.clone(), "--version".to_string()]));
        assert!(is_version_flag(&[bin.clone(), "-V".to_string()]));
        // Prefixes or assignments do not count.
        assert!(!is_version_flag(&[bin.clone(), "--version=1.2.3".to_string()]));
        assert!(!is_version_flag(&[bin, "--minimized".to_string()]));
    }

    #[test]
    fn version_line_lleva_nombre_y_version() {
        // With a baked-in BUNDECK_VERSION (CI) the line contains it; in dev it
        // says "dev" instead of lying with a stale version.
        let line = launcher_version_line();
        assert!(line.starts_with("bundeck-launcher "));
        assert!(line.len() > "bundeck-launcher ".len());
    }

    #[test]
    fn fail_loud_no_abre_panel_ni_respawnea_tras_agotar_rachas() {
        // Decision wired into open_dashboard() and the watchdog: on
        // mismatch the API is stale and no "connected" UI is served against it.
        assert!(monitor::dashboard_open_allowed(Some("1.33.0"), Some("1.33.0")));
        assert!(monitor::dashboard_open_allowed(None, Some("1.30.0")));
        assert!(!monitor::dashboard_open_allowed(
            Some("1.33.0"),
            Some("1.30.0")
        ));
        // After MAX_MISMATCH_RESPAWNS the gate stays active: log + status with
        // error, no more silent respawns.
        for streak in 0..monitor::MAX_MISMATCH_RESPAWNS {
            assert!(monitor::mismatch_respawn_allowed(streak));
            assert!(!monitor::stale_gate_active(streak));
        }
        assert!(!monitor::mismatch_respawn_allowed(monitor::MAX_MISMATCH_RESPAWNS));
        assert!(monitor::stale_gate_active(monitor::MAX_MISMATCH_RESPAWNS));
    }
}
