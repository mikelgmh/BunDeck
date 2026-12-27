//! Daemon probing: same source of truth as the front and the host.
//! - API:    GET http://localhost:<API_PORT>/health  (daemon/src/server.ts)
//! - Config: GET http://localhost:<API_PORT>/config  -> { wsPort, apiPort, frontendPort }
//! - WS:     TCP connect to 127.0.0.1:<WS_PORT> (Bun.serve in daemon/src/ws.ts)
//! - Front:  HEAD http://localhost:<FRONT_PORT>/  (or :4321 in dev with Astro)
//!
//! Default ports (daemon/src/config.ts): API 3001, WS 3003, Frontend 3002.

use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

/// While an update apply is active, the monitor thread must not spawn
/// daemons on its own: it would race the `active.json` flip
/// (old/new race). `finish_apply` sets it, the apply itself clears it.
pub static UPDATE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Ok,
    Starting,
    Down,
}

impl State {
    pub fn label(self) -> &'static str {
        match self {
            State::Ok => crate::strings::get("state.ok"),
            State::Starting => crate::strings::get("state.starting"),
            State::Down => crate::strings::get("state.down"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ServiceSnapshot {
    pub state: State,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct Snapshot {
    pub api: ServiceSnapshot,
    pub ws: ServiceSnapshot,
    pub frontend: ServiceSnapshot,
    pub dashboard_url: String,
}

impl Snapshot {
    /// Immediate no-I/O state to paint the window while the daemon is
    /// probed in the background.
    pub fn initial() -> Self {
        let checking = crate::strings::get("state.checking").to_string();
        Self {
            api: ServiceSnapshot {
                state: State::Starting,
                detail: checking.clone(),
            },
            ws: ServiceSnapshot {
                state: State::Starting,
                detail: checking.clone(),
            },
            frontend: ServiceSnapshot {
                state: State::Starting,
                detail: checking,
            },
            dashboard_url: format!("http://localhost:{}", frontend_port()),
        }
    }
}

fn env_port(name: &str, fallback: u16) -> u16 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(fallback)
}

pub fn api_port() -> u16 {
    env_port("PORT", 3001)
}
pub fn ws_port() -> u16 {
    env_port("WS_PORT", 3003)
}
pub fn frontend_port() -> u16 {
    env_port("FRONTEND_PORT", 3002)
}

fn http_ok_with_agent(agent: &ureq::Agent, url: &str) -> Option<String> {
    match agent.get(url).call() {
        Ok(mut res) => res.body_mut().read_to_string().ok(),
        Err(_) => None,
    }
}

fn check_api(port: u16) -> ServiceSnapshot {
    let url = format!("http://127.0.0.1:{port}/health");
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(900)))
            .timeout_per_read(Some(Duration::from_millis(900)))
            .timeout_per_write(Some(Duration::from_millis(900)))
            .build(),
    );
    check_api_with_agent(port, &url, &agent)
}

fn check_api_with_agent(port: u16, url: &str, agent: &ureq::Agent) -> ServiceSnapshot {
    match http_ok_with_agent(agent, url) {
        // The title no longer carries the port; neither here: only ":port".
        // (The version is shown in the UPDATE section.)
        Some(_) => ServiceSnapshot {
            state: State::Ok,
            detail: format!(":{port}"),
        },
        None => ServiceSnapshot {
            state: State::Down,
            detail: format!(":{port}"),
        },
    }
}

fn check_ws(port: u16) -> ServiceSnapshot {
    let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
    match TcpStream::connect_timeout(&addr, Duration::from_millis(600)) {
        Ok(_) => ServiceSnapshot {
            state: State::Ok,
            detail: format!(":{port}"),
        },
        Err(_) => ServiceSnapshot {
            state: State::Down,
            detail: format!(":{port}"),
        },
    }
}

/// Checks the frontend. Returns the state and whether Astro serves :4321
/// (so the panel points there instead of at the embedded port).
fn check_frontend(port: u16) -> (ServiceSnapshot, bool) {
    // Astro serves :4321 in dev; in prod the daemon serves :FRONTEND_PORT.
    // Both are always probed (auto-detection): a launcher opened via
    // `bun run dev` may not inherit DEV_MODE=true and would otherwise ignore
    // Astro even when it is up.
    let mut candidates = vec![port];
    if port != 4321 {
        candidates.insert(0, 4321);
    }
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(800)))
            .timeout_per_read(Some(Duration::from_millis(800)))
            .timeout_per_write(Some(Duration::from_millis(800)))
            .build(),
    );
    for p in candidates {
        let url = format!("http://127.0.0.1:{p}/");
        if agent.head(&url).call().is_ok() || agent.get(&url).call().is_ok() {
            return (
                ServiceSnapshot {
                    state: State::Ok,
                    detail: format!(":{p}"),
                },
                p == 4321,
            );
        }
    }
    (
        ServiceSnapshot {
            state: State::Down,
            detail: format!(":{port}"),
        },
        false,
    )
}

/// One full probe. Cheap (<3s worst case) to call every 2s from the UI.
///
/// `expect_running` tells "starting" apart from "down": only when the UI
/// expects the daemon up (after Start/Restart or a just-spawned startup)
/// do down services show as `Starting`. After a voluntary stop
/// (`expect_running = false`) everything down is `Down`.
pub fn snapshot(expect_running: bool) -> Snapshot {
    let api = api_port();
    let ws = ws_port();
    let front = frontend_port();

    let mut api_snap = check_api(api);
    // Without a startup expectation, down is down (not "starting").
    // With it, a half-finished boot (~10s) shows amber, not red.
    if expect_running && api_snap.state == State::Down {
        api_snap.state = State::Starting;
    }
    let mut ws_snap = check_ws(ws);
    let (mut front_snap, front_is_astro) = check_frontend(front);
    if expect_running {
        if ws_snap.state == State::Down {
            ws_snap.state = State::Starting;
        }
        if front_snap.state == State::Down {
            front_snap.state = State::Starting;
        }
    }

    let dashboard_url = if front_is_astro {
        "http://localhost:4321".to_string()
    } else {
        format!("http://localhost:{front}")
    };

    Snapshot {
        api: api_snap,
        ws: ws_snap,
        frontend: front_snap,
        dashboard_url,
    }
}

/// Unused: the "starting" state is decided by the UI (`expect_running` in
/// `snapshot`), not by a process heuristic. The stub
/// `daemon_process_alive()` (always-true) that painted "starting" even
/// after a voluntary stop was removed.

/// No console on Windows except in dev: with `CREATE_NO_WINDOW` the child
/// (bun or the compiled daemon) opens no terminal. In dev
/// (`DEV_MODE=true`) it is kept to see the logs.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(windows)]
fn hide_console(cmd: &mut std::process::Command) {
    if std::env::var("DEV_MODE").as_deref() != Ok("true") {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

/// Tries to start the daemon.
/// LIFECYCLE OWNER: in installed/production this launcher is the only
/// one that spawns the daemon (the Electrobun host does not spawn in prod: see
/// shouldHostManageDaemon in `src/bun/index.ts`). Marks the child with
/// BUNDECK_MANAGED=1 so nobody duplicates it (the tray icon is owned by
/// this launcher: `tray.rs`; the daemon has no tray of its own).
/// Order: 1) dev (`bun run daemon/src/server.ts`, mirror of `spawnDaemon()`
/// in `src/bun/index.ts`; ONLY with DEV_MODE=true or a dev exe under
/// `<repo>/launcher/target`: in production an inherited repo cwd must not
/// sneak in the development daemon); 2) installed (`bundeck-daemon(.exe)` next to the
/// launcher, as installer.iss leaves it in {app}).
/// Non-blocking: returns right after launching the detached child.
/// Returns log lines for the UI and whether a start was attempted
/// (so the UI marks "starting" instead of "down" during boot).
/// Version that SHOULD be up per `active.json` (with recovery from a
/// corrupt file). None = legacy install without the managed layout: no
/// mismatch can be judged (any daemon will do).
pub fn expected_daemon_version() -> Option<String> {
    let root = super::updater::install_root();
    super::updater::active_version_or_recover(&root)
        .or_else(|| super::updater::active_version(&root))
}

/// Pure decision (testable): must the daemon be restarted because the API
/// answers a different version than expected (a stale/foreign zombie
/// holding the ports)? `installed=None` = API down or versionless: not a mismatch,
/// it is a normal startup.
pub fn daemon_needs_respawn_for_mismatch(
    expected: Option<&str>,
    installed: Option<&str>,
) -> bool {
    match (expected, installed) {
        (Some(exp), Some(inst)) => exp != inst,
        _ => false,
    }
}

/// Cap on silent respawns facing an UNRESOLVED mismatch (the exe on
/// disk is not the one from `active.json`: e.g. the installer could not
/// replace it). Without a cap, the watchdog respawns the SAME stale exe in a loop
/// every 5s without saying a word (the eternal "1.33 installed shows 1.30").
pub const MAX_MISMATCH_RESPAWNS: u32 = 3;

/// Pure decision (testable): is another respawn allowed with this streak?
/// `streak` = respawns already tried without resolving the mismatch.
pub fn mismatch_respawn_allowed(streak: u32) -> bool {
    streak < MAX_MISMATCH_RESPAWNS
}

/// Message when respawns run out (goes to `launcher-update.log`): a
/// diagnostic literal with current/active. Localized (issue #3); tests
/// only require the versions, not the language.
pub fn stale_binary_message(expected: &str, installed: &str) -> String {
    crate::strings::format(
        "log.stale_binary",
        &[("installed", installed), ("expected", expected)],
    )
}

/// Fail-loud: is the mismatch gate still active with this streak?
/// After `MAX_MISMATCH_RESPAWNS` without converging, respawning more is useless
/// (the exe on disk is not the one from `active.json`): the launcher must refuse
/// to serve the stale API instead of insisting silently.
pub fn stale_gate_active(streak: u32) -> bool {
    !mismatch_respawn_allowed(streak)
}

/// Pure fail-loud: can the panel open with these versions?
/// Only with a converging API (or no active version to judge in legacy): NEVER
/// show a "connected" UI against a stale daemon. The caller logs the
/// reason in `launcher-update.log` and exposes it in `update-status.json`.
pub fn dashboard_open_allowed(expected: Option<&str>, installed: Option<&str>) -> bool {
    !daemon_needs_respawn_for_mismatch(expected, installed)
}

/// Error for `update-status.json` when the fail-loud gate is active:
/// the front (`/api/v1/update/status` → `download.error`) shows it instead
/// of declaring silent success against a stale daemon. Localized.
pub fn stale_status_error(expected: &str, installed: &str) -> String {
    let msg = stale_binary_message(expected, installed);
    crate::strings::format("log.stale_status", &[("msg", &msg)])
}

/// Waits until API + embedded frontend answer Ok (never open the
/// browser blind against a zombie or a half-started daemon).
/// Returns true if ready before the timeout.
pub fn wait_for_dashboard_ready(timeout_secs: u64) -> bool {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    while Instant::now() < deadline {
        let api_ok = check_api(api_port()).state == State::Ok;
        let front_ok = check_managed_frontend(frontend_port()).state == State::Ok;
        if api_ok && front_ok {
            return true;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    check_api(api_port()).state == State::Ok
        && check_managed_frontend(frontend_port()).state == State::Ok
}

/// Pure decision (testable): can the panel open yet?
/// Only with API Ok (+ embedded frontend Ok, except dev where Astro counts).
pub fn dashboard_ready_to_open(api_ok: bool, frontend_ok: bool, dev_mode: bool) -> bool {
    if dev_mode {
        api_ok && frontend_ok
    } else {
        api_ok && frontend_ok
    }
}

pub fn ensure_daemon_spawned() -> (Vec<String>, bool) {
    let mut log = Vec::new();
    if check_api(api_port()).state == State::Ok {
        // Anti-zombie: the API answers, but is it the right version? A stale
        // daemon (after uninstalling 1.30 and installing 1.31) or a foreign one
        // (dev on the same ports) answers /health all the same. When the version
        // does not match active.json, shut it down and respawn the right one HERE
        // (without waiting for the deferred update-check or the network).
        let expected = expected_daemon_version();
        let installed = installed_version();
        if daemon_needs_respawn_for_mismatch(expected.as_deref(), installed.as_deref()) {
            log.push(crate::strings::format(
                "log.zombie_mismatch",
                &[
                    ("installed", installed.as_deref().unwrap_or("?")),
                    ("expected", expected.as_deref().unwrap_or("?")),
                ],
            ));
            let _ = shutdown_daemon();
            wait_for_api_down();
        } else {
            log.push(crate::strings::get("log.daemon_online").to_string());
            return (log, false);
        }
    }
    // CAREFUL: the installed/managed launcher NEVER spawns `bun run
    // server.ts`. An inherited repo cwd (terminal, the updater helper,
    // which inherits cwd) used to start the dev daemon, which reports
    // the repo version instead of the installed one and put the updater in an
    // apply -> restart -> apply loop (the panel opened and closed by
    // itself without ever landing in the tray). The dev path requires DEV_MODE=true or a
    // dev exe (under <repo>/launcher/target/...); in production only
    // the installed daemon from `versions/<active>/` counts.
    if let Some(root) = find_dev_root() {
        let entry = root.join("daemon").join("src").join("server.ts");
        if entry.exists() {
            let bun = host_bun();
            log.push(crate::strings::format(
                "log.starting_daemon_dev",
                &[
                    ("bun", &bun),
                    ("entry", &entry.display().to_string()),
                    ("cwd", &root.display().to_string()),
                ],
            ));
            let mut cmd = std::process::Command::new(&bun);
            cmd.arg("run")
                .arg(&entry)
                .current_dir(&root)
                .env("DEV_MODE", std::env::var("DEV_MODE").unwrap_or("false".into()))
                // Managed by the launcher: no outside supervision.
                .env("BUNDECK_MANAGED", "1")
                // The launcher opens the panel ("Web panel"); the daemon must not
                // open tabs on its own (least of all one per apply).
                .env("BUNDECK_NO_AUTO_OPEN", "1")
                // No forced BUNDECK_BIND_LAN: the env is inherited (dev.sh sets 1
                // in dev for QR/LAN) and in installed mode the daemon's own
                // `network.lan_enabled` setting rules (loopback by default,
                // so the firewall is not triggered needlessly).
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            #[cfg(windows)]
            hide_console(&mut cmd);
            match cmd.spawn()
            {
                Ok(child) => {
                    log.push(crate::strings::format(
                        "log.daemon_spawned",
                        &[("pid", &child.id().to_string())],
                    ));
                    return (log, true);
                }
                Err(e) => {
                    log.push(crate::strings::format(
                        "log.daemon_spawn_failed",
                        &[("bun", &bun), ("error", &e.to_string())],
                    ));
                    return (log, false);
                }
            }
        }
    }
    if let Some(exe) = {
        // Self-repairs the stable `{app}\bundeck-daemon(.exe)` shim so the
        // firewall always sees the same path (the rule survives updates).
        // At this point the stack is down (or never came up), so the
        // copy cannot collide with a locked exe.
        let root = super::updater::install_root();
        let _ = super::updater::ensure_stable_daemon_synced(&root);
        find_installed_daemon()
    } {
        log.push(crate::strings::format(
            "log.starting_daemon_installed",
            &[("exe", &exe.display().to_string())],
        ));
        let mut cmd = std::process::Command::new(&exe);
        cmd.stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            // Managed by the launcher: no outside supervision.
            .env("BUNDECK_MANAGED", "1")
            // No daemon auto-open (the launcher opens it on request).
            .env("BUNDECK_NO_AUTO_OPEN", "1");
        // No forced BUNDECK_BIND_LAN: loopback by default (does not trigger
        // the firewall). If the user enabled "Red local" (`network.lan_enabled=1`
        // in the DB), the daemon binds 0.0.0.0 by itself; an explicit
        // BUNDECK_BIND_LAN=1 in the env (dev.sh / manual override) still wins
        // by inheritance.
        // Before spawning, self-repair the stable shim
        // `{app}\bundeck-daemon(.exe)` so the firewall always sees the
        // same path (the rule survives updates).
        #[cfg(windows)]
        hide_console(&mut cmd);
        match cmd.spawn()
        {
            Ok(child) => {
                log.push(crate::strings::format(
                    "log.daemon_spawned",
                    &[("pid", &child.id().to_string())],
                ));
                return (log, true);
            }
            Err(e) => {
                log.push(crate::strings::format(
                    "log.daemon_start_failed",
                    &[("exe", &exe.display().to_string()), ("error", &e.to_string())],
                ));
                return (log, false);
            }
        }
    }
    log.push(crate::strings::get("log.no_daemon").to_string());
    (log, false)
}

/// Starts the dev frontend (Astro on :4321).
/// Only with a dev-root (DEV_MODE=true or an exe under target): in installed
/// mode without a dev-root it only says the embedded one returns with the daemon.
/// Non-blocking: returns right after launching the detached child.
pub fn ensure_frontend_dev_spawned() -> (Vec<String>, bool) {
    let mut log = Vec::new();
    let (snap, is_astro) = check_frontend(frontend_port());
    if snap.state == State::Ok {
        if is_astro {
            log.push(crate::strings::get("log.frontend_dev_online").to_string());
        } else {
            log.push(crate::strings::get("log.frontend_embedded_online").to_string());
        }
        return (log, false);
    }
    let Some(root) = find_dev_root() else {
        log.push(crate::strings::get("log.no_dev_root").to_string());
        return (log, false);
    };
    if !root.join("web").join("package.json").exists() {
        log.push(crate::strings::get("log.no_web_package").to_string());
        return (log, false);
    }
    let bun = host_bun();
    log.push(crate::strings::format(
        "log.starting_frontend_dev",
        &[("bun", &bun), ("cwd", &root.display().to_string())],
    ));
    let mut cmd = std::process::Command::new(&bun);
    cmd.arg("run")
        .arg("dev:web")
        .current_dir(&root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    hide_console(&mut cmd);
    match cmd.spawn() {
        Ok(child) => {
            log.push(crate::strings::format(
                "log.frontend_dev_spawned",
                &[("pid", &child.id().to_string())],
            ));
            (log, true)
        }
        Err(e) => {
            log.push(crate::strings::format(
                "log.frontend_dev_spawn_failed",
                &[("bun", &bun), ("error", &e.to_string())],
            ));
            (log, false)
        }
    }
}

/// Requests a WAL checkpoint before the backup. Best-effort.
pub fn prepare_update() -> bool {
    let url = format!(
        "http://127.0.0.1:{}/api/v1/admin/prepare-update",
        api_port()
    );
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1500)))
            .build(),
    );
    post_ok_with_agent(&agent, &url)
}

/// Asks the daemon to shut down (POST /api/v1/admin/shutdown: answers
/// at once and the process dies in ~2s). True when the daemon accepted the order.
pub fn shutdown_daemon() -> bool {
    let url = format!("http://127.0.0.1:{}/api/v1/admin/shutdown", api_port());
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1500)))
            .build(),
    );
    post_ok_with_agent(&agent, &url)
}

fn post_ok_with_agent(agent: &ureq::Agent, url: &str) -> bool {
    agent.post(url).send_empty().is_ok()
}

/// Waits for the daemon to die after accepting shutdown.
/// Generous timeout (20s): daemon shutdown is deferred 2s and with
/// embedded-frontend keep-alives the exit can take a while.
pub fn wait_for_api_down() {
    wait_for_api_down_secs(20);
}

fn wait_for_api_down_secs(secs: u64) {
    let url = format!("http://127.0.0.1:{}/health", api_port());
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(500)))
            .timeout_per_read(Some(Duration::from_millis(500)))
            .timeout_per_write(Some(Duration::from_millis(500)))
            .build(),
    );
    let tries = secs.saturating_mul(10).max(10);
    for _ in 0..tries {
        if agent.get(&url).call().is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Is anything of the stack still up (API, WS or embedded/Astro frontend)?
/// A single snapshot (not three): all three probes are inside it.
pub fn stack_down() -> bool {
    let snap = snapshot(false);
    snap.api.state == State::Down
        && snap.ws.state == State::Down
        && snap.frontend.state == State::Down
}

/// Probe of ONLY the managed embedded frontend (`:FRONTEND_PORT`).
/// Unlike `check_frontend`, it never looks at `:4321`: a dev Astro is
/// another process and must not block a managed apply.
fn check_managed_frontend(port: u16) -> ServiceSnapshot {
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(800)))
            .timeout_per_read(Some(Duration::from_millis(800)))
            .timeout_per_write(Some(Duration::from_millis(800)))
            .build(),
    );
    let url = format!("http://127.0.0.1:{port}/");
    if agent.head(&url).call().is_ok() || agent.get(&url).call().is_ok() {
        ServiceSnapshot {
            state: State::Ok,
            detail: format!(":{port}"),
        }
    } else {
        ServiceSnapshot {
            state: State::Down,
            detail: format!(":{port}"),
        }
    }
}

/// Did everything the daemon process serves die (API + WS + embedded frontend)?
/// The daemon is ONE single process with three listeners (`server.ts`: API
/// + embedded, `ws.ts` in the same process), so requiring all three down
/// guarantees the process died and no port conflict will arise when
/// starting the new one. `:4321` (dev Astro, another process) is ignored
/// on purpose: it used to block the apply forever.
pub fn daemon_stack_down() -> bool {
    check_api(api_port()).state == State::Down
        && check_ws(ws_port()).state == State::Down
        && check_managed_frontend(frontend_port()).state == State::Down
}

/// Waits for the daemon to die (API + WS + embedded). Bounded by deadline
/// (~25 s), not by iterations: with probe timeouts a count-based loop
/// could take minutes.
pub fn wait_for_daemon_stack_down() {
    let deadline = Instant::now() + Duration::from_secs(25);
    while Instant::now() < deadline {
        if daemon_stack_down() {
            return;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// Waits until the WHOLE stack is down (not just /health): the apply must
/// not flip `active.json` while the embedded frontend still serves.
pub fn wait_for_stack_down() {
    for _ in 0..200 {
        if stack_down() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Installed version per the daemon (GET /api/v1/version -> {version}).
pub fn installed_version() -> Option<String> {
    let url = format!("http://127.0.0.1:{}/api/v1/version", api_port());
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1500)))
            .build(),
    );
    installed_version_with_agent(&agent, &url)
}

fn installed_version_with_agent(agent: &ureq::Agent, url: &str) -> Option<String> {
    let mut body = agent.get(url).call().ok()?;
    let v: serde_json::Value = body.body_mut().read_json().ok()?;
    v.get("version")?.as_str().map(|s| s.to_string())
}

/// Result of requiring the embedded frontend after an update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrontendIndex {
    /// The embedded server serves `/index.html` with app HTML.
    Served,
    /// No embedded server to verify in this environment (DEV_MODE: the daemon
    /// does not start the frontend server): the caller degrades to API-only.
    SkippedDev,
}

/// After API OK, require the embedded frontend to serve `/index.html` with
/// app HTML (v1.44.2 regression: the API answered but `web-dist` was not
/// resolvable and the embedded server replied 200 with its diagnostic
/// page, so "API OK" was declared success).
/// Retries for a few seconds: the frontend binds right after the API and
/// a single attempt could hit the startup window.
/// In DEV_MODE there is no embedded server to probe: returns `SkippedDev`
/// to degrade to API-only instead of bricking the dev loop.
pub fn verify_managed_frontend_index() -> Result<FrontendIndex, String> {
    verify_managed_frontend_index_at(
        std::env::var("DEV_MODE").as_deref() == Ok("true"),
        &format!("http://127.0.0.1:{}/index.html", frontend_port()),
    )
}

fn verify_managed_frontend_index_at(dev_mode: bool, url: &str) -> Result<FrontendIndex, String> {
    if dev_mode {
        return Ok(FrontendIndex::SkippedDev);
    }
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(800)))
            .timeout_per_read(Some(Duration::from_millis(800)))
            .timeout_per_write(Some(Duration::from_millis(800)))
            .build(),
    );
    let mut last_err = String::new();
    for attempt in 0..6 {
        match managed_frontend_index_with_agent(&agent, url) {
            Ok(()) => return Ok(FrontendIndex::Served),
            Err(reason) => {
                last_err = reason;
                if attempt + 1 < 6 {
                    std::thread::sleep(Duration::from_millis(500));
                }
            }
        }
    }
    Err(last_err)
}

/// A single GET /index.html attempt requiring app HTML.
/// `Ok` only with HTTP 200 and a body containing `<html` (the embedded
/// server's diagnostic page —"BunDeck Frontend Server … Checked paths:"— also ships
/// with 200 but no html tag, and a 404/500 is a broken web all the same).
fn managed_frontend_index_with_agent(agent: &ureq::Agent, url: &str) -> Result<(), String> {
    let mut res = agent.get(url).call().map_err(|e| match e {
        ureq::Error::StatusCode(code) => format!("HTTP {code} en /index.html"),
        other => format!("sin respuesta del frontend ({other})"),
    })?;
    let body = res
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("leer /index.html: {e}"))?;
    if body.contains("BunDeck Frontend Server") {
        return Err(
            "sirve la página de diagnóstico (web-dist irresoluble), no la app".to_string(),
        );
    }
    if body.to_lowercase().contains("<html") {
        Ok(())
    } else {
        Err("HTTP 200 sin HTML de la app en /index.html".to_string())
    }
}

/// Latest GitHub release. Needs internet; short timeout.
#[derive(Debug, Clone, Default)]
pub struct LatestRelease {
    /// Tag exactly as GitHub publishes it ("v1.6.0").
    pub tag: String,
    /// Release page URL for manual download.
    pub url: String,
}

pub fn latest_release() -> Option<LatestRelease> {
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(3500)))
            .timeout_per_read(Some(Duration::from_millis(3500)))
            .timeout_per_write(Some(Duration::from_millis(3500)))
            .build(),
    );
    // The GitHub API requires a User-Agent.
    let mut res = agent
        .get("https://api.github.com/repos/mikelgmh/BunDeck/releases/latest")
        .header("User-Agent", "bundeck-launcher")
        .header("Accept", "application/vnd.github+json")
        .call()
        .ok()?;
    let v: serde_json::Value = res.body_mut().read_json().ok()?;
    Some(LatestRelease {
        tag: v.get("tag_name")?.as_str()?.to_string(),
        url: v
            .get("html_url")?
            .as_str()
            .unwrap_or("https://github.com/mikelgmh/BunDeck/releases/latest")
            .to_string(),
    })
}

/// Compares "1.5.0" with "v1.6.0": true when the tag is newer.
pub fn is_newer(installed: &str, latest_tag: &str) -> bool {
    fn parts(s: &str) -> Vec<u64> {
        s.trim()
            .trim_start_matches(|c| c == 'v' || c == 'V')
            .split('.')
            .map(|p| {
                p.chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
                    .parse()
                    .unwrap_or(0)
            })
            .collect()
    }
    let (mut a, mut b) = (parts(installed), parts(latest_tag));
    let n = a.len().max(b.len()).max(1);
    a.resize(n, 0);
    b.resize(n, 0);
    a < b
}

/// Full-color logo for the panel header (bundeck PNG).
/// Managed: `versions/<active>/web-dist`; flat installed: `<exe>/web-dist`;
/// dev: `<root>/web/public` or `<root>/web/dist`.
/// The large one (`apple-touch-icon.png`) is preferred so it does not
/// look blurry on HiDPI screens. None when not found.
pub fn logo_path() -> Option<std::path::PathBuf> {
    let mut dirs = Vec::new();
    if let Some(managed) = super::updater::resolve_web_dist() {
        dirs.push(managed);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            dirs.push(dir.join("web-dist"));
        }
    }
    if let Some(root) = find_project_root() {
        dirs.push(root.join("web/public"));
        dirs.push(root.join("web/dist"));
    }
    for dir in dirs {
        for name in ["apple-touch-icon.png", "favicon-32.png"] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}
/// Port of the little Electrobun host control server
/// (__launcher/* routes in `src/bun/launcher-server.ts`). 127.0.0.1 only.
pub fn host_port() -> u16 {
    env_port("HOST_PORT", 3031)
}

fn host_url(path: &str) -> String {
    format!("http://127.0.0.1:{}/__launcher/{path}", host_port())
}

/// Is an Electrobun host listening? (GET /__launcher/ping, no side effects).
/// Only used to NOT duplicate its dev Spotify flow: with a live host the
/// host opens its own window and the launcher does not open the browser.
pub fn host_alive() -> bool {
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1000)))
            .timeout_per_read(Some(Duration::from_millis(1000)))
            .timeout_per_write(Some(Duration::from_millis(1000)))
            .build(),
    );
    agent
        .get(&host_url("ping"))
        .call()
        .ok()
        .and_then(|mut r| r.body_mut().read_to_string().ok())
        .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("ok")?.as_bool())
        .unwrap_or(false)
}

/// Pending Spotify login-request (on-demand opening from any device,
/// remote via tunnel included): GET
/// /api/v1/plugins/spotify/login-request. Returns `requestedAt` when a
/// request is pending. Best-effort: None on any failure.
pub fn spotify_login_pending() -> Option<String> {
    let url = format!(
        "http://127.0.0.1:{}/api/v1/plugins/spotify/login-request",
        api_port()
    );
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1000)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1000)))
            .build(),
    );
    let mut body = agent.get(&url).call().ok()?;
    let v: serde_json::Value = body.body_mut().read_json().ok()?;
    if v.get("pending")?.as_bool() != Some(true) {
        return None;
    }
    let requested_at = v.get("requestedAt")?.as_str()?;
    if requested_at.is_empty() {
        None
    } else {
        Some(requested_at.to_string())
    }
}

/// Discards the Spotify login-request (DELETE .../login-request).
/// Best-effort for the panel notice's Dismiss button.
pub fn spotify_dismiss_login() -> bool {
    let url = format!(
        "http://127.0.0.1:{}/api/v1/plugins/spotify/login-request",
        api_port()
    );
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1500)))
            .build(),
    );
    agent.delete(&url).call().is_ok()
}

/// App-controlled Spotify login window.
///
/// Launches the `bundeck-spotify-auth[.exe]` helper (webview with sniffer
/// publishing to `token-capture` and closing itself) next to the launcher/installed.
/// Returns true when launched. If the helper does not exist (old
/// install without it), falls back to the system browser as a last resort
/// (no automatic capture: the user pastes the token by hand).
pub fn open_spotify_auth_window() -> bool {
    if spawn_spotify_auth_helper() {
        return true;
    }
    open::that("https://open.spotify.com").is_ok()
}

/// Locates the Spotify login helper: next to the current exe (installed or
/// `target/{release,debug}` in dev). None when absent (old install).
fn find_spotify_auth_helper() -> Option<std::path::PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for name in ["bundeck-spotify-auth.exe", "bundeck-spotify-auth"] {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Build the detached auth-helper command. Hidden on Windows like every
/// other launcher spawn, so no conhost window flashes when it starts.
fn spotify_auth_command(helper: &std::path::Path, port: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new(helper);
    cmd.arg("--api-port")
        .arg(port)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    hide_console(&mut cmd);
    cmd
}

/// Launches the helper detached (never blocks the probe). True when launched.
fn spawn_spotify_auth_helper() -> bool {
    let helper = match find_spotify_auth_helper() {
        Some(h) => h,
        None => return false,
    };
    let port = api_port().to_string();
    match spotify_auth_command(&helper, &port).spawn() {
        Ok(_) => true,
        Err(_) => false,
    }
}

/// Compiled daemon: `versions/<active>/` (managed) or flat next to the
/// launcher (legacy, installer.iss layout: everything in {app}).
fn find_installed_daemon() -> Option<std::path::PathBuf> {
    if let Some(exe) = super::updater::resolve_daemon_exe() {
        return Some(exe);
    }
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for name in ["bundeck-daemon.exe", "bundeck-daemon"] {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn host_bun() -> String {
    for candidate in [
        r"C:\Users\mikel\.bun\bin\bun.exe",
        &std::env::var("BUN_PATH").unwrap_or_default(),
        "bun",
    ] {
        if !candidate.is_empty() {
            if candidate == "bun" {
                return candidate.to_string();
            }
            if std::path::Path::new(candidate).exists() {
                return candidate.to_string();
            }
        }
    }
    "bun".to_string()
}

fn find_project_root() -> Option<std::path::PathBuf> {
    find_project_root_by_exe().or_else(find_project_root_by_cwd)
}

/// Repo from the exe path (dev: the exe lives in
/// `<repo>/launcher/target/...`). Works in prod and dev: an installed
/// launcher is never under a checkout, so no false positives.
fn find_project_root_by_exe() -> Option<std::path::PathBuf> {
    let mut dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for _ in 0..6 {
        if dir.join("daemon").join("src").join("server.ts").exists()
            || dir.join("electrobun.config.ts").exists()
        {
            return Some(dir);
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

/// Repo from cwd. DEV ONLY (DEV_MODE=true): cwd is inherited (terminal,
/// updater helper, etc.) and in production would point at the developer's repo
/// even when the launcher is the installed one.
fn find_project_root_by_cwd() -> Option<std::path::PathBuf> {
    if std::env::var("DEV_MODE").as_deref() != Ok("true") {
        return None;
    }
    // Dev fallback: cwd
    let cwd = std::env::current_dir().ok()?;
    if cwd.join("daemon").join("src").join("server.ts").exists() {
        return Some(cwd);
    }
    None
}

/// Usable dev root for spawning `bun run daemon/src/server.ts`:
/// requires DEV_MODE=true or a dev exe. In production returns None even when
/// the cwd falls inside the repo (see note in `ensure_daemon_spawned`).
fn find_dev_root() -> Option<std::path::PathBuf> {
    if std::env::var("DEV_MODE").as_deref() == Ok("true") {
        return find_project_root();
    }
    find_project_root_by_exe()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread::JoinHandle;

    fn test_agent(timeout: Duration) -> ureq::Agent {
        ureq::Agent::new_with_config(
            ureq::Agent::config_builder()
                .timeout_connect(Some(timeout))
                .timeout_per_read(Some(timeout))
                .timeout_per_write(Some(timeout))
                .build(),
        )
    }

    fn fake_daemon(
        request_count: usize,
        delay: Duration,
    ) -> (String, JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback listener");
        let address = listener.local_addr().expect("read listener address");
        let worker = std::thread::spawn(move || {
            let mut requests = Vec::with_capacity(request_count);
            for _ in 0..request_count {
                let (mut stream, _) = listener.accept().expect("accept local request");
                let mut bytes = [0; 2048];
                let read = stream.read(&mut bytes).expect("read local request");
                let request = String::from_utf8_lossy(&bytes[..read]).into_owned();
                let path = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/")
                    .to_string();
                requests.push(request);

                if !delay.is_zero() {
                    std::thread::sleep(delay);
                }
                let (status, body) = match path.as_str() {
                    "/health" => ("200 OK", r#"{"status":"ok"}"#),
                    "/api/v1/version" => ("200 OK", r#"{"version":"2.3.4"}"#),
                    "/api/v1/admin/prepare-update" | "/api/v1/admin/shutdown" => {
                        ("200 OK", r#"{"ok":true}"#)
                    }
                    "/unavailable" => ("503 Service Unavailable", "unavailable"),
                    "/malformed-version" => ("200 OK", r#"{"version":42}"#),
                    _ => ("404 Not Found", "not found"),
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            }
            requests
        });
        (format!("http://{address}"), worker)
    }

    #[test]
    fn local_daemon_routes_probe_health_version_and_admin_actions() {
        let (base_url, worker) = fake_daemon(4, Duration::ZERO);
        let agent = test_agent(Duration::from_secs(1));

        let health = check_api_with_agent(
            4567,
            &format!("{base_url}/health"),
            &agent,
        );
        assert_eq!(health.state, State::Ok);
        assert_eq!(health.detail, ":4567");
        assert_eq!(
            installed_version_with_agent(&agent, &format!("{base_url}/api/v1/version")),
            Some("2.3.4".to_string())
        );
        assert!(post_ok_with_agent(
            &agent,
            &format!("{base_url}/api/v1/admin/prepare-update")
        ));
        assert!(post_ok_with_agent(
            &agent,
            &format!("{base_url}/api/v1/admin/shutdown")
        ));

        let requests = worker.join().expect("fake daemon completed");
        assert!(requests[0].starts_with("GET /health "));
        assert!(requests[1].starts_with("GET /api/v1/version "));
        assert!(requests[2].starts_with("POST /api/v1/admin/prepare-update "));
        assert!(requests[3].starts_with("POST /api/v1/admin/shutdown "));
    }

    #[test]
    fn probes_report_unavailable_and_reject_malformed_version_data() {
        let (base_url, unavailable_worker) = fake_daemon(1, Duration::ZERO);
        let agent = test_agent(Duration::from_secs(1));
        let unavailable = check_api_with_agent(
            4568,
            &format!("{base_url}/unavailable"),
            &agent,
        );
        assert_eq!(unavailable.state, State::Down);
        assert_eq!(unavailable.detail, ":4568");
        unavailable_worker.join().expect("fake daemon completed");

        let (base_url, malformed_worker) = fake_daemon(1, Duration::ZERO);
        assert_eq!(
            installed_version_with_agent(&agent, &format!("{base_url}/malformed-version")),
            None
        );
        malformed_worker.join().expect("fake daemon completed");
    }

    /// Serves ONE HTTP request with the given status/body (for the
    /// `/index.html` probe: tests the single attempt, without retries).
    fn serve_frontend_once(
        status: &str,
        content_type: &str,
        body: &str,
    ) -> (String, JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback listener");
        let address = listener.local_addr().expect("read listener address");
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept local request");
            let mut bytes = [0; 2048];
            let _ = stream.read(&mut bytes);
            let _ = stream.write_all(response.as_bytes());
        });
        (format!("http://{address}/index.html"), worker)
    }

    #[test]
    fn embebido_sirve_index_exige_html_de_app() {
        let agent = test_agent(Duration::from_secs(2));
        // Real app (Astro): 200 + html tag → Ok (uppercase too).
        for body in [
            "<!DOCTYPE html><html lang=\"es\"><head></head><body>hola</body></html>",
            "<HTML><BODY>mayúsculas</BODY></HTML>",
        ] {
            let (url, worker) = serve_frontend_once("200 OK", "text/html", body);
            assert!(
                managed_frontend_index_with_agent(&agent, &url).is_ok(),
                "body: {body}"
            );
            worker.join().expect("fake frontend completed");
        }
        // v1.44.2 regression: unresolvable web-dist → the embedded server replies 200
        // with its diagnostic page (see daemon/src/server.ts), not the app.
        let (url, worker) = serve_frontend_once(
            "200 OK",
            "text/html",
            "BunDeck Frontend Server<br>CWD: C:\\x<br><br>Checked paths:<br>C:\\y: false",
        );
        let err = managed_frontend_index_with_agent(&agent, &url).unwrap_err();
        assert!(err.contains("diagnóstico"), "mensaje útil: {err}");
        worker.join().expect("fake frontend completed");
        // 200 with non-HTML content (e.g. JSON) is a broken web too.
        let (url, worker) =
            serve_frontend_once("200 OK", "application/json", r#"{"ok":true}"#);
        let err = managed_frontend_index_with_agent(&agent, &url).unwrap_err();
        assert!(err.contains("sin HTML"), "mensaje útil: {err}");
        worker.join().expect("fake frontend completed");
        // Embedded 404/500: broken, with the code in the message.
        for status in ["404 Not Found", "500 Internal Server Error"] {
            let (url, worker) = serve_frontend_once(status, "text/html", "nope");
            let err = managed_frontend_index_with_agent(&agent, &url).unwrap_err();
            assert!(err.contains("HTTP"), "código en el mensaje: {err}");
            worker.join().expect("fake frontend completed");
        }
    }

    #[test]
    fn verificacion_degrada_en_dev_y_falla_sin_frontend() {
        // DEV_MODE: no network touched, immediate degrade to API-only.
        assert_eq!(
            verify_managed_frontend_index_at(true, "http://127.0.0.1:9/index.html"),
            Ok(FrontendIndex::SkippedDev)
        );
        // Closed port (nothing bound): after the retries it is an error. In
        // prod the same process serves API and embedded, so "API OK +
        // embedded down" is a broken web, not "unverifiable".
        let err = verify_managed_frontend_index_at(
            false,
            &format!("http://127.0.0.1:{}/index.html", pick_free_port()),
        )
        .unwrap_err();
        assert!(err.contains("sin respuesta"), "mensaje útil: {err}");
    }

    #[test]
    fn verificacion_embebida_respeta_frontend_port() {
        let _lock = lock_port_env();
        let front = pick_free_port();
        let _env = PortEnvGuard::set(pick_free_port(), pick_free_port(), front);
        // Without DEV_MODE there is an embedded server to verify: the real probe reads
        // FRONTEND_PORT from the environment (save/remove/restore pattern as in
        // `dev_fallback_por_cwd_no_activo_sin_dev_mode`).
        let prev_dev = std::env::var("DEV_MODE").ok();
        std::env::remove_var("DEV_MODE");
        // The fake embedded server serves ONE request: bound before probing,
        // so the first attempt connects already (no retries).
        let listener =
            std::net::TcpListener::bind(("127.0.0.1", front)).expect("bind fake frontend");
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept local request");
            let mut bytes = [0; 2048];
            let _ = stream.read(&mut bytes);
            let body = "<!DOCTYPE html><html><body>app</body></html>";
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes());
        });
        let result = verify_managed_frontend_index();
        match prev_dev {
            Some(v) => std::env::set_var("DEV_MODE", v),
            None => std::env::remove_var("DEV_MODE"),
        }
        worker.join().expect("fake frontend completed");
        assert_eq!(result, Ok(FrontendIndex::Served));
    }

    #[test]
    fn health_probe_respects_http_read_timeout() {
        let (base_url, worker) = fake_daemon(1, Duration::from_millis(200));
        let agent = test_agent(Duration::from_millis(40));
        let probe = check_api_with_agent(4569, &format!("{base_url}/health"), &agent);

        assert_eq!(probe.state, State::Down);
        assert_eq!(probe.detail, ":4569");
        worker.join().expect("fake daemon completed");
    }

    /// The apply flag starts off: the monitor only pauses spawns while
    /// a real apply raises it (see finish_apply in main.rs).
    #[test]
    fn update_flag_is_off_by_default() {
        use std::sync::atomic::Ordering;
        assert!(!UPDATE_IN_PROGRESS.load(Ordering::SeqCst));
    }

    #[test]
    fn mismatch_solo_con_versiones_distintas_conocidas() {        // Stale/foreign zombie: respawn.
        assert!(daemon_needs_respawn_for_mismatch(
            Some("1.31.0"),
            Some("1.30.0")
        ));
        // Up to date: hands off.
        assert!(!daemon_needs_respawn_for_mismatch(
            Some("1.31.0"),
            Some("1.31.0")
        ));
        // API down or legacy install with no active version: normal startup, no mismatch.
        assert!(!daemon_needs_respawn_for_mismatch(
            Some("1.31.0"),
            None
        ));
        assert!(!daemon_needs_respawn_for_mismatch(None, Some("1.30.0")));
        assert!(!daemon_needs_respawn_for_mismatch(None, None));
    }

    #[test]
    fn gate_frena_respawns_tras_n_rachas_y_pide_reinstalar() {
        // Streak 0..MAX: respawn allowed (the zombie may be
        // transient: a half-done apply, a deferred shutdown…).
        assert!(mismatch_respawn_allowed(0));
        assert!(mismatch_respawn_allowed(1));
        assert!(mismatch_respawn_allowed(MAX_MISMATCH_RESPAWNS - 1));
        // At the cap: stop respawning silently.
        assert!(!mismatch_respawn_allowed(MAX_MISMATCH_RESPAWNS));
        assert!(!mismatch_respawn_allowed(MAX_MISMATCH_RESPAWNS + 10));
        // The message is localized (issue #3): it only must carry
        // current/active plus the effective-language (or both) wording.
        let msg = stale_binary_message("1.33.0", "1.30.0");
        assert!(msg.contains("1.33.0"), "activa: {msg}");
        assert!(msg.contains("1.30.0"), "en uso: {msg}");
        assert!(
            msg.contains("active.json"),
            "menciona active.json: {msg}"
        );
        // EN/ES parity of the template.
        let en = crate::strings::get_in(crate::strings::Lang::En, "log.stale_binary");
        let es = crate::strings::get_in(crate::strings::Lang::Es, "log.stale_binary");
        assert!(en.contains("active.json") && es.contains("active.json"));
    }

    #[test]
    fn fail_loud_gate_y_apertura_del_panel() {
        // Without a mismatch the gate is never active and the panel may open
        // (including legacy with no active version to judge).
        assert!(!stale_gate_active(0));
        assert!(!stale_gate_active(MAX_MISMATCH_RESPAWNS - 1));
        assert!(stale_gate_active(MAX_MISMATCH_RESPAWNS));
        assert!(stale_gate_active(MAX_MISMATCH_RESPAWNS + 10));

        // Panel: only with converging versions.
        assert!(dashboard_open_allowed(Some("1.33.0"), Some("1.33.0")));
        assert!(dashboard_open_allowed(None, Some("1.30.0")));
        assert!(dashboard_open_allowed(Some("1.33.0"), None));
        assert!(dashboard_open_allowed(None, None));
        // Mismatch = stale API: neither open nor serve as connected.
        assert!(!dashboard_open_allowed(Some("1.33.0"), Some("1.30.0")));

        // The status error is localized (issue #3): it carries the gate
        // context plus the versions.
        let err = stale_status_error("1.33.0", "1.30.0");
        assert!(err.contains("1.33.0"), "activa: {err}");
        assert!(err.contains("1.30.0"), "en uso: {err}");
    }

    #[test]
    fn dashboard_solo_se_abre_con_api_y_frontend_ok() {
        // Anti-zombie: without API Ok the browser never opens (no blind URL
        // to localhost:3002 leaving a "browser open but disconnected" state).
        assert!(!dashboard_ready_to_open(false, false, false));
        assert!(!dashboard_ready_to_open(true, false, false));
        assert!(!dashboard_ready_to_open(false, true, false));
        assert!(dashboard_ready_to_open(true, true, false));
        assert!(dashboard_ready_to_open(true, true, true));
    }

    /// The cwd fallback must never sneak the developer's repo into
    /// production: with DEV_MODE off it always returns None, and the
    /// runner's cwd (launcher/) is not a daemon checkout either.
    #[test]
    fn dev_fallback_por_cwd_no_activo_sin_dev_mode() {
        let prev = std::env::var("DEV_MODE").ok();
        std::env::remove_var("DEV_MODE");
        assert!(find_project_root_by_cwd().is_none());
        assert_eq!(find_dev_root(), find_project_root_by_exe());
        match prev {
            Some(v) => std::env::set_var("DEV_MODE", v),
            None => std::env::remove_var("DEV_MODE"),
        }
    }

    #[test]
    fn spotify_auth_helper_spawns_detached_with_api_port() {
        // The helper must launch through spotify_auth_command (hidden on
        // Windows) with the daemon API port, detached (null stdio).
        let helper = std::path::Path::new("/fake/bundeck-spotify-auth");
        let cmd = spotify_auth_command(helper, "3001");
        assert_eq!(
            cmd.get_program().to_string_lossy(),
            "/fake/bundeck-spotify-auth"
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args, vec!["--api-port".to_string(), "3001".to_string()]);
    }

    fn pick_free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0")
            .expect("bind ephemeral port")
            .local_addr()
            .expect("read ephemeral port")
            .port()
    }

    struct PortEnvGuard {
        saved: Vec<(&'static str, Option<String>)>,
    }

    /// Tests touching PORT/WS_PORT/FRONTEND_PORT share the process env
    /// and run on parallel threads: without this lock they stomp each
    /// other's ports and `stack_down` sees the other test's stack (down).
    static PORT_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn lock_port_env() -> std::sync::MutexGuard<'static, ()> {
        PORT_ENV_LOCK
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    impl PortEnvGuard {
        fn set(api: u16, ws: u16, front: u16) -> Self {
            let saved = ["PORT", "WS_PORT", "FRONTEND_PORT"]
                .iter()
                .map(|k| (*k, std::env::var(k).ok()))
                .collect();
            // These tests are the only ones touching these envs and they restore
            // them on exit (even on panic, via Drop).
            std::env::set_var("PORT", api.to_string());
            std::env::set_var("WS_PORT", ws.to_string());
            std::env::set_var("FRONTEND_PORT", front.to_string());
            Self { saved }
        }
    }

    impl Drop for PortEnvGuard {
        fn drop(&mut self) {
            for (key, value) in self.saved.drain(..) {
                match value {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
        }
    }

    /// The frontend probe always tries :4321 first (dev Astro). When a
    /// dev-stack is up, these tests are skipped: they cannot be isolated.
    fn dev_frontend_busy() -> bool {
        let addr: SocketAddr = "127.0.0.1:4321".parse().expect("loopback 4321");
        TcpStream::connect_timeout(&addr, Duration::from_millis(100)).is_ok()
    }

    /// Waits until all 3 ports accept connections (the fake-stack threads
    /// bind asynchronously: without this the first snapshot may probe
    /// before the bind and see "down" — flake seen on Windows CI).
    /// Sends a minimal GET so the fake server does not hang in its
    /// 500ms read timeout.
    fn wait_for_ports(api: u16, ws: u16, front: u16) {
        use std::io::{Read, Write};
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        for port in [api, ws, front] {
            while std::time::Instant::now() < deadline {
                let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
                match TcpStream::connect_timeout(&addr, Duration::from_millis(100)) {
                    Ok(mut stream) => {
                        let _ = stream
                            .set_read_timeout(Some(Duration::from_millis(500)));
                        let _ = stream.write_all(b"GET /health HTTP/1.0\r\n\r\n");
                        let mut buf = [0u8; 64];
                        let _ = stream.read(&mut buf);
                        break;
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(20)),
                }
            }
        }
    }

    /// Serves "stack up" on all 3 ports for `serve_for`: minimal HTTP 200
    /// on API and frontend, open TCP on WS. On expiry the threads drop
    /// the listeners and the stack falls by itself (no signalling).
    fn serve_fake_stack(
        api: u16,
        ws: u16,
        front: u16,
        serve_for: Duration,
    ) -> Vec<std::thread::JoinHandle<()>> {
        fn serve(port: u16, http: bool, serve_for: Duration) -> std::thread::JoinHandle<()> {
            std::thread::spawn(move || {
                let listener = std::net::TcpListener::bind(("127.0.0.1", port))
                    .expect("bind fake stack port");
                listener
                    .set_nonblocking(true)
                    .expect("nonblocking fake listener");
                let deadline = std::time::Instant::now() + serve_for;
                while std::time::Instant::now() < deadline {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            if http {
                                use std::io::{Read, Write};
                                let mut stream = stream;
                                // Read to the end of the headers: replying after
                                // a single short read cuts the request in half
                                // and the client sees RST (failure seen on Windows).
                                let _ = stream.set_read_timeout(Some(
                                    Duration::from_millis(1500),
                                ));
                                let mut buf = Vec::new();
                                let mut chunk = [0u8; 1024];
                                loop {
                                    match stream.read(&mut chunk) {
                                        Ok(0) => break,
                                        Ok(n) => {
                                            buf.extend_from_slice(&chunk[..n]);
                                            if buf.windows(4).any(|w| w == b"\r\n\r\n")
                                                || buf.len() >= 8192
                                            {
                                                break;
                                            }
                                        }
                                        Err(_) => break,
                                    }
                                }
                                let _ = stream.write_all(
                                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                                );
                            }
                            // WS: accepting is enough; the connect is already Ok.
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            std::thread::sleep(Duration::from_millis(20));
                        }
                        Err(_) => break,
                    }
                }
                // On exit the listener is dropped: the port goes down.
            })
        }
        vec![
            serve(api, true, serve_for),
            serve(ws, false, serve_for),
            serve(front, true, serve_for),
        ]
    }

    #[test]
    fn stack_down_when_nothing_listens() {
        if dev_frontend_busy() {
            eprintln!("skip: hay dev-stack en :4321");
            return;
        }
        let _lock = lock_port_env();
        let _env = PortEnvGuard::set(pick_free_port(), pick_free_port(), pick_free_port());
        assert!(stack_down());
    }

    #[test]
    fn stack_down_transitions_from_up_to_down() {
        if dev_frontend_busy() {
            eprintln!("skip: hay dev-stack en :4321");
            return;
        }
        let _lock = lock_port_env();
        let (api, ws, front) = (pick_free_port(), pick_free_port(), pick_free_port());
        let _env = PortEnvGuard::set(api, ws, front);
        let workers = serve_fake_stack(api, ws, front, Duration::from_secs(3));
        // Threads bind asynchronously: wait until they accept before
        // asserting the stack is up (flake on Windows CI).
        wait_for_ports(api, ws, front);
        // The fake stack answers: it is not down.
        assert!(!stack_down());
        // When serving expires the ports fall: wait_for_stack_down returns
        // by itself (and fast after the fall, not after a 20s timeout).
        let start = std::time::Instant::now();
        wait_for_stack_down();
        assert!(start.elapsed() < Duration::from_secs(20));
        assert!(stack_down());
        for w in workers {
            w.join().expect("fake stack thread finished");
        }
    }

    /// The apply gate only looks at managed ports (API + WS + embedded)
    /// and never `:4321`: a foreign dev Astro must not block the update.
    /// Unlike `stack_down`, this test needs no skip when a dev-stack is
    /// up on :4321 (that port is never probed).
    #[test]
    fn daemon_stack_down_tracks_managed_ports_only() {
        let _lock = lock_port_env();
        let (api, ws, front) = (pick_free_port(), pick_free_port(), pick_free_port());
        let _env = PortEnvGuard::set(api, ws, front);
        // Nothing listening on the managed ports: down.
        assert!(daemon_stack_down());
        let workers = serve_fake_stack(api, ws, front, Duration::from_secs(3));
        wait_for_ports(api, ws, front);
        // All three managed ports answer: up.
        assert!(!daemon_stack_down());
        for w in workers {
            w.join().expect("fake stack thread finished");
        }
        // When serving expires they fall: down again.
        assert!(daemon_stack_down());
    }
}
