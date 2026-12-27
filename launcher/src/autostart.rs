//! Real system autostart, driven by the daemon's settings.
//!
//! FLOW (see `daemon/src/system-autostart.ts`):
//! the web app stores `system.autostart` ('true'/'false') and
//! `system.start_minimized` ('true'/'false', default ON) via POST
//! `/api/v1/settings`; this launcher reads them on each poll (every 2s, same
//! cadence as `snapshot()`) and applies the OS mechanism:
//! - Windows: `BunDeck` value under `HKCU\...\Run` (the tray belongs to this
//!   launcher — `tray.rs` — and is always on, with no toggle).
//! - Linux: `~/.config/autostart/bundeck.desktop`.
//! - macOS: `~/Library/LaunchAgents/com.bundeck.launcher.plist`.
//!
//! When `start_minimized` is true, the executable registers with the
//! `--minimized` flag: autostart does not steal the window (anchor + tray
//! only). Run is kept (and NOT Task Scheduler): Run honours the flag and
//! needs no elevation; the Scheduler would require a logon task + UAC caveats.
//!
//! In dev (`DEV_MODE=true`) the system is NOT touched: it only logs what
//! would be done. Works the same in dev and installed because the target is
//! the executable itself (`std::env::current_exe()`).

use std::time::Duration;

/// Canonical key in the daemon's `settings` table.
pub const AUTOSTART_KEY: &str = "system.autostart";
/// Start minimized (tray only) when autostarting.
pub const START_MINIMIZED_KEY: &str = "system.start_minimized";
/// Name of the OS value/file.
pub const APP_NAME: &str = "BunDeck";
/// Flag the launcher understands at startup (see `main.rs`).
pub const MINIMIZED_FLAG: &str = "--minimized";
/// Local cache of the preferences (fallback when the API does not answer).
pub const STARTUP_CACHE_FILE: &str = "launcher-startup.json";

/// Startup preferences read from the daemon (or from the local cache).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartupPrefs {
    pub autostart: bool,
    pub start_minimized: bool,
}

impl StartupPrefs {
    pub fn new(autostart: bool, start_minimized: bool) -> Self {
        Self {
            autostart,
            start_minimized,
        }
    }
}

/// Last value applied this session: avoids rewriting the registry /
/// files on every poll (the poll runs every 2s).
static LAST_APPLIED: std::sync::Mutex<Option<StartupPrefs>> = std::sync::Mutex::new(None);

/// In dev the system autostart is not touched (log only).
pub fn dev_mode() -> bool {
    std::env::var("DEV_MODE").as_deref() == Ok("true")
}

/// Tolerant parsing: the web app stores `JSON.stringify(bool)` ("true"/"false");
/// old seeds or hand edits may use "1"/"0".
pub fn parse_setting(raw: &str) -> bool {
    let v = raw.trim().to_lowercase();
    // Accept JSON first ("true", "1", "false", "0").
    if let Ok(b) = v.parse::<bool>() {
        return b;
    }
    if let Ok(n) = v.parse::<i64>() {
        return n != 0;
    }
    matches!(v.as_str(), "1" | "on" | "yes" | "enabled")
}

/// Fail-open parsing for `system.start_minimized`: absent or unreadable →
/// true (autostart must not steal the window). Only explicit
/// off forms yield false.
pub fn parse_start_minimized(raw: &str) -> bool {
    let v = raw.trim().to_lowercase();
    if v.is_empty() {
        return true;
    }
    if let Ok(b) = v.parse::<bool>() {
        return b;
    }
    if let Ok(n) = v.parse::<i64>() {
        return n != 0;
    }
    !matches!(v.as_str(), "false" | "0" | "no" | "off" | "disabled")
}

fn read_raw_setting(key: &str) -> Option<String> {
    let url = format!(
        "http://127.0.0.1:{}/api/v1/settings?key={key}",
        super::monitor::api_port()
    );
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1200)))
            .timeout_per_read(Some(Duration::from_millis(1200)))
            .timeout_per_write(Some(Duration::from_millis(1200)))
            .build(),
    );
    let mut body = agent.get(&url).call().ok()?;
    let v: serde_json::Value = body.body_mut().read_json().ok()?;
    let raw = v.get("value")?.as_str()?;
    Some(raw.to_string())
}

/// Reads `system.autostart` from the daemon. `None` = daemon down or no setting
/// (in that case the OS is left untouched).
pub fn read_setting() -> Option<bool> {
    read_raw_setting(AUTOSTART_KEY).map(|raw| parse_setting(&raw))
}

/// Reads `system.start_minimized` from the daemon (`None` if it does not answer).
/// Fail-open: absent or unreadable in the daemon → true.
pub fn read_start_minimized() -> Option<bool> {
    read_raw_setting(START_MINIMIZED_KEY).map(|raw| parse_start_minimized(&raw))
}

/// Path of the local preferences cache (next to `launcher-update.log`).
pub fn startup_cache_path() -> std::path::PathBuf {
    super::updater::user_data_dir().join(STARTUP_CACHE_FILE)
}

/// Reads the local cache (`None` if missing or unreadable).
pub fn load_cached_startup() -> Option<StartupPrefs> {
    load_cached_startup_at(&startup_cache_path())
}

fn load_cached_startup_at(path: &std::path::Path) -> Option<StartupPrefs> {
    let raw = std::fs::read_to_string(path).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let autostart = match v.get("autostart") {
        Some(serde_json::Value::Bool(b)) => *b,
        Some(serde_json::Value::String(s)) => parse_setting(s),
        Some(serde_json::Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        _ => return None,
    };
    // `start_minimized` absent in old caches → default ON.
    let start_minimized = match v.get("start_minimized") {
        None => true,
        Some(serde_json::Value::Bool(b)) => *b,
        Some(serde_json::Value::String(s)) => parse_start_minimized(s),
        Some(serde_json::Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        _ => true,
    };
    Some(StartupPrefs::new(autostart, start_minimized))
}

/// Persists the preferences in the local cache (best-effort).
pub fn save_cached_startup(prefs: StartupPrefs) {
    save_cached_startup_at(&startup_cache_path(), prefs);
}

fn save_cached_startup_at(path: &std::path::Path, prefs: StartupPrefs) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let body = serde_json::json!({
        "autostart": prefs.autostart,
        "start_minimized": prefs.start_minimized,
    });
    let _ = std::fs::write(path, body.to_string());
}

/// Reads the preferences: daemon API and, if it does not answer, the local cache.
/// When the API answers, the cache is refreshed. `None` = neither API nor cache.
pub fn read_startup() -> Option<StartupPrefs> {
    match (read_setting(), read_start_minimized()) {
        (Some(autostart), Some(start_minimized)) => {
            let prefs = StartupPrefs::new(autostart, start_minimized);
            save_cached_startup(prefs);
            Some(prefs)
        }
        (Some(autostart), None) => {
            // `start_minimized` absent in the daemon (DB predating the
            // seed): default ON without overwriting anything.
            let cached_minimized = load_cached_startup().map(|p| p.start_minimized).unwrap_or(true);
            let prefs = StartupPrefs::new(autostart, cached_minimized);
            save_cached_startup(prefs);
            Some(prefs)
        }
        (None, _) => load_cached_startup(),
    }
}

/// Is autostart registered in the OS? (real read, no side effects).
pub fn is_enabled() -> bool {
    #[cfg(windows)]
    {
        is_enabled_windows()
    }
    #[cfg(target_os = "linux")]
    {
        linux_enabled_at(&default_linux_file())
    }
    #[cfg(target_os = "macos")]
    {
        macos_enabled_at(&default_macos_file())
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        false
    }
}

/// Poll entry point: reads the settings and, only if they changed since
/// the last application, applies them to the OS. Never panics.
pub fn sync_from_daemon() {
    let Some(prefs) = read_startup() else {
        return;
    };
    let changed = match LAST_APPLIED.lock() {
        Ok(mut last) => {
            if *last == Some(prefs) {
                return;
            }
            *last = Some(prefs);
            true
        }
        Err(_) => true,
    };
    if !changed {
        return;
    }
    if dev_mode() {
        eprintln!(
            "[autostart] DEV_MODE: no se toca el sistema (se aplicaría autostart={} start_minimized={})",
            prefs.autostart, prefs.start_minimized
        );
        return;
    }
    if let Err(e) = apply(prefs.autostart, prefs.start_minimized) {
        eprintln!(
            "[autostart] no se pudo aplicar autostart={} start_minimized={}: {e}",
            prefs.autostart, prefs.start_minimized
        );
        // Retry on the next poll.
        if let Ok(mut last) = LAST_APPLIED.lock() {
            *last = None;
        }
    }
}

/// Applies the OS autostart. The registered executable is this launcher
/// (which in turn spawns/manages the daemon); with `start_minimized` the
/// `--minimized` flag is added so startup does not steal the window.
pub fn apply(enabled: bool, start_minimized: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("current_exe: {e}"))?;
    #[cfg(windows)]
    {
        apply_windows(enabled, &exe, start_minimized)
    }
    #[cfg(target_os = "linux")]
    {
        apply_linux(enabled, &exe, start_minimized)
    }
    #[cfg(target_os = "macos")]
    {
        apply_macos(enabled, &exe, start_minimized)
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = (enabled, start_minimized, exe);
        Err("SO no soportado para autostart".to_string())
    }
}

// ---- Windows: HKCU\Software\Microsoft\Windows\CurrentVersion\Run ----
// (Per-user Run subkey: needs no admin. Run is kept over Task
// Scheduler: Run honours the `--minimized` flag and needs no logon task nor
// UAC caveats.)

/// Keep `reg` spawns invisible: the launcher is a GUI-subsystem process, so a
/// console child without CREATE_NO_WINDOW gets its own visible conhost window.
/// Output is piped, so hiding never loses diagnostics.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(windows)]
fn hide_console(cmd: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

/// Build a `reg` command with the console hidden (all reg spawns route here).
#[cfg(windows)]
fn hidden_reg_command(prog: String, args: Vec<String>) -> std::process::Command {
    let mut cmd = std::process::Command::new(prog);
    cmd.args(&args);
    hide_console(&mut cmd);
    cmd
}

/// `reg` command to apply autostart (pure: test-friendly).
#[cfg(windows)]
fn windows_reg_command(
    enabled: bool,
    exe: &std::path::Path,
    start_minimized: bool,
) -> (String, Vec<String>) {
    let mut value = format!("\"{}\"", exe.to_string_lossy());
    if enabled && start_minimized {
        value.push_str(&format!(" {MINIMIZED_FLAG}"));
    }
    if enabled {
        (
            "reg".to_string(),
            vec![
                "add".to_string(),
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run".to_string(),
                "/v".to_string(),
                APP_NAME.to_string(),
                "/t".to_string(),
                "REG_SZ".to_string(),
                "/d".to_string(),
                value,
                "/f".to_string(),
            ],
        )
    } else {
        (
            "reg".to_string(),
            vec![
                "delete".to_string(),
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run".to_string(),
                "/v".to_string(),
                APP_NAME.to_string(),
                "/f".to_string(),
            ],
        )
    }
}

#[cfg(windows)]
fn is_enabled_windows() -> bool {
    hidden_reg_command(
        "reg".to_string(),
        vec![
            "query".to_string(),
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run".to_string(),
            "/v".to_string(),
            APP_NAME.to_string(),
        ],
    )
    .output()
    .map(|o| o.status.success())
    .unwrap_or(false)
}

#[cfg(windows)]
fn apply_windows(
    enabled: bool,
    exe: &std::path::Path,
    start_minimized: bool,
) -> Result<(), String> {
    // `reg.exe` avoids a new dependency (winreg) for two operations.
    let (prog, args) = windows_reg_command(enabled, exe, start_minimized);
    let st = hidden_reg_command(prog, args)
        .output()
        .map_err(|e| format!("reg: {e}"))?;
    if enabled {
        if st.status.success() {
            Ok(())
        } else {
            Err(format!("reg add salió con {}", st.status))
        }
    } else if st.status.success() || st.status.code() == Some(1) {
        // Deleting a nonexistent value (code 1) also counts as "off".
        Ok(())
    } else {
        Err(format!("reg delete salió con {}", st.status))
    }
}

// ---- Linux: XDG autostart ----

/// XDG `.desktop` content that starts this launcher on login.
pub fn linux_desktop_contents(exe: &std::path::Path, start_minimized: bool) -> String {
    let exec = if start_minimized {
        format!("\"{}\" {MINIMIZED_FLAG}", exe.to_string_lossy())
    } else {
        format!("\"{}\"", exe.to_string_lossy())
    };
    format!(
        "[Desktop Entry]\nType=Application\nName={APP_NAME}\nExec={exec}\nX-GNOME-Autostart-enabled=true\n"
    )
}

#[cfg(target_os = "linux")]
fn default_linux_file() -> std::path::PathBuf {
    autostart_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("bundeck.desktop")
}

#[cfg(target_os = "linux")]
fn autostart_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME")
        .map(|h| std::path::PathBuf::from(h).join(".config").join("autostart"))
}

fn linux_enabled_at(file: &std::path::Path) -> bool {
    file.is_file()
}

#[cfg(target_os = "linux")]
fn apply_linux(enabled: bool, exe: &std::path::Path, start_minimized: bool) -> Result<(), String> {
    let dir = autostart_dir().ok_or("sin $HOME".to_string())?;
    write_linux_desktop(&dir.join("bundeck.desktop"), enabled, exe, start_minimized)
}

fn write_linux_desktop(
    file: &std::path::Path,
    enabled: bool,
    exe: &std::path::Path,
    start_minimized: bool,
) -> Result<(), String> {
    if enabled {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("mkdir autostart: {e}"))?;
        }
        std::fs::write(file, linux_desktop_contents(exe, start_minimized))
            .map_err(|e| format!("write {}: {e}", file.display()))?;
    } else if file.exists() {
        std::fs::remove_file(file).map_err(|e| format!("rm {}: {e}", file.display()))?;
    }
    Ok(())
}

// ---- macOS: LaunchAgents ----

/// LaunchAgents plist content (starts at user login).
pub fn macos_plist_contents(exe: &std::path::Path, start_minimized: bool) -> String {
    let extra = if start_minimized {
        format!("\n\t\t<string>{MINIMIZED_FLAG}</string>")
    } else {
        String::new()
    };
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \
         \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n\
         \t<key>Label</key>\n\t<string>com.bundeck.launcher</string>\n\
         \t<key>ProgramArguments</key>\n\t<array>\n\t\t<string>{}</string>{extra}\n\t</array>\n\
         \t<key>RunAtLoad</key>\n\t<true/>\n</dict>\n</plist>\n",
        exe.to_string_lossy()
    )
}

#[cfg(target_os = "macos")]
fn default_macos_file() -> std::path::PathBuf {
    std::env::var_os("HOME")
        .map(|h| {
            std::path::PathBuf::from(h)
                .join("Library")
                .join("LaunchAgents")
                .join("com.bundeck.launcher.plist")
        })
        .unwrap_or_else(|| std::path::PathBuf::from("com.bundeck.launcher.plist"))
}

fn macos_enabled_at(file: &std::path::Path) -> bool {
    file.is_file()
}

#[cfg(target_os = "macos")]
fn apply_macos(enabled: bool, exe: &std::path::Path, start_minimized: bool) -> Result<(), String> {
    write_macos_plist(&default_macos_file(), enabled, exe, start_minimized)
}

fn write_macos_plist(
    file: &std::path::Path,
    enabled: bool,
    exe: &std::path::Path,
    start_minimized: bool,
) -> Result<(), String> {
    if enabled {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("mkdir LaunchAgents: {e}"))?;
        }
        std::fs::write(file, macos_plist_contents(exe, start_minimized))
            .map_err(|e| format!("write {}: {e}", file.display()))?;
    } else if file.exists() {
        std::fs::remove_file(file).map_err(|e| format!("rm {}: {e}", file.display()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_acepta_formas_de_la_web_y_semillas() {
        assert!(parse_setting("true"));
        assert!(parse_setting("1"));
        assert!(parse_setting("  TRUE "));
        assert!(!parse_setting("false"));
        assert!(!parse_setting("0"));
        assert!(!parse_setting(""));
        assert!(!parse_setting("maybe"));
    }

    #[test]
    fn parse_start_minimized_es_fail_open() {
        // Absent or unreadable → true (startup must not steal the window).
        assert!(parse_start_minimized(""));
        assert!(parse_start_minimized("basura"));
        assert!(parse_start_minimized("true"));
        assert!(parse_start_minimized("1"));
        assert!(parse_start_minimized("  TRUE "));
        // Only an explicit veto turns it off.
        assert!(!parse_start_minimized("false"));
        assert!(!parse_start_minimized("0"));
        assert!(!parse_start_minimized("off"));
        assert!(!parse_start_minimized("no"));
        assert!(!parse_start_minimized("disabled"));
    }

    #[test]
    fn desktop_xdg_contiene_exec_y_nombre() {
        let c = linux_desktop_contents(std::path::Path::new("/opt/bundeck/launcher"), false);
        assert!(c.contains("[Desktop Entry]"));
        assert!(c.contains("/opt/bundeck/launcher"));
        assert!(c.contains("BunDeck"));
        assert!(!c.contains(MINIMIZED_FLAG));
    }

    #[test]
    fn desktop_xdg_minimizado_anade_flag() {
        let c = linux_desktop_contents(std::path::Path::new("/opt/bundeck/launcher"), true);
        assert!(c.contains(&format!("{MINIMIZED_FLAG}")));
        assert!(c.contains("Exec=\"/opt/bundeck/launcher\" --minimized"));
    }

    #[test]
    fn plist_macos_arranca_al_login() {
        let c = macos_plist_contents(std::path::Path::new("/Applications/BunDeck.app/launcher"), false);
        assert!(c.contains("com.bundeck.launcher"));
        assert!(c.contains("RunAtLoad"));
        assert!(c.contains("/Applications/BunDeck.app/launcher"));
        assert!(!c.contains(MINIMIZED_FLAG));
    }

    #[test]
    fn plist_macos_minimizado_anade_flag() {
        let c = macos_plist_contents(std::path::Path::new("/Applications/BunDeck.app/launcher"), true);
        assert!(c.contains(&format!("<string>{MINIMIZED_FLAG}</string>")));
    }

    #[test]
    fn dev_mode_respeta_la_env() {
        // Save/restore so other tests (same process) are not polluted.
        let prev = std::env::var("DEV_MODE").ok();
        std::env::set_var("DEV_MODE", "true");
        assert!(dev_mode());
        std::env::set_var("DEV_MODE", "false");
        assert!(!dev_mode());
        match prev {
            Some(v) => std::env::set_var("DEV_MODE", v),
            None => std::env::remove_var("DEV_MODE"),
        }
    }

    #[test]
    fn startup_cache_roundtrip_con_dir_temporal() {
        let dir = std::env::temp_dir().join(format!(
            "ld-startup-cache-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let path = dir.join(STARTUP_CACHE_FILE);
        save_cached_startup_at(&path, StartupPrefs::new(true, true));
        assert_eq!(
            load_cached_startup_at(&path),
            Some(StartupPrefs::new(true, true))
        );
        save_cached_startup_at(&path, StartupPrefs::new(false, false));
        assert_eq!(
            load_cached_startup_at(&path),
            Some(StartupPrefs::new(false, false))
        );
        // Old cache without `start_minimized` → default ON.
        std::fs::write(&path, r#"{"autostart":true}"#).unwrap();
        assert_eq!(
            load_cached_startup_at(&path),
            Some(StartupPrefs::new(true, true))
        );
        // Corrupt cache → None (OS untouched).
        std::fs::write(&path, "no-json").unwrap();
        assert_eq!(load_cached_startup_at(&path), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn linux_desktop_write_con_exe_falso_en_dir_temporal() {
        let dir = std::env::temp_dir().join(format!(
            "ld-linux-autostart-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let file = dir.join("bundeck.desktop");
        let exe = std::path::Path::new("/fake/dir/launcher-test");
        assert!(!linux_enabled_at(&file));
        write_linux_desktop(&file, true, exe, true).unwrap();
        assert!(linux_enabled_at(&file));
        let c = std::fs::read_to_string(&file).unwrap();
        assert!(c.contains(MINIMIZED_FLAG));
        write_linux_desktop(&file, false, exe, true).unwrap();
        assert!(!linux_enabled_at(&file));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn macos_plist_write_con_exe_falso_en_dir_temporal() {
        let dir = std::env::temp_dir().join(format!(
            "ld-macos-autostart-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let file = dir.join("com.bundeck.launcher.plist");
        let exe = std::path::Path::new("/fake/BunDeck.app/launcher-test");
        assert!(!macos_enabled_at(&file));
        write_macos_plist(&file, true, exe, false).unwrap();
        assert!(macos_enabled_at(&file));
        let c = std::fs::read_to_string(&file).unwrap();
        assert!(!c.contains(MINIMIZED_FLAG));
        write_macos_plist(&file, false, exe, false).unwrap();
        assert!(!macos_enabled_at(&file));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn windows_registro_lleva_flag_minimized() {
        let exe = std::path::Path::new(r"C:\fake\dir\bundeck-launcher.exe");
        let (prog, args) = windows_reg_command(true, exe, true);
        assert_eq!(prog, "reg");
        let joined = args.join(" ");
        assert!(joined.contains(MINIMIZED_FLAG));
        assert!(joined.contains("bundeck-launcher.exe"));
        let (_, args_plain) = windows_reg_command(true, exe, false);
        assert!(!args_plain.join(" ").contains(MINIMIZED_FLAG));
        let (_, args_off) = windows_reg_command(false, exe, true);
        assert!(args_off.contains(&"delete".to_string()));
        assert!(!args_off.join(" ").contains(MINIMIZED_FLAG));
    }

    #[cfg(windows)]
    #[test]
    fn is_enabled_no_lanza_panico() {
        // Real registry read (query only): must never fail.
        let _ = is_enabled();
    }

    #[cfg(windows)]
    #[test]
    fn reg_spawns_route_through_hidden_command() {
        // Every reg spawn (query + add/delete) must go through
        // hidden_reg_command so no conhost window flashes on launch.
        let exe = std::path::Path::new(r"C:\fake\dir\bundeck-launcher.exe");
        for (enabled, minimized) in [(true, true), (true, false), (false, false)] {
            let (prog, args) = windows_reg_command(enabled, exe, minimized);
            let cmd = hidden_reg_command(prog.clone(), args.clone());
            assert_eq!(cmd.get_program().to_string_lossy(), prog);
            let got: Vec<String> = cmd
                .get_args()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            assert_eq!(got, args);
        }
        // The enablement query carries the same Run key as the pure builder.
        let query = hidden_reg_command(
            "reg".to_string(),
            vec![
                "query".to_string(),
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run".to_string(),
                "/v".to_string(),
                APP_NAME.to_string(),
            ],
        );
        let qargs: Vec<String> = query
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(qargs.contains(&r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run".to_string()));
    }

    #[cfg(windows)]
    #[test]
    fn hidden_reg_query_runs_without_console() {
        // Behavioral: a hidden `reg query` against a real key executes fine.
        let out = hidden_reg_command(
            "reg".to_string(),
            vec!["query".to_string(), r"HKCU\Software".to_string()],
        )
        .output()
        .expect("hidden reg query must run");
        assert!(out.status.success());
    }

    #[cfg(not(windows))]
    #[test]
    fn is_enabled_no_lanza_panico() {
        let _ = is_enabled();
    }
}
