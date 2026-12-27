//! Launcher supervision of user Virtual Decks (item 241, Phase 3).
//!
//! DESIGN (chosen over the 237 report's "one process, N windows"):
//! one `bundeck-virtual-deck` process per virtual device definition —
//! it reuses the Phase 1/2 per-device identity (`virtual-deck-<uuid>`,
//! pidfile single-instance) and isolates crashes/CPU per deck. The
//! launcher is the supervisor, like it already spawns the daemon
//! (`monitor::ensure_daemon_spawned`) and the Spotify helper on demand:
//! a background poll (~5 s, same loop as the Spotify login-request)
//! fetches `GET /api/v1/virtual-decks` and reconciles:
//! - `enabled && autostart`           -> ensure spawned
//! - `enabled && !autostart`          -> spawned only when shown from
//!   the tray or a web "Probar" request is pending (the daemon records
//!   `testRequestedAt`; the supervisor consumes it once)
//! - paused, deleted, or daemon gone  -> stopped (deleted definitions
//!   disappear from the list, so their processes are reaped here, from
//!   the tracked map and from a per-poll disk pidfile scan)
//!
//! Crash-loop guard (review F1): a process dying <10s after spawn
//! increments a per-deck failure counter and respawns are backed off
//! exponentially (5s * 2^n, capped at 300s). The counter resets after
//! >30s survival, on definition change, and on manual tray Show; the
//! intentional always-on-top restart never counts as a crash. A
//! manually started legacy binary (no `--device-id`) serving a listed
//! deviceId is adopted by pid instead of double-spawned (F4).
//!
//! Hide == stop: the Phase 1/2 binary has no hidden-window mode, so
//! tray "Ocultar" terminates the process and "Mostrar" spawns it
//! again. CPU while hidden is therefore exactly zero, and no second
//! lifecycle state needs tracking. The price is a ~0.5-1 s spawn on
//! show, documented in the PR.
//!
//! The binary receives its definition through a per-device config
//! file (`<data>/virtual-deck/<deviceId>/config.json`, bounds from a
//! previous run preserved) written by `spawn_virtual_deck` before
//! spawning with `--device-id <id> --data-dir <data>`. The pidfile
//! lives in that same per-device directory (`instance.pid`), so N
//! decks never collide and a second start for the same deviceId still
//! exits with the Phase 1 clear message/code.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Binary supervised (sibling of the launcher exe, installed or dev).
pub const VIRTUAL_DECK_BIN_NAME: &str = "bundeck-virtual-deck";
/// Daemon endpoint with every user definition (item 241).
pub const DEFINITIONS_PATH: &str = "/api/v1/virtual-decks";

/// One user Virtual Deck definition as served by the daemon.
#[derive(Debug, Clone, PartialEq)]
pub struct VirtualDeckDefinition {
    pub id: String,
    pub name: String,
    /** `keys` (5x3) or `plus` (4x2 + 4 dials + strip). */
    pub virtual_model: String,
    pub cols: u32,
    pub rows: u32,
    pub enabled: bool,
    pub autostart: bool,
    pub opacity_rest: u32,
    pub always_on_top: bool,
    pub scale: String,
    pub scale_factor: f64,
    pub test_requested_at: Option<String>,
    /// Pending "reset position" request (item 241 F6; consumed once,
    /// cleared by the daemon on the deck's next hello).
    pub reset_requested_at: Option<String>,
    /// Last reported window visibility (item 245): `Some(true)` after
    /// the binary's hello / tray Show, `Some(false)` after the
    /// in-window Close button / tray Hide, `None` when the daemon has
    /// never seen a report (older daemon or never spawned).
    pub window_shown: Option<bool>,
}

impl VirtualDeckDefinition {
    pub fn is_plus(&self) -> bool {
        self.virtual_model == "plus"
    }

    /// Effective geometry: the Plus model is fixed at 4x2.
    pub fn effective_cols_rows(&self) -> (u32, u32) {
        if self.is_plus() {
            (4, 2)
        } else {
            (self.cols.clamp(1, 16), self.rows.clamp(1, 16))
        }
    }
}

/// Scale step -> numeric factor (mirror of the daemon's table).
pub fn scale_factor_for(scale: &str) -> f64 {
    match scale.trim().to_uppercase().as_str() {
        "S" => 0.75,
        "L" => 1.25,
        _ => 1.0,
    }
}

fn normalize_scale(raw: Option<&serde_json::Value>) -> String {
    match raw.and_then(|v| v.as_str()) {
        Some(s) if s.eq_ignore_ascii_case("S") => "S".to_string(),
        Some(s) if s.eq_ignore_ascii_case("L") => "L".to_string(),
        _ => "M".to_string(),
    }
}

fn as_bool(v: Option<&serde_json::Value>, fallback: bool) -> bool {
    match v {
        Some(serde_json::Value::Bool(b)) => *b,
        Some(serde_json::Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        _ => fallback,
    }
}

/// Parses a `GET /api/v1/virtual-decks` body (bare array or wrapped
/// `{devices:[...]}`). Tolerant by design: bad items are skipped and
/// bad fields fall back to the daemon defaults (opacity clamped
/// 15..90). Pure: the HTTP fetch is a thin wrapper around this.
pub fn parse_definitions(text: &str) -> Vec<VirtualDeckDefinition> {
    let v: serde_json::Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let arr: &[serde_json::Value] = match &v {
        serde_json::Value::Array(a) => a.as_slice(),
        _ => v
            .get("devices")
            .and_then(|d| d.as_array())
            .map(|a| a.as_slice())
            .unwrap_or(&[]),
    };
    let mut out = Vec::new();
    for item in arr {
        let id = item
            .get("id")
            .or_else(|| item.get("deviceId"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if !id.starts_with("virtual-deck-") || id.len() <= "virtual-deck-".len() {
            continue; // physical HW / dev simulator: never supervised here
        }
        let model_raw = item
            .get("virtualModel")
            .and_then(|x| x.as_str())
            .unwrap_or_else(|| item.get("model").and_then(|x| x.as_str()).unwrap_or("keys"));
        let virtual_model = if model_raw.eq_ignore_ascii_case("plus") {
            "plus".to_string()
        } else {
            "keys".to_string()
        };
        let opacity_raw = item.get("opacityRest").and_then(|x| x.as_f64()).unwrap_or(40.0);
        let scale = normalize_scale(item.get("scale"));
        let scale_factor = item
            .get("scaleFactor")
            .and_then(|x| x.as_f64())
            .filter(|f| f.is_finite() && *f > 0.0)
            .unwrap_or_else(|| scale_factor_for(&scale));
        out.push(VirtualDeckDefinition {
            id,
            name: item
                .get("name")
                .and_then(|x| x.as_str())
                .unwrap_or("Virtual Deck")
                .trim()
                .to_string(),
            virtual_model,
            cols: item.get("cols").and_then(|x| x.as_u64()).unwrap_or(5) as u32,
            rows: item.get("rows").and_then(|x| x.as_u64()).unwrap_or(3) as u32,
            enabled: as_bool(item.get("enabled"), !as_bool(item.get("paused"), false)),
            autostart: as_bool(item.get("autostart"), false),
            opacity_rest: opacity_raw.round().clamp(15.0, 90.0) as u32,
            always_on_top: as_bool(item.get("alwaysOnTop"), true),
            scale,
            scale_factor,
            test_requested_at: item
                .get("testRequestedAt")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            reset_requested_at: item
                .get("resetRequestedAt")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            window_shown: match item.get("windowShown") {
                Some(serde_json::Value::Bool(b)) => Some(*b),
                _ => None,
            },
        });
    }
    out
}

/// Should this deck be running right now? (pure decision)
///
/// Autostart ensures the deck up — unless it was explicitly closed
/// (`window_shown == Some(false)` from the in-window Close button or
/// tray Hide, item 245): an explicit close sticks and is not
/// respawned on the next poll. `None` (never reported) keeps the
/// autostart behaviour for definitions from older daemons.
pub fn desired_running(
    def: &VirtualDeckDefinition,
    manually_shown: bool,
    test_request_new: bool,
) -> bool {
    def.enabled
        && (manually_shown
            || test_request_new
            || (def.autostart && def.window_shown != Some(false)))
}

/// Syncs the RAM manual-show set from a definition's reported
/// visibility (pure; item 245): shown decks stay wanted, explicitly
/// closed decks are forgotten so the poll cannot resurrect them.
/// `None` (never reported) leaves the set untouched.
pub fn apply_window_shown(manual_show: &mut std::collections::HashSet<String>, def: &VirtualDeckDefinition) {
    match def.window_shown {
        Some(true) => {
            manual_show.insert(def.id.clone());
        }
        Some(false) => {
            manual_show.remove(&def.id);
        }
        None => {}
    }
}

// ---------------------------------------------------------------------------
// Crash-loop backoff (review F1): a deck that dies right after spawn
// must not be respawned every poll forever. Pure decisions below; the
// stateful bookkeeping lives in SupervisorState (failures /
// next_retry_at / last_spawn_at).
// ---------------------------------------------------------------------------

/// Base backoff before the first respawn attempt after a crash (ms).
pub const BACKOFF_BASE_MS: u64 = 5_000;
/// Backoff cap (ms): never wait longer than this per deck.
pub const BACKOFF_CAP_MS: u64 = 300_000;
/// A death within this window after spawn counts as a crash (ms).
pub const CRASH_WINDOW_MS: u64 = 10_000;
/// Survival beyond this after spawn resets the failure counter (ms).
pub const SURVIVAL_RESET_MS: u64 = 30_000;

/// Exponential backoff for the n-th consecutive crash (n>=1):
/// 5s, 10s, 20s, ... capped at 300s. (pure)
pub fn backoff_for(failures: u32) -> Duration {
    let shift = failures.saturating_sub(1).min(10);
    Duration::from_millis((BACKOFF_BASE_MS << shift).min(BACKOFF_CAP_MS))
}

/// Backoff to enforce after a death `crashed_after_spawn_ms` after the
/// spawn, given the consecutive-failure count including this death.
/// `None` = the process lived long enough to not count as a crash.
/// (pure; reviewer-named decision)
pub fn next_retry_backoff(failures: u32, crashed_after_spawn_ms: u64) -> Option<Duration> {
    if crashed_after_spawn_ms < CRASH_WINDOW_MS {
        Some(backoff_for(failures.max(1)))
    } else {
        None
    }
}

/// Is a respawn allowed at `now` given the stored retry instant?
/// (pure; `None` = no backoff pending)
pub fn retry_due(now: Instant, next_retry_at: Option<Instant>) -> bool {
    next_retry_at.map(|t| now >= t).unwrap_or(true)
}

/// Has a process survived long enough to reset its failure counter?
/// (pure)
pub fn survived_reset_due(elapsed_since_spawn_ms: u64) -> bool {
    elapsed_since_spawn_ms > SURVIVAL_RESET_MS
}

/// Legacy adoption decision (review F4): a manually started Phase 1/2
/// binary (no `--device-id`) writes the SHARED legacy dir
/// (`virtual-deck/instance.pid` + `virtual-deck/config.json`). When
/// that config's deviceId matches a definition and the pid is live,
/// the supervisor ADOPTS it (tracks the pid, spawns nothing) instead
/// of starting a second process for the same deviceId. Stopping via
/// the supervisor (paused/deleted/hide) then stops the adopted pid;
/// its older config applies until its next natural restart. (pure)
pub fn legacy_adoption_pid(
    legacy_pid: Option<u32>,
    legacy_alive: bool,
    legacy_config_device_id: Option<&str>,
    target_id: &str,
) -> Option<u32> {
    match (legacy_pid, legacy_alive, legacy_config_device_id) {
        (Some(pid), true, Some(cfg_id)) if pid != 0 && cfg_id == target_id => Some(pid),
        _ => None,
    }
}

/// Disk-scan orphan decision (review F5b): per-device pidfile dirs
/// present on disk whose id is not among the current definitions.
/// (pure)
pub fn orphan_disk_ids(disk_ids: &[String], wanted: &[&str]) -> Vec<String> {
    disk_ids
        .iter()
        .filter(|id| !wanted.iter().any(|w| *w == id.as_str()))
        .cloned()
        .collect()
}

/// Should a pending reset-position request act now? (pure; item 241
/// F6 — same consume-once shape as the web test request)
pub fn should_reset_position(requested: Option<&str>, served: Option<&str>) -> bool {
    match (requested, served) {
        (Some(r), s) => s != Some(r),
        _ => false,
    }
}

/// Config JSON with saved window bounds removed (reset position):
/// the binary then starts clamped to the default corner. Pure.
pub fn strip_bounds(value: &serde_json::Value) -> serde_json::Value {
    let mut v = value.clone();
    if let Some(obj) = v.as_object_mut() {
        obj.remove("bounds");
        obj.remove("displayUuid");
    }
    v
}

/// Stable signature of the definition fields that affect a running
/// process; a change resets the crash counter (new config, new try).
fn definition_signature(def: &VirtualDeckDefinition) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}",
        def.virtual_model,
        def.cols,
        def.rows,
        def.enabled,
        def.autostart,
        def.opacity_rest,
        def.always_on_top,
        def.scale,
        def.name,
    )
}

/// Per-device config JSON for the binary: definition fields over the
/// preserved local state (bounds/display/click-through). Pure.
pub fn build_config_json(
    existing: Option<&serde_json::Value>,
    def: &VirtualDeckDefinition,
) -> serde_json::Value {
    let mut obj = match existing {
        Some(serde_json::Value::Object(m)) => m.clone(),
        _ => serde_json::Map::new(),
    };
    let (cols, rows) = def.effective_cols_rows();
    obj.insert("deviceId".into(), serde_json::json!(def.id));
    obj.insert("name".into(), serde_json::json!(def.name));
    obj.insert(
        "model".into(),
        if def.is_plus() {
            serde_json::json!("plus")
        } else {
            serde_json::Value::Null
        },
    );
    obj.insert("cols".into(), serde_json::json!(cols));
    obj.insert("rows".into(), serde_json::json!(rows));
    obj.insert("opacityRest".into(), serde_json::json!(def.opacity_rest));
    obj.insert("alwaysOnTop".into(), serde_json::json!(def.always_on_top));
    obj.insert("scale".into(), serde_json::json!(def.scale));
    obj.insert("enabled".into(), serde_json::json!(def.enabled));
    serde_json::Value::Object(obj)
}

/// `<data>/virtual-deck/<deviceId>/` — config + pidfile home.
pub fn per_device_dir(data_dir: &Path, device_id: &str) -> PathBuf {
    data_dir.join("virtual-deck").join(device_id)
}

fn data_dir() -> PathBuf {
    crate::updater::user_data_dir()
}

fn definitions_url() -> String {
    format!(
        "http://127.0.0.1:{}{}",
        crate::monitor::api_port(),
        DEFINITIONS_PATH
    )
}

fn http_agent() -> ureq::Agent {
    ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1200)))
            .timeout_per_read(Some(Duration::from_millis(2000)))
            .timeout_per_write(Some(Duration::from_millis(1200)))
            .build(),
    )
}

/// Fetches the definitions from the daemon (`None` when it is down).
pub fn fetch_definitions() -> Option<Vec<VirtualDeckDefinition>> {
    let mut body = http_agent().get(&definitions_url()).call().ok()?;
    let text = body.body_mut().read_to_string().ok()?;
    Some(parse_definitions(&text))
}

/// PUTs a partial settings patch to the daemon; true on 2xx.
pub fn patch_definition(device_id: &str, patch: serde_json::Value) -> bool {
    let url = format!("{}/{}", definitions_url(), device_id);
    http_agent().put(&url).send_json(patch).is_ok()
}

/// Binary next to this exe (installed `versions/<ver>/` or dev target).
pub fn find_virtual_deck_binary() -> Option<PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for name in ["bundeck-virtual-deck.exe", "bundeck-virtual-deck"] {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Writes the per-device config (preserving bounds) before a spawn.
fn write_definition_config(def: &VirtualDeckDefinition) -> Option<PathBuf> {
    let dir = per_device_dir(&data_dir(), &def.id);
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join("config.json");
    let existing = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok());
    let value = build_config_json(existing.as_ref(), def);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, value.to_string()).ok()?;
    std::fs::rename(&tmp, &path).ok()?;
    Some(path)
}

/// Detached spawn command for one deck (hidden console on Windows,
/// stdio null, like every other launcher spawn). Testable shape.
pub fn virtual_deck_command(
    exe: &Path,
    device_id: &str,
    data_dir: &Path,
) -> std::process::Command {
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("--device-id")
        .arg(device_id)
        .arg("--data-dir")
        .arg(data_dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

/// Is a pid alive? (same cheap check the binary's pidfile guard uses)
pub fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        use windows::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                Ok(handle) => {
                    let mut code: u32 = 0;
                    let ok = GetExitCodeProcess(handle, &mut code).is_ok();
                    let _ = windows::Win32::Foundation::CloseHandle(handle);
                    ok && code == 259 // STILL_ACTIVE
                }
                Err(_) => false,
            }
        }
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

/// Bounded wait for a pid to actually die (Unix kill is async; a
/// respawn racing the old pidfile would exit 2 on the instance guard).
fn wait_pid_dead(pid: u32) {
    for _ in 0..50 {
        if !process_alive(pid) {
            return;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

fn stop_pid(pid: u32) {
    if !process_alive(pid) {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .creation_flags(0x08000000)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args([&pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

/// Pid recorded by the binary's own single-instance guard.
fn pidfile_pid(device_id: &str) -> Option<u32> {
    let path = per_device_dir(&data_dir(), device_id).join("instance.pid");
    std::fs::read_to_string(path)
        .ok()?
        .trim()
        .parse::<u32>()
        .ok()
        .filter(|pid| process_alive(*pid))
}

struct SupervisorState {
    running: HashMap<String, u32>,
    manual_show: HashSet<String>,
    served_tests: HashMap<String, String>,
    definitions: Vec<VirtualDeckDefinition>,
    /// Consecutive quick-death count per deck (review F1 backoff).
    failures: HashMap<String, u32>,
    /// Earliest instant a crashed deck may be spawned again.
    next_retry_at: HashMap<String, Instant>,
    /// Last successful spawn instant per deck (crash detection).
    last_spawn_at: HashMap<String, Instant>,
    /// Definition signatures at last poll (change resets failures).
    def_signatures: HashMap<String, String>,
    /// Consumed reset-position requests (review F6), RAM only; the
    /// daemon clears the key on the deck's next hello.
    served_resets: HashMap<String, String>,
    /// Last "binary not found" log instant per deck (log dedup).
    missing_log_at: HashMap<String, Instant>,
}

fn state() -> &'static Mutex<SupervisorState> {
    static STATE: OnceLock<Mutex<SupervisorState>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(SupervisorState {
            running: HashMap::new(),
            manual_show: HashSet::new(),
            served_tests: HashMap::new(),
            definitions: Vec::new(),
            failures: HashMap::new(),
            next_retry_at: HashMap::new(),
            last_spawn_at: HashMap::new(),
            def_signatures: HashMap::new(),
            served_resets: HashMap::new(),
            missing_log_at: HashMap::new(),
        })
    })
}

/// Forgets the crash backoff for one deck (survival >30s, definition
/// change, manual Show, and the intentional always-on-top restart).
fn reset_failures(st: &mut SupervisorState, device_id: &str) {
    st.failures.remove(device_id);
    st.next_retry_at.remove(device_id);
}

/// Marks a web test request consumed after a successful spawn AND
/// persists the deck like a manual Show (iteration 2 fix): without
/// the manual_show insert, the next poll would see test_new=false
/// (served here, and acked by the daemon on hello), autostart=false,
/// and stop the just-opened window ~5s later. Probar = Show from the
/// web; tray Hide, pausing, or deleting the definition close it again.
fn note_test_spawn_consumed(st: &mut SupervisorState, def: &VirtualDeckDefinition, test_new: bool) {
    if !test_new {
        return;
    }
    if let Some(at) = &def.test_requested_at {
        st.served_tests.insert(def.id.clone(), at.clone());
    }
    st.manual_show.insert(def.id.clone());
}

/// Drops every per-deck bookkeeping entry (deleted definition).
fn forget_deck(st: &mut SupervisorState, device_id: &str) {
    st.running.remove(device_id);
    st.manual_show.remove(device_id);
    st.served_tests.remove(device_id);
    st.failures.remove(device_id);
    st.next_retry_at.remove(device_id);
    st.last_spawn_at.remove(device_id);
    st.def_signatures.remove(device_id);
    st.served_resets.remove(device_id);
    st.missing_log_at.remove(device_id);
}

fn lock_state() -> std::sync::MutexGuard<'static, SupervisorState> {
    state().lock().unwrap_or_else(|p| p.into_inner())
}

/// Is a deck's process live right now? (tracked pid or its pidfile)
pub fn is_running(device_id: &str) -> bool {
    let st = lock_state();
    alive_pid(&st, device_id).is_some()
}

/// Legacy (shared-dir) pid adopted for `device_id`, if a manually
/// started Phase 1/2 binary is serving it (review F4).
fn legacy_pid_for(device_id: &str) -> Option<u32> {
    let dir = data_dir().join("virtual-deck");
    let pid: u32 = std::fs::read_to_string(dir.join("instance.pid"))
        .ok()?
        .trim()
        .parse()
        .ok()?;
    let cfg: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("config.json")).ok()?).ok()?;
    let cfg_id = cfg.get("deviceId").and_then(|v| v.as_str())?;
    legacy_adoption_pid(Some(pid), process_alive(pid), Some(cfg_id), device_id)
}

/// Tracked-or-pidfile pid for a deck (adopts processes from a previous
/// launcher session so a restart never double-spawns a deviceId, plus
/// a legacy manually-started binary serving the same deviceId).
fn alive_pid(st: &SupervisorState, device_id: &str) -> Option<u32> {
    if let Some(pid) = st.running.get(device_id).copied() {
        if process_alive(pid) {
            return Some(pid);
        }
    }
    pidfile_pid(device_id).or_else(|| legacy_pid_for(device_id))
}

/// All per-device pidfiles currently on disk: (deviceId, pid).
/// Scanned every poll so orphans from a previous launcher session
/// (definition deleted while we were down) are still reaped (F5b).
fn scan_pidfile_dirs() -> Vec<(String, u32)> {
    let root = data_dir().join("virtual-deck");
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(&root) else {
        return out;
    };
    for entry in entries.flatten() {
        let id = entry.file_name().to_string_lossy().to_string();
        if !id.starts_with("virtual-deck-") {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(entry.path().join("instance.pid")) {
            if let Ok(pid) = text.trim().parse::<u32>() {
                out.push((id, pid));
            }
        }
    }
    out
}

/// Removes saved bounds from the per-device config (reset position,
/// review F6). The next spawn then starts at the default corner.
fn clear_bounds_in_config(device_id: &str) {
    let path = per_device_dir(&data_dir(), device_id).join("config.json");
    let Ok(text) = std::fs::read_to_string(&path) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return;
    };
    let stripped = strip_bounds(&value);
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, stripped.to_string()).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

/// Spawns and tracks one deck. On success records the pid and the
/// spawn instant (crash-loop detection, review F1). `None` means the
/// binary is missing or the OS refused the spawn (no pid recorded).
fn spawn_one(def: &VirtualDeckDefinition, st: &mut SupervisorState) -> Option<u32> {
    let exe = find_virtual_deck_binary()?;
    write_definition_config(def)?;
    let data = data_dir();
    let mut cmd = virtual_deck_command(&exe, &def.id, &data);
    match cmd.spawn() {
        Ok(child) => {
            let pid = child.id();
            eprintln!("[virtual-deck] spawned {} (pid {pid})", def.id);
            st.running.insert(def.id.clone(), pid);
            st.last_spawn_at.insert(def.id.clone(), Instant::now());
            Some(pid)
        }
        Err(e) => {
            eprintln!("[virtual-deck] spawn failed for {}: {e}", def.id);
            None
        }
    }
}

/// One reconciliation pass against the daemon's definitions. Called
/// from the launcher background loop (best-effort: any failure keeps
/// the current processes untouched).
pub fn poll_from_daemon() {
    let Some(defs) = fetch_definitions() else {
        return;
    };
    let now = Instant::now();
    let mut st = lock_state();
    st.definitions = defs.clone();
    let wanted: Vec<&str> = defs.iter().map(|d| d.id.as_str()).collect();

    for def in &defs {
        // A changed definition retries from a clean counter (F1 reset).
        let sig = definition_signature(def);
        let sig_changed = st
            .def_signatures
            .get(&def.id)
            .map(|s| s != &sig)
            .unwrap_or(false);
        if sig_changed {
            reset_failures(&mut st, &def.id);
        }
        st.def_signatures.insert(def.id.clone(), sig);

        let tracked_pid = st.running.get(&def.id).copied();
        let mut running = alive_pid(&st, &def.id);
        if let Some(pid) = running {
            st.running.insert(def.id.clone(), pid);
            // Adopted process (previous session / legacy): start its
            // survival clock now so a quick death still counts once.
            st.last_spawn_at.entry(def.id.clone()).or_insert(now);
        }

        // Crash-loop detection (F1): tracked pid died on its own
        // shortly after spawn -> count it and back off. Intentional
        // stops remove the tracked entry first, so they never count.
        if tracked_pid.is_some() && running.is_none() {
            if let Some(spawned) = st.last_spawn_at.get(&def.id).copied() {
                let elapsed_ms = spawned.elapsed().as_millis() as u64;
                let failures = {
                    let f = st.failures.entry(def.id.clone()).or_insert(0);
                    *f += 1;
                    *f
                };
                if let Some(wait) = next_retry_backoff(failures, elapsed_ms) {
                    let until = Instant::now() + wait;
                    st.next_retry_at.insert(def.id.clone(), until);
                    eprintln!(
                        "[virtual-deck] {} died {} ms after spawn (crash {failures}); respawn backed off {} ms",
                        def.id,
                        elapsed_ms,
                        wait.as_millis()
                    );
                }
            }
            st.running.remove(&def.id);
        }

        // Survival >30s clears the counter (F1 reset).
        if running.is_some() {
            if let Some(spawned) = st.last_spawn_at.get(&def.id).copied() {
                if survived_reset_due(spawned.elapsed().as_millis() as u64) {
                    reset_failures(&mut st, &def.id);
                }
            }
        }

        // Reset position (F6): clear saved bounds and restart a live
        // process so the window re-clamps to the default corner. An
        // intentional restart: never counted as a crash.
        let reset_new = should_reset_position(
            def.reset_requested_at.as_deref(),
            st.served_resets.get(&def.id).map(|s| s.as_str()),
        );
        if reset_new {
            clear_bounds_in_config(&def.id);
            if let Some(at) = &def.reset_requested_at {
                st.served_resets.insert(def.id.clone(), at.clone());
            }
            if let Some(pid) = running.take() {
                eprintln!("[virtual-deck] restarting {} for position reset (pid {pid})", def.id);
                stop_pid(pid);
                wait_pid_dead(pid);
                st.running.remove(&def.id);
            }
            reset_failures(&mut st, &def.id);
        }

        let test_new = def
            .test_requested_at
            .as_ref()
            .map(|at| st.served_tests.get(&def.id).map(|s| s != at).unwrap_or(true))
            .unwrap_or(false);
        // Item 245: adopt the daemon-reported visibility first, so a
        // window closed via its in-window Close button (which PUTs
        // windowShown=false before quitting) is not respawned here.
        apply_window_shown(&mut st.manual_show, def);
        let manual = st.manual_show.contains(&def.id);
        let want = desired_running(def, manual, test_new);
        let backoff_blocked = !retry_due(now, st.next_retry_at.get(&def.id).copied());

        if want && running.is_none() && !backoff_blocked {
            match spawn_one(def, &mut st) {
                Some(_) => {
                    // Test spawn persists like a manual Show (see
                    // note_test_spawn_consumed): served + manual_show.
                    note_test_spawn_consumed(&mut st, def, test_new);
                }
                None => {
                    // Missing/unspawnable binary (F7): the test request
                    // is NOT consumed, so a later Probar with the binary
                    // installed still fires. The log is deduped to once
                    // per 60s window per deck instead of every poll.
                    let due = st
                        .missing_log_at
                        .get(&def.id)
                        .map(|t| t.elapsed() > Duration::from_secs(60))
                        .unwrap_or(true);
                    if due {
                        eprintln!(
                            "[virtual-deck] {}: binary not found next to the launcher; not spawned",
                            def.id
                        );
                        st.missing_log_at.insert(def.id.clone(), Instant::now());
                    }
                }
            }
        } else if want && test_new && running.is_some() {
            // Already running: the daemon flashed it live at request time.
            if let Some(at) = &def.test_requested_at {
                st.served_tests.insert(def.id.clone(), at.clone());
            }
        } else if !want {
            if !def.enabled {
                st.manual_show.remove(&def.id);
            }
            if let Some(pid) = running {
                eprintln!("[virtual-deck] stopping {} (pid {pid})", def.id);
                stop_pid(pid);
                st.running.remove(&def.id);
            }
        }
        // want && blocked: keep the test request pending (not served)
        // and retry after the backoff window.
    }

    // Deleted definitions (F5b): reap from the in-memory map AND from
    // the pidfiles actually on disk (a previous launcher session may
    // have died before the deletion poll ever ran).
    let disk = scan_pidfile_dirs();
    let mut orphan_ids: Vec<String> = st
        .running
        .keys()
        .filter(|id| !wanted.contains(&id.as_str()))
        .cloned()
        .collect();
    for id in orphan_disk_ids(
        &disk.iter().map(|(id, _)| id.clone()).collect::<Vec<_>>(),
        &wanted,
    ) {
        if !orphan_ids.contains(&id) {
            orphan_ids.push(id);
        }
    }
    for id in orphan_ids {
        let disk_pid = disk.iter().find(|(d, _)| *d == id).map(|(_, p)| *p);
        if let Some(pid) = st.running.remove(&id).or(disk_pid) {
            if process_alive(pid) {
                eprintln!("[virtual-deck] stopping deleted {} (pid {pid})", id);
                stop_pid(pid);
            }
        }
        forget_deck(&mut st, &id);
    }
}

/// Tray snapshot: last polled definitions + live running flags.
pub fn tray_snapshot() -> Vec<(VirtualDeckDefinition, bool)> {
    let st = lock_state();
    st.definitions
        .iter()
        .map(|d| {
            let running = st
                .running
                .get(&d.id)
                .copied()
                .filter(|pid| process_alive(*pid))
                .or_else(|| pidfile_pid(&d.id))
                .is_some();
            (d.clone(), running)
        })
        .collect()
}

/// "Mostrar" (spawn now, keep shown across polls) / "Ocultar" (stop).
/// Hide == stop by design (see module docs): no hidden process.
pub fn set_shown(device_id: &str, show: bool) {
    // Persist the same latch the in-window Close button reports
    // (item 245), so tray Show/Hide and a resumed binary agree.
    if !patch_definition(device_id, serde_json::json!({ "windowShown": show })) {
        eprintln!("[virtual-deck] could not persist windowShown={show} for {device_id}");
    }
    let mut st = lock_state();
    if show {
        st.manual_show.insert(device_id.to_string());
    } else {
        st.manual_show.remove(device_id);
    }
    let def = st
        .definitions
        .iter()
        .find(|d| d.id == device_id)
        .cloned();
    drop(st);

    if show {
        // Refresh from the daemon first so a stale cache never spawns
        // with outdated settings (best-effort: cache is the fallback).
        let fresh = fetch_definitions();
        let target = fresh
            .as_ref()
            .and_then(|defs| defs.iter().find(|d| d.id == device_id).cloned())
            .or(def);
        let Some(def) = target else { return };
        if let Some(defs) = fresh {
            lock_state().definitions = defs;
        }
        if !def.enabled {
            eprintln!("[virtual-deck] {} is paused; not shown", device_id);
            lock_state().manual_show.remove(device_id);
            return;
        }
        // Manual Show is an explicit user retry: clear the crash
        // backoff (F1 reset) before attempting the spawn.
        reset_failures(&mut lock_state(), device_id);
        let mut st = lock_state();
        if alive_pid(&st, device_id).is_none() {
            if spawn_one(&def, &mut st).is_none() {
                // No binary: do not keep the manual-show flag set, or
                // every poll would retry (and log) forever (F1).
                st.manual_show.remove(device_id);
                eprintln!("[virtual-deck] {}: binary not found; not shown", device_id);
            }
        }
    } else if let Some(pid) = {
        let st = lock_state();
        alive_pid(&st, device_id)
    } {
        stop_pid(pid);
        lock_state().running.remove(device_id);
    }
}

/// Stops one deck's process (tray "Salir…"): same effect as Hide in
/// this phase (the binary has no hidden mode), kept as its own action.
pub fn stop_one(device_id: &str) {
    set_shown(device_id, false);
}

/// Tray "Siempre al frente" toggle: persists to the daemon and, when
/// the deck is running, restarts its process so the new window kind
/// applies immediately (GPUI sets the kind at window creation).
pub fn toggle_always_on_top(device_id: &str) {
    let fresh = fetch_definitions();
    let current = fresh
        .as_ref()
        .and_then(|defs| defs.iter().find(|d| d.id == device_id).cloned())
        .or_else(|| {
            lock_state()
                .definitions
                .iter()
                .find(|d| d.id == device_id)
                .cloned()
        });
    let Some(def) = current else { return };
    let next = !def.always_on_top;
    if !patch_definition(device_id, serde_json::json!({ "alwaysOnTop": next })) {
        eprintln!("[virtual-deck] could not persist always-on-top for {device_id}");
        return;
    }
    let was_running = {
        let st = lock_state();
        alive_pid(&st, device_id).is_some()
    };
    if was_running {
        // Restart under manual-show so the poll keeps it up afterwards.
        // This is an intentional restart, not a crash: clear the
        // backoff counter first (F1) and wait for the old pid to die
        // so the new instance does not race its pidfile (exit 2).
        {
            let mut st = lock_state();
            st.manual_show.insert(device_id.to_string());
            reset_failures(&mut st, device_id);
        }
        if let Some(pid) = {
            let st = lock_state();
            alive_pid(&st, device_id)
        } {
            stop_pid(pid);
            wait_pid_dead(pid);
            lock_state().running.remove(device_id);
        }
        let mut updated = def.clone();
        updated.always_on_top = next;
        let mut st = lock_state();
        let _ = spawn_one(&updated, &mut st);
    }
    if let Some(mut defs) = fresh {
        for d in defs.iter_mut().filter(|d| d.id == device_id) {
            d.always_on_top = next;
        }
        lock_state().definitions = defs;
    }
}

/// Launcher quit: stop every supervised deck (no orphans). Tracked
/// pids first, then every pidfile found on disk (F5b: decks adopted
/// by a previous session, or spawned before a restart, are stopped
/// too), so no virtual window outlives the launcher.
pub fn stop_all() {
    let mut st = lock_state();
    let ids: Vec<String> = st.running.keys().cloned().collect();
    for id in ids {
        if let Some(pid) = st.running.remove(&id).or_else(|| pidfile_pid(&id)) {
            stop_pid(pid);
        }
    }
    st.manual_show.clear();
    for (id, pid) in scan_pidfile_dirs() {
        if process_alive(pid) {
            eprintln!("[virtual-deck] quit: stopping {} from pidfile scan (pid {pid})", id);
            stop_pid(pid);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn def(over: &[(&str, serde_json::Value)]) -> serde_json::Value {
        let mut m = serde_json::json!({
            "id": "virtual-deck-test241",
            "name": "Virtual Deck 1",
            "model": "mk2",
            "virtualModel": "keys",
            "cols": 5, "rows": 3,
            "enabled": true, "autostart": false,
            "opacityRest": 40, "alwaysOnTop": true, "scale": "M",
        });
        for (k, v) in over {
            m.as_object_mut().unwrap().insert(k.to_string(), v.clone());
        }
        m
    }

    #[test]
    fn parse_definitions_array_and_wrapped() {
        let arr = parse_definitions(&format!("[{}]", def(&[])));
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0].id, "virtual-deck-test241");
        assert_eq!(arr[0].virtual_model, "keys");
        assert!(!arr[0].autostart);
        let wrapped = parse_definitions(&format!("{{\"devices\":[{}]}}", def(&[])));
        assert_eq!(wrapped.len(), 1);
    }

    #[test]
    fn parse_definitions_plus_clamps_and_defaults() {
        let parsed = parse_definitions(&format!(
            "[{}]",
            def(&[
                ("virtualModel", serde_json::json!("plus")),
                ("opacityRest", serde_json::json!(500)),
                ("scale", serde_json::json!("l")),
            ])
        ));
        assert_eq!(parsed[0].virtual_model, "plus");
        assert!(parsed[0].is_plus());
        assert_eq!(parsed[0].effective_cols_rows(), (4, 2));
        assert_eq!(parsed[0].opacity_rest, 90);
        assert_eq!(parsed[0].scale, "L");
        assert_eq!(parsed[0].scale_factor, 1.25);
    }

    #[test]
    fn parse_definitions_skips_physical_and_simulator_and_garbage() {
        let text = format!(
            "[{},{},{}]",
            def(&[("id", serde_json::json!("streamdeck-local"))]),
            def(&[("id", serde_json::json!("virtual-plus-1"))]),
            def(&[]),
        );
        let parsed = parse_definitions(&text);
        assert_eq!(parsed.len(), 1);
        assert!(parse_definitions("not json").is_empty());
        assert!(parse_definitions("{}").is_empty());
    }

    #[test]
    fn parse_definitions_paused_inverse_when_enabled_absent() {
        let mut v = def(&[("paused", serde_json::json!(true))]);
        v.as_object_mut().unwrap().remove("enabled");
        let parsed = parse_definitions(&format!("[{v}]"));
        assert_eq!(parsed.len(), 1);
        assert!(!parsed[0].enabled, "paused=true alone reads as disabled");
        let arr = parse_definitions(&format!(
            "[{}]",
            def(&[("enabled", serde_json::json!(false)), ("paused", serde_json::json!(true))])
        ));
        assert!(!arr[0].enabled);
    }

    #[test]
    fn test_spawn_persists_like_manual_show_until_hide_or_pause() {
        // Iteration 2 regression: a deck opened by web Probar (autostart
        // off) must stay desired after the test request is consumed.
        let mut def = parse_definitions(&format!(
            "[{}]",
            def(&[("testRequestedAt", serde_json::json!("2026-01-01T00:00:00Z"))])
        ))
        .remove(0);
        assert!(!def.autostart);
        let mut st = SupervisorState {
            running: HashMap::new(),
            manual_show: HashSet::new(),
            served_tests: HashMap::new(),
            definitions: Vec::new(),
            failures: HashMap::new(),
            next_retry_at: HashMap::new(),
            last_spawn_at: HashMap::new(),
            def_signatures: HashMap::new(),
            served_resets: HashMap::new(),
            missing_log_at: HashMap::new(),
        };
        // The poll spawns because of the new test request...
        assert!(desired_running(&def, st.manual_show.contains(&def.id), true));
        note_test_spawn_consumed(&mut st, &def, true);
        assert_eq!(
            st.served_tests.get(&def.id).map(|s| s.as_str()),
            Some("2026-01-01T00:00:00Z"),
            "test request consumed exactly once"
        );
        // ...and the NEXT poll (test already served and acked away by
        // the daemon, so test_new=false) must still desire the deck:
        // this assertion is the regression the fix addresses.
        assert!(st.manual_show.contains(&def.id), "test spawn persists as manual show");
        assert!(desired_running(&def, st.manual_show.contains(&def.id), false));
        // Tray Hide removes the persistence -> no longer desired.
        st.manual_show.remove(&def.id);
        assert!(!desired_running(&def, st.manual_show.contains(&def.id), false));
        // Pausing wins even over a manual show.
        st.manual_show.insert(def.id.clone());
        def.enabled = false;
        assert!(!desired_running(&def, st.manual_show.contains(&def.id), false));
        // A non-test spawn does not invent persistence.
        let mut st2 = SupervisorState {
            running: HashMap::new(),
            manual_show: HashSet::new(),
            served_tests: HashMap::new(),
            definitions: Vec::new(),
            failures: HashMap::new(),
            next_retry_at: HashMap::new(),
            last_spawn_at: HashMap::new(),
            def_signatures: HashMap::new(),
            served_resets: HashMap::new(),
            missing_log_at: HashMap::new(),
        };
        note_test_spawn_consumed(&mut st2, &def, false);
        assert!(!st2.manual_show.contains(&def.id));
        assert!(st2.served_tests.is_empty());
    }

    #[test]
    fn desired_running_matrix() {
        let mut d = parse_definitions(&format!("[{}]", def(&[]))).remove(0);
        assert!(!desired_running(&d, false, false), "autostart OFF default: stays off");
        assert!(desired_running(&d, true, false), "tray show spawns");
        assert!(desired_running(&d, false, true), "web test request spawns");
        d.autostart = true;
        assert!(desired_running(&d, false, false));
        d.enabled = false;
        assert!(!desired_running(&d, true, true), "paused never runs");
    }

    #[test]
    fn window_shown_latch_parses_and_gates_autostart() {
        // Tri-state parse: absent -> None, explicit false/true kept.
        let base = parse_definitions(&format!("[{}]", def(&[]))).remove(0);
        assert_eq!(base.window_shown, None);
        let closed = parse_definitions(&format!(
            "[{}]",
            def(&[("windowShown", serde_json::json!(false)), ("autostart", serde_json::json!(true))])
        ))
        .remove(0);
        assert_eq!(closed.window_shown, Some(false));
        let shown = parse_definitions(&format!(
            "[{}]",
            def(&[("windowShown", serde_json::json!(true))])
        ))
        .remove(0);
        assert_eq!(shown.window_shown, Some(true));

        // Explicit close sticks: autostart does NOT respawn (item 245).
        assert!(!desired_running(&closed, false, false), "closed autostart deck stays closed");
        assert!(desired_running(&closed, false, true), "a fresh web test still spawns it");
        assert!(!desired_running(&shown, false, false), "shown alone does not spawn until the poll syncs it into manual_show");

        // Poll sync: Some(true) inserts, Some(false) removes, None keeps.
        let mut manual: HashSet<String> = HashSet::new();
        apply_window_shown(&mut manual, &shown);
        assert!(manual.contains(&shown.id));
        apply_window_shown(&mut manual, &base);
        assert!(manual.contains(&shown.id), "never-reported leaves the set untouched");
        apply_window_shown(&mut manual, &closed);
        // closed has a different id: insert it shown first, then close.
        let mut closed_shown = closed.clone();
        closed_shown.window_shown = Some(true);
        apply_window_shown(&mut manual, &closed_shown);
        assert!(manual.contains(&closed.id));
        apply_window_shown(&mut manual, &closed);
        assert!(!manual.contains(&closed.id), "explicit close forgets the manual show: poll will not respawn");
        assert!(!desired_running(&closed, manual.contains(&closed.id), false));
    }

    #[test]
    fn config_json_preserves_bounds_and_sets_definition() {
        let d = parse_definitions(&format!(
            "[{}]",
            def(&[
                ("virtualModel", serde_json::json!("plus")),
                ("opacityRest", serde_json::json!(55)),
                ("scale", serde_json::json!("S")),
            ])
        ))
        .remove(0);
        let existing = serde_json::json!({
            "bounds": {"x": 10.0, "y": 20.0, "w": 520.0, "h": 380.0},
            "clickthroughEscape": false,
        });
        let v = build_config_json(Some(&existing), &d);
        assert_eq!(v["deviceId"], "virtual-deck-test241");
        assert_eq!(v["model"], "plus");
        assert_eq!(v["cols"], 4);
        assert_eq!(v["opacityRest"], 55);
        assert_eq!(v["scale"], "S");
        assert_eq!(v["bounds"]["x"], 10.0, "bounds preserved");
        assert_eq!(v["clickthroughEscape"], false, "escape preference preserved");
        let fresh = build_config_json(None, &d);
        assert_eq!(fresh["alwaysOnTop"], true);
    }

    #[test]
    fn spawn_command_carries_device_and_data_dir() {
        let cmd = virtual_deck_command(
            Path::new("/fake/bundeck-virtual-deck"),
            "virtual-deck-abc",
            Path::new("/fake/data"),
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert_eq!(args, vec!["--device-id", "virtual-deck-abc", "--data-dir", "/fake/data"]);
        assert_eq!(cmd.get_program(), "/fake/bundeck-virtual-deck");
    }

    #[test]
    fn next_retry_backoff_first_crash_cap_and_survival() {
        let t0 = Instant::now();
        // First crash 3s after spawn: no retry before the 5s backoff...
        let wait = next_retry_backoff(1, 3_000).expect("quick death counts as a crash");
        assert_eq!(wait, Duration::from_secs(5));
        let retry_at = t0 + wait;
        assert!(!retry_due(t0, Some(retry_at)), "must not retry inside the window");
        assert!(!retry_due(retry_at - Duration::from_millis(1), Some(retry_at)));
        // ...and retry is due once the window has elapsed.
        assert!(retry_due(retry_at, Some(retry_at)));
        assert!(retry_due(t0 + Duration::from_secs(6), Some(retry_at)));
        assert!(retry_due(t0, None), "no backoff pending means due");
        // Exponential growth and the 300s cap.
        assert_eq!(next_retry_backoff(2, 0), Some(Duration::from_secs(10)));
        assert_eq!(next_retry_backoff(3, 9_999), Some(Duration::from_secs(20)));
        assert_eq!(next_retry_backoff(99, 0), Some(Duration::from_secs(300)));
        assert_eq!(backoff_for(1), Duration::from_secs(5));
        assert_eq!(backoff_for(1000), Duration::from_secs(300));
        // A death after the crash window is not a crash (survival reset
        // is the complementary pure decision: >30s alive resets).
        assert_eq!(next_retry_backoff(1, CRASH_WINDOW_MS), None);
        assert_eq!(next_retry_backoff(1, 31_000), None);
        assert!(!survived_reset_due(SURVIVAL_RESET_MS));
        assert!(survived_reset_due(SURVIVAL_RESET_MS + 1));
    }

    #[test]
    fn legacy_adoption_decision() {
        assert_eq!(
            legacy_adoption_pid(Some(42), true, Some("virtual-deck-a"), "virtual-deck-a"),
            Some(42),
            "live legacy process serving this id is adopted"
        );
        assert_eq!(legacy_adoption_pid(Some(42), false, Some("virtual-deck-a"), "virtual-deck-a"), None, "dead pid never adopted");
        assert_eq!(legacy_adoption_pid(Some(42), true, Some("virtual-deck-b"), "virtual-deck-a"), None, "different deck");
        assert_eq!(legacy_adoption_pid(None, true, Some("virtual-deck-a"), "virtual-deck-a"), None);
        assert_eq!(legacy_adoption_pid(Some(0), true, Some("virtual-deck-a"), "virtual-deck-a"), None);
        assert_eq!(legacy_adoption_pid(Some(42), true, None, "virtual-deck-a"), None);
    }

    #[test]
    fn orphan_disk_ids_only_unknown_decks() {
        let disk = vec!["virtual-deck-a".to_string(), "virtual-deck-b".to_string()];
        assert_eq!(orphan_disk_ids(&disk, &["virtual-deck-a"]), vec!["virtual-deck-b"]);
        assert!(orphan_disk_ids(&disk, &["virtual-deck-a", "virtual-deck-b"]).is_empty());
        assert_eq!(orphan_disk_ids(&disk, &[]), disk);
    }

    #[test]
    fn reset_position_decision_and_bounds_strip() {
        assert!(should_reset_position(Some("2026-01-01T00:00:00Z"), None));
        assert!(should_reset_position(Some("2026-01-01T00:00:00Z"), Some("2025-01-01T00:00:00Z")));
        assert!(!should_reset_position(Some("2026-01-01T00:00:00Z"), Some("2026-01-01T00:00:00Z")), "consumed once");
        assert!(!should_reset_position(None, None));
        let v = serde_json::json!({
            "deviceId": "virtual-deck-a",
            "bounds": {"x": 1.0, "y": 2.0, "w": 3.0, "h": 4.0},
            "displayUuid": "disp-1",
            "clickthroughEscape": false,
        });
        let stripped = strip_bounds(&v);
        assert!(stripped.get("bounds").is_none());
        assert!(stripped.get("displayUuid").is_none());
        assert_eq!(stripped["deviceId"], "virtual-deck-a", "other fields preserved");
        assert_eq!(stripped["clickthroughEscape"], false);
    }

    #[test]
    fn parse_definitions_reset_requested_at() {
        let parsed = parse_definitions(&format!(
            "[{}]",
            def(&[("resetRequestedAt", serde_json::json!("2026-01-01T00:00:00Z"))])
        ));
        assert_eq!(parsed[0].reset_requested_at.as_deref(), Some("2026-01-01T00:00:00Z"));
    }

    #[test]
    fn scale_factors_match_the_daemon_table() {
        assert_eq!(scale_factor_for("S"), 0.75);
        assert_eq!(scale_factor_for("M"), 1.0);
        assert_eq!(scale_factor_for("L"), 1.25);
        assert_eq!(scale_factor_for("bogus"), 1.0);
    }
}
