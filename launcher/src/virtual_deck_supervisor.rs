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
//!   disappear from the list, so their processes are reaped here)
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
use std::time::Duration;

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
        });
    }
    out
}

/// Should this deck be running right now? (pure decision)
pub fn desired_running(
    def: &VirtualDeckDefinition,
    manually_shown: bool,
    test_request_new: bool,
) -> bool {
    def.enabled && (def.autostart || manually_shown || test_request_new)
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
}

fn state() -> &'static Mutex<SupervisorState> {
    static STATE: OnceLock<Mutex<SupervisorState>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(SupervisorState {
            running: HashMap::new(),
            manual_show: HashSet::new(),
            served_tests: HashMap::new(),
            definitions: Vec::new(),
        })
    })
}

fn lock_state() -> std::sync::MutexGuard<'static, SupervisorState> {
    state().lock().unwrap_or_else(|p| p.into_inner())
}

/// Is a deck's process live right now? (tracked pid or its pidfile)
pub fn is_running(device_id: &str) -> bool {
    let st = lock_state();
    alive_pid(&st, device_id).is_some()
}

/// Tracked-or-pidfile pid for a deck (adopts processes from a previous
/// launcher session so a restart never double-spawns a deviceId).
fn alive_pid(st: &SupervisorState, device_id: &str) -> Option<u32> {
    if let Some(pid) = st.running.get(device_id).copied() {
        if process_alive(pid) {
            return Some(pid);
        }
    }
    pidfile_pid(device_id)
}

fn spawn_one(def: &VirtualDeckDefinition) -> Option<u32> {
    let exe = find_virtual_deck_binary()?;
    write_definition_config(def)?;
    let data = data_dir();
    let mut cmd = virtual_deck_command(&exe, &def.id, &data);
    match cmd.spawn() {
        Ok(child) => {
            let pid = child.id();
            eprintln!("[virtual-deck] spawned {} (pid {pid})", def.id);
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
    let mut st = lock_state();
    st.definitions = defs.clone();
    let wanted: HashSet<&str> = defs.iter().map(|d| d.id.as_str()).collect();

    for def in &defs {
        let running = alive_pid(&st, &def.id);
        if let Some(pid) = running {
            st.running.insert(def.id.clone(), pid);
        }
        let test_new = def
            .test_requested_at
            .as_ref()
            .map(|at| st.served_tests.get(&def.id).map(|s| s != at).unwrap_or(true))
            .unwrap_or(false);
        let manual = st.manual_show.contains(&def.id);
        let want = desired_running(def, manual, test_new);

        if want && running.is_none() {
            match spawn_one(def) {
                Some(pid) => {
                    st.running.insert(def.id.clone(), pid);
                    if test_new {
                        if let Some(at) = &def.test_requested_at {
                            st.served_tests.insert(def.id.clone(), at.clone());
                        }
                    }
                }
                None => {
                    eprintln!(
                        "[virtual-deck] {}: binary not found next to the launcher; not spawned",
                        def.id
                    );
                    if test_new {
                        // Don't retry-spam every poll for a missing binary.
                        if let Some(at) = &def.test_requested_at {
                            st.served_tests.insert(def.id.clone(), at.clone());
                        }
                    }
                }
            }
        } else if want && test_new {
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
    }

    // Deleted definitions: reap their processes and forget the state.
    let orphans: Vec<String> = st
        .running
        .keys()
        .filter(|id| !wanted.contains(id.as_str()))
        .cloned()
        .collect();
    for id in orphans {
        if let Some(pid) = st.running.remove(&id).or_else(|| pidfile_pid(&id)) {
            eprintln!("[virtual-deck] stopping deleted {} (pid {pid})", id);
            stop_pid(pid);
        }
        st.manual_show.remove(&id);
        st.served_tests.remove(&id);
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
        let mut st = lock_state();
        if alive_pid(&st, device_id).is_none() {
            match spawn_one(&def) {
                Some(pid) => {
                    st.running.insert(device_id.to_string(), pid);
                }
                None => eprintln!("[virtual-deck] {}: binary not found; not shown", device_id),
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
        lock_state().manual_show.insert(device_id.to_string());
        if let Some(pid) = {
            let st = lock_state();
            alive_pid(&st, device_id)
        } {
            stop_pid(pid);
            lock_state().running.remove(device_id);
        }
        let mut updated = def.clone();
        updated.always_on_top = next;
        let mut st = lock_state();
        if let Some(pid) = spawn_one(&updated) {
            st.running.insert(device_id.to_string(), pid);
        }
    }
    if let Some(mut defs) = fresh {
        for d in defs.iter_mut().filter(|d| d.id == device_id) {
            d.always_on_top = next;
        }
        lock_state().definitions = defs;
    }
}

/// Launcher quit: stop every supervised deck (no orphans).
pub fn stop_all() {
    let mut st = lock_state();
    let ids: Vec<String> = st.running.keys().cloned().collect();
    for id in ids {
        if let Some(pid) = st.running.remove(&id).or_else(|| pidfile_pid(&id)) {
            stop_pid(pid);
        }
    }
    st.manual_show.clear();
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
    fn scale_factors_match_the_daemon_table() {
        assert_eq!(scale_factor_for("S"), 0.75);
        assert_eq!(scale_factor_for("M"), 1.0);
        assert_eq!(scale_factor_for("L"), 1.25);
        assert_eq!(scale_factor_for("bogus"), 1.0);
    }
}
