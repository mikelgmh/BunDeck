//! Managed BunDeck auto-update (launcher + daemon + CLI + web).
//!
//! The Rust launcher owns the lifecycle in production and also owns
//! updates. Electrobun stays out of the canonical release
//! (dev-only); the "Update" button no longer delegates to the host.
//!
//! Managed layout (all platforms):
//! ```text
//! <install>/                    # next to the launcher, or $BUNDECK_INSTALL_DIR
//!   bundeck-launcher(.exe)    # running binary
//!   bundeck-updater(.exe)     # helper that replaces the launcher (locked file on Windows)
//!   versions/
//!     1.6.0/
//!       bundeck-daemon(.exe) | bundeck-cli(.exe)
//!       bundeck-launcher(.exe) | bundeck-updater(.exe)
//!       web-dist/
//!     1.5.0/ ...
//!   active.json                 # {"version":"1.6.0"}
//!   backups/
//!     db-1.6.0-<ts>/db.sqlite*
//! ```
//! Legacy flat installs (old Windows installer: everything in {app})
//! migrate themselves on the first update: current binaries are archived into
//! `versions/<installed>/` and `active.json` is written.
//!
//! Flow: check (manifest) -> download (with progress) -> verify
//! (sha256 + ed25519 signature when a pubkey is compiled in) -> stage
//! (`versions/<ver>/`) -> apply (backup db, shutdown daemon, activate,
//! health-check, rollback) -> launcher self-update via the helper.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const GITHUB_REPO: &str = "mikelgmh/BunDeck";
pub const MANIFEST_URL: &str =
    "https://github.com/mikelgmh/BunDeck/releases/latest/download/bundeck-update-manifest.json";
const MANIFEST_TIMEOUT_SECS: u64 = 15;

/// Compiled-in ed25519 pubkey (32-byte hex). build.rs injects it from
/// `BUNDECK_UPDATE_PUBKEY` or `launcher/UPDATE_PUBKEY`; at runtime the
/// same-named env wins. Without a pubkey signature verification is skipped
/// (sha256 only) and the UI warns. See `scripts/gen-update-keys.mjs`.
pub fn update_pubkey() -> Option<String> {
    std::env::var("BUNDECK_UPDATE_PUBKEY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| option_env!("BUNDECK_UPDATE_PUBKEY").map(|s| s.to_string()))
        .filter(|s| !s.trim().is_empty())
}

/// Platform target for the manifest.
/// Arch-aware on macOS: Apple Silicon (aarch64) uses `darwin-arm64`,
/// Intel (x86_64) uses `darwin-x64`. Without this the updater cannot
/// tell archs apart and would serve a binary that does not boot.
pub fn current_target() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows-x64"
    } else if cfg!(target_os = "macos") {
        if cfg!(target_arch = "aarch64") {
            "darwin-arm64"
        } else {
            "darwin-x64"
        }
    } else if cfg!(target_arch = "aarch64") {
        "linux-arm64"
    } else {
        "linux-x64"
    }
}

pub fn exe_suffix() -> &'static str {
    if cfg!(target_os = "windows") {
        ".exe"
    } else {
        ""
    }
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Deserialize)]
pub struct TargetAsset {
    pub bundle: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub signature: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct UpdateManifest {
    #[allow(dead_code)]
    pub format: u32,
    pub version: String,
    pub channel: Option<String>,
    #[allow(dead_code)]
    #[serde(default, alias = "notesUrl")]
    pub notes_url: Option<String>,
    #[allow(dead_code)]
    #[serde(default, alias = "minUpdaterVersion")]
    pub min_updater_version: Option<String>,
    pub assets: std::collections::HashMap<String, TargetAsset>,
}

#[derive(Debug, Clone)]
pub struct UpdateCheck {
    pub current: String,
    pub latest: String,
    pub notes_url: String,
    pub asset: TargetAsset,
    pub manifest_signed: bool,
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

fn agent() -> ureq::Agent {
    ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_secs(8)))
            .timeout_per_read(Some(Duration::from_secs(MANIFEST_TIMEOUT_SECS)))
            .timeout_per_write(Some(Duration::from_secs(8)))
            .build(),
    )
}

pub fn fetch_manifest() -> Result<(UpdateManifest, Vec<u8>), String> {
    // 1) Versioned manifest (avoids API rate limits).
    // 2) Fallback to the GitHub API when the manifest does not exist yet
    //    (old releases from before this system).
    match agent()
        .get(MANIFEST_URL)
        .header("User-Agent", "bundeck-launcher")
        .call()
    {
        Ok(res) => {
            let mut res = res;
            let mut bytes = Vec::new();
            res.body_mut()
                .as_reader()
                .read_to_end(&mut bytes)
                .map_err(|e| format!("leer manifiesto: {e}"))?;
            let m: UpdateManifest =
                serde_json::from_slice(&bytes).map_err(|e| format!("manifiesto inválido: {e}"))?;
            Ok((m, bytes))
        }
        Err(e) => Err(format!("no se pudo descargar el manifiesto ({e}); ¿sin internet?")),
    }
}

/// Checks whether `current` has an update on this platform.
pub fn check_for_update(current: &str) -> Result<Option<UpdateCheck>, String> {
    let (m, _raw) = fetch_manifest()?;
    let target = current_target();
    let asset = m.assets.get(target).cloned().ok_or_else(|| {
        format!("la release {} no trae bundle para {target}", m.version)
    })?;
    validate_asset_version(&m.version, target, &asset)?;
    if !is_newer(current, &m.version) {
        return Ok(None);
    }
    let manifest_signed = asset.signature.as_ref().is_some_and(|s| !s.is_empty());
    Ok(Some(UpdateCheck {
        current: current.to_string(),
        latest: m.version.clone(),
        notes_url: format!("https://github.com/{GITHUB_REPO}/releases/tag/v{}", m.version),
        asset,
        manifest_signed,
    }))
}

fn validate_asset_version(version: &str, target: &str, asset: &TargetAsset) -> Result<(), String> {
    let expected = format!("bundeck-v{version}-{target}.zip");
    if asset.bundle != expected {
        return Err(format!(
            "manifiesto inconsistente: declara v{version} pero el bundle es {} (se esperaba {expected})",
            asset.bundle
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Progress (shared between the download thread and the GPUI view)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct UpdateProgress {
    /// Human-readable stage ("Downloading…", "Verifying…", …).
    pub stage: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub done: bool,
    pub error: Option<String>,
    /// Staged version ready to apply (only when done && error.is_none()).
    pub staged_version: Option<String>,
    /// Apply finished on the background thread (the poll picks it up).
    pub apply_done: bool,
    /// Version applied successfully (only when apply_done && apply_error.is_none()).
    pub applied_version: Option<String>,
    pub apply_error: Option<String>,
    /// The stage brings a new launcher: this process must restart.
    pub launcher_changed: bool,
    /// Apply log lines (the poll dumps them to the log).
    pub apply_log: Vec<String>,
}

impl UpdateProgress {
    pub fn fraction(&self) -> Option<f32> {
        match self.total {
            Some(t) if t > 0 => Some((self.downloaded as f32 / t as f32).clamp(0.0, 1.0)),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// Managed layout
// ---------------------------------------------------------------------------

/// Install root: `$BUNDECK_INSTALL_DIR` or the exe's directory.
/// When the exe runs from `versions/<ver>/` (double-clicking the versioned
/// launcher), the real root is two levels up: without this normalization
/// `ensure_versioned_layout` would migrate again and create
/// `versions/<ver>/versions/<ver>/` (issue #6). The env override is
/// honoured literally (explicit config).
pub fn install_root() -> PathBuf {
    if let Ok(d) = std::env::var("BUNDECK_INSTALL_DIR") {
        if !d.trim().is_empty() {
            return PathBuf::from(d);
        }
    }
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));
    normalize_install_root(&exe_dir)
}

/// Normalizes a candidate root dir: `.../versions/<ver>` → `...`.
/// `<ver>` must be a valid version name and the parent must be named
/// `versions` (case-insensitive: the Windows FS does not distinguish).
/// Any other shape is returned as-is.
fn normalize_install_root(exe_dir: &Path) -> PathBuf {
    let in_versioned_dir = exe_dir
        .file_name()
        .and_then(|n| n.to_str())
        .map(valid_version_name)
        .unwrap_or(false)
        && exe_dir
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case("versions"))
            .unwrap_or(false);
    if in_versioned_dir {
        if let Some(root) = exe_dir.parent().and_then(|p| p.parent()) {
            return root.to_path_buf();
        }
    }
    exe_dir.to_path_buf()
}

pub fn versions_dir(root: &Path) -> PathBuf {
    root.join("versions")
}

pub fn active_file(root: &Path) -> PathBuf {
    root.join("active.json")
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
struct ActiveDoc {
    version: String,
}

const PENDING_UPDATE_FILE: &str = "pending-update.json";
const SELF_UPDATE_LOCK_FILE: &str = "self-update.lock";
/// The self-update lock counts as live this long: it covers the window
/// helper-kills-old → copy → relaunch (≈10-40s) plus the impatient double-click.
/// Past that it is treated as stale (helper crash) and ignored.
const SELF_UPDATE_LOCK_TTL_SECS: u64 = 10 * 60;

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
struct SelfUpdateLockDoc {
    version: String,
    pid: u32,
    /// epoch secs when the old launcher handed off.
    ts: u64,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
struct PendingUpdateDoc {
    version: String,
}

/// Active version per `active.json` (None for an unmigrated legacy install).
/// No recovery here: use `active_version_or_recover` when you need to
/// start the daemon (a truncated `active.json` must not brick startup).
pub fn active_version(root: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(active_file(root)).ok()?;
    serde_json::from_str::<ActiveDoc>(&raw).ok().map(|d| d.version)
}

/// Best-effort recovery when `active.json` is corrupt or points at
/// an incomplete stage: try `.bak`, else the highest complete version
/// in `versions/` (avoids the "opens and closes, and never opens again" brick).
pub fn active_version_or_recover(root: &Path) -> Option<String> {
    if let Some(v) = active_version(root) {
        if staged_update_is_complete(root, &v) || !versions_dir(root).join(&v).exists() {
            // When the dir does not even exist (unmigrated legacy) return it anyway, to
            // keep the legacy path unchanged; if it exists but is incomplete, keep
            // looking for a complete stage below.
            if staged_update_is_complete(root, &v) {
                return Some(v);
            }
            // Exists but incomplete: fall through to the fallback.
        } else {
            return Some(v);
        }
    }
    // Backup of the previous write.
    if let Ok(raw) = std::fs::read_to_string(root.join("active.json.bak")) {
        if let Ok(doc) = serde_json::from_str::<ActiveDoc>(&raw) {
            if staged_update_is_complete(root, &doc.version) {
                let _ = std::fs::copy(root.join("active.json.bak"), active_file(root));
                return Some(doc.version);
            }
        }
    }
    best_complete_version(root)
}

/// Highest complete version in `versions/` (whole stage with daemon+cli+
/// launcher+updater+web-dist). Used as fallback when `active.json` is
/// corrupt: must never return a half-baked version.
pub fn best_complete_version(root: &Path) -> Option<String> {
    let dir = versions_dir(root);
    let mut vers: Vec<String> = std::fs::read_dir(&dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.path().is_dir())
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| valid_version_name(n))
                .filter(|n| staged_update_is_complete(root, n))
                .collect()
        })
        .unwrap_or_default();
    vers.sort_by(|a, b| cmp_versions(a, b));
    vers.pop()
}

/// Is a launcher self-update under way? (recent lock or live helper).
/// While true, a second instance must NOT offer "close and start":
/// the PID it sees is the one just relaunched by the helper, and Yes kills it.
pub fn self_update_in_progress(root: &Path) -> bool {
    if self_update_lock_recent(root) {
        return true;
    }
    updater_process_alive()
}

fn self_update_lock_recent(root: &Path) -> bool {
    let raw = match std::fs::read_to_string(root.join(SELF_UPDATE_LOCK_FILE)) {
        Ok(r) => r,
        Err(_) => return false,
    };
    let doc: SelfUpdateLockDoc = match serde_json::from_str(&raw) {
        Ok(d) => d,
        Err(_) => return false,
    };
    if !valid_version_name(&doc.version) {
        return false;
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    now.saturating_sub(doc.ts) <= SELF_UPDATE_LOCK_TTL_SECS
}

/// Marks self-update start (called by the old launcher right before
/// spawning the helper). The new launcher clears it on successful startup.
pub fn mark_self_update_started(root: &Path, version: &str) {
    if !valid_version_name(version) {
        return;
    }
    let doc = SelfUpdateLockDoc {
        version: version.to_string(),
        pid: std::process::id(),
        ts: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    };
    if let Ok(data) = serde_json::to_vec(&doc) {
        let _ = std::fs::write(root.join(SELF_UPDATE_LOCK_FILE), data);
    }
}

pub fn clear_self_update_lock(root: &Path) {
    let _ = std::fs::remove_file(root.join(SELF_UPDATE_LOCK_FILE));
}

/// Is the `bundeck-updater` helper still alive? When it is, the held mutex is its
/// relaunch, not a hung instance: do not offer a kill.
fn updater_process_alive() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq bundeck-updater.exe", "/FO", "CSV", "/NH"])
            .creation_flags(0x08000000)
            .output();
        match out {
            Ok(o) => {
                let txt = String::from_utf8_lossy(&o.stdout);
                txt.lines().any(|l| {
                    l.to_lowercase().contains("bundeck-updater.exe")
                })
            }
            Err(_) => false,
        }
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("pgrep")
            .args(["-x", "bundeck-updater"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
}

fn pending_update_path(root: &Path) -> PathBuf {
    root.join(PENDING_UPDATE_FILE)
}

fn valid_version_name(version: &str) -> bool {
    !version.is_empty()
        && !version.starts_with('.')
        && !version.ends_with('.')
        && version
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}

pub fn staged_update_is_complete(root: &Path, version: &str) -> bool {
    // HID NOTE (hid/ next to the daemon): OPTIONAL on purpose. Old staged
    // versions (without hid/) must keep applying and rolling back
    // without breaking: the daemon degrades to a visible "no HID support" in
    // /health `hid` instead of failing. Do not require hid/ here.
    if !valid_version_name(version) {
        return false;
    }
    let stage = versions_dir(root).join(version);
    [
        daemon_file_name(),
        format!("bundeck-cli{}", exe_suffix()),
        format!("bundeck-launcher{}", exe_suffix()),
        format!("bundeck-updater{}", exe_suffix()),
    ]
    .iter()
    .all(|name| stage.join(name).is_file())
        && stage.join("web-dist").join("index.html").is_file()
}

fn pending_update_version_at(root: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(pending_update_path(root)).ok()?;
    let pending = serde_json::from_str::<PendingUpdateDoc>(&raw).ok()?;
    staged_update_is_complete(root, &pending.version).then_some(pending.version)
}

/// Whole update downloaded, pending install on restart.
pub fn pending_update_version() -> Option<String> {
    pending_update_version_at(&install_root())
}

fn write_pending_update(root: &Path, version: &str) -> Result<(), String> {
    if !valid_version_name(version) {
        return Err("versión inválida para actualización pendiente".to_string());
    }
    let tmp = root.join("pending-update.json.tmp");
    let dest = pending_update_path(root);
    let contents = serde_json::to_vec(&PendingUpdateDoc {
        version: version.to_string(),
    })
    .map_err(|e| e.to_string())?;
    std::fs::write(&tmp, contents).map_err(|e| format!("guardar actualización pendiente: {e}"))?;
    if dest.exists() {
        let previous = std::fs::read_to_string(&dest)
            .ok()
            .and_then(|raw| serde_json::from_str::<PendingUpdateDoc>(&raw).ok());
        if let Some(previous) = previous {
            if previous.version != version
                && valid_version_name(&previous.version)
                && active_version(root).as_deref() != Some(previous.version.as_str())
            {
                let _ = std::fs::remove_dir_all(versions_dir(root).join(previous.version));
            }
        }
        std::fs::remove_file(&dest)
            .map_err(|e| format!("reemplazar actualización pendiente: {e}"))?;
    }
    std::fs::rename(&tmp, &dest).map_err(|e| format!("guardar actualización pendiente: {e}"))
}

pub fn mark_staged_update_pending(root: &Path, version: &str) -> Result<(), String> {
    if !staged_update_is_complete(root, version) {
        return Err(format!("el stage de BunDeck {version} está incompleto"));
    }
    write_pending_update(root, version)
}

pub fn clear_pending_update(root: &Path, version: &str) {
    if !valid_version_name(version) {
        return;
    }
    let pending = std::fs::read_to_string(pending_update_path(root))
        .ok()
        .and_then(|raw| serde_json::from_str::<PendingUpdateDoc>(&raw).ok());
    if pending.as_ref().is_some_and(|p| p.version == version) {
        let _ = std::fs::remove_file(pending_update_path(root));
        if active_version(root).as_deref() != Some(version) {
            let _ = std::fs::remove_dir_all(versions_dir(root).join(version));
        }
    }
}

fn write_active(root: &Path, version: &str) -> Result<(), String> {
    let doc = ActiveDoc {
        version: version.to_string(),
    };
    let tmp = root.join("active.json.tmp");
    let dest = active_file(root);
    let data = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    // Backup of the previous valid one: if the rename is interrupted (kill during
    // the update), the next startup can recover from `.bak` instead of
    // being stuck with a half-written `active.json` = the "opens then closes" brick.
    if let Ok(raw) = std::fs::read_to_string(&dest) {
        if serde_json::from_str::<ActiveDoc>(&raw).is_ok() {
            let _ = std::fs::write(root.join("active.json.bak"), raw);
        }
    }
    std::fs::write(&tmp, data).map_err(|e| friendly_fs_error(root, "activar versión", e))?;
    // On Windows `rename` fails when the destination exists and a reader holds
    // the file open: delete the destination first (already backed up above).
    if dest.exists() {
        let _ = std::fs::remove_file(&dest);
    }
    std::fs::rename(&tmp, &dest).map_err(|e| friendly_fs_error(root, "activar versión", e))?;
    Ok(())
}

/// I/O error with an actionable hint when the install sits in a
/// protected folder. The official installer uses a per-user path.
fn friendly_fs_error(root: &Path, ctx: &str, e: std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::PermissionDenied || e.raw_os_error() == Some(5) {
        return format!(
            "{ctx}: sin permiso de escritura en {}. Instala BunDeck en la carpeta recomendada \
             del perfil de usuario para actualizar sin permisos de administrador",
            root.display()
        );
    }
    format!("{ctx}: {e}")
}

fn daemon_file_name() -> String {
    format!("bundeck-daemon{}", exe_suffix())
}

fn legacy_daemon_next_to_launcher(root: &Path) -> Option<PathBuf> {
    let c = root.join(daemon_file_name());
    c.is_file().then_some(c)
}

/// Stable daemon path (anti-firewall shim): `<install>/bundeck-daemon(.exe)`.
///
/// Windows Firewall identifies each rule by exe path+hash. Since each
/// update installs into `versions/<ver>/` (new path + new hash), the old
/// rule stops applying and Windows prompts again for public/private network.
/// The stable shim ALWAYS keeps the same path: after every `write_active` the
/// versioned daemon is copied over it (`sync_stable_daemon`). The rule created
/// once (private profile, ports 3001-3003) survives the updates.
pub fn stable_daemon_path(root: &Path) -> PathBuf {
    root.join(daemon_file_name())
}

/// Copies `versions/<version>/bundeck-daemon(.exe)` → stable shim.
/// Must be called with the daemon stopped (apply / installer / pre-spawn with the
/// stack down): on Windows a running exe is locked and `copy` fails.
/// Best-effort with a descriptive error; the caller decides fatality.
pub fn sync_stable_daemon(root: &Path, version: &str) -> Result<(), String> {
    if !valid_version_name(version) {
        return Err(format!("versión inválida para shim estable: {version}"));
    }
    let src = versions_dir(root).join(version).join(daemon_file_name());
    if !src.is_file() {
        return Err(format!("daemon versionado no encontrado: {}", src.display()));
    }
    let dst = stable_daemon_path(root);
    std::fs::copy(&src, &dst).map_err(|e| friendly_fs_error(root, "sincronizar shim estable", e))?;
    Ok(())
}

/// Self-repairs the stable shim before spawning: with an active version whose
/// versioned daemon exists, recopy when the stable one is missing or size-differs.
/// Returns true when a usable stable shim exists after the call.
/// Never fails: false on any error and the caller uses the versioned
/// path (the firewall will prompt again, but the app starts).
pub fn ensure_stable_daemon_synced(root: &Path) -> bool {
    let version = match active_version_or_recover(root) {
        Some(v) => v,
        None => return stable_daemon_path(root).is_file(),
    };
    let src = versions_dir(root).join(&version).join(daemon_file_name());
    let dst = stable_daemon_path(root);
    if !src.is_file() {
        return dst.is_file();
    }
    let needs_copy = match (std::fs::metadata(&src), std::fs::metadata(&dst)) {
        (Ok(sm), Ok(dm)) => sm.len() != dm.len() || sm.modified().ok() > dm.modified().ok(),
        _ => true,
    };
    if needs_copy {
        // The daemon is stopped at this point (pre-spawn with stack down or
        // apply after shutdown): the copy should not collide with a lock.
        // On failure (residual lock), continue with the versioned one.
        if sync_stable_daemon(root, &version).is_err() {
            return dst.is_file();
        }
    }
    dst.is_file()
}

/// Resolves the daemon exe: `BUNDECK_DAEMON_EXE` > stable shim >
/// `versions/<active>/` > flat legacy > None.
/// (Dev mode —`bun run daemon/src/server.ts`— is decided by `monitor`, not here.)
/// Uses recovery on a corrupt `active.json` so startup is not bricked.
/// The stable shim is preferred because it keeps the firewall rule across updates;
/// `ensure_stable_daemon_synced` (pre-spawn) and `sync_stable_daemon` (apply)
/// guarantee it matches the active version.
pub fn resolve_daemon_exe() -> Option<PathBuf> {
    if let Ok(o) = std::env::var("BUNDECK_DAEMON_EXE") {
        let p = PathBuf::from(o);
        if p.is_file() {
            return Some(p);
        }
    }
    let root = install_root();
    let stable = stable_daemon_path(&root);
    if stable.is_file() {
        return Some(stable);
    }
    if let Some(v) = active_version_or_recover(&root) {
        let c = versions_dir(&root).join(&v).join(daemon_file_name());
        if c.is_file() {
            return Some(c);
        }
    }
    legacy_daemon_next_to_launcher(&root)
}

/// Resolves `web-dist/`: `versions/<active>/` > flat next to the exe.
/// Uses recovery on a corrupt `active.json`.
pub fn resolve_web_dist() -> Option<PathBuf> {
    let root = install_root();
    if let Some(v) = active_version_or_recover(&root) {
        let c = versions_dir(&root).join(&v).join("web-dist");
        if c.is_dir() {
            return Some(c);
        }
    }
    let flat = root.join("web-dist");
    flat.is_dir().then_some(flat)
}

/// User data-dir (updates only touch it to back up the DB).
/// Replica of `daemon/src/config.ts::resolveDataDir` (the launcher cannot
/// import TS): BUNDECK_DATA_DIR > %APPDATA%/BunDeck/data > <repo>/data (dev).
/// Pre-rebrand migration: when the canonical dir has no db.sqlite but
/// %APPDATA%/LibreDeck/data/db.sqlite exists, reuse the legacy one rather than
/// starting on a silently empty DB.
pub fn user_data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("BUNDECK_DATA_DIR") {
        if !d.trim().is_empty() {
            return PathBuf::from(d);
        }
    }
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var("APPDATA")
            .or_else(|_| std::env::var("LOCALAPPDATA"))
            .unwrap_or_else(|_| ".".to_string());
        let p = PathBuf::from(base).join("BunDeck").join("data");
        // Pre-rebrand legacy: only when the canonical dir has no DB.
        if !p.join("db.sqlite").is_file() {
            if let Some(legacy) = libredeck_legacy_data_dir() {
                if legacy.join("db.sqlite").is_file() {
                    return legacy;
                }
            }
        }
        // In dev (no install) the daemon uses <repo>/data; when the
        // installed candidate does not exist and a repo is nearby, prefer it.
        if !p.join("db.sqlite").is_file() {
            if let Some(repo) = find_repo_data() {
                return repo;
            }
        }
        return p;
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(home) = std::env::var("HOME") {
            let p = PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("BunDeck")
                .join("data");
            if p.join("db.sqlite").is_file() {
                return p;
            }
            // Pre-rebrand legacy on Unix: only when the canonical dir is empty.
            if let Some(legacy) = libredeck_legacy_data_dir() {
                if legacy.join("db.sqlite").is_file() {
                    return legacy;
                }
            }
            // Fresh install with no DB yet: return the absolute canonical path.
            // It used to fall to a relative `data`, which from Finder (cwd=/) became
            // permissionless `/data` and the launcher/daemon died starting the .app.
            return p;
        }
        if let Some(repo) = find_repo_data() {
            return repo;
        }
        PathBuf::from("data")
    }
}

#[cfg(target_os = "windows")]
fn libredeck_legacy_data_dir() -> Option<PathBuf> {
    let base = std::env::var("APPDATA")
        .or_else(|_| std::env::var("LOCALAPPDATA"))
        .ok()?;
    Some(PathBuf::from(base).join("LibreDeck").join("data"))
}

#[cfg(not(target_os = "windows"))]
fn libredeck_legacy_data_dir() -> Option<PathBuf> {
    let home = std::env::var("HOME").ok()?;
    Some(
        PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("LibreDeck")
            .join("data"),
    )
}

#[cfg(not(target_os = "windows"))]
fn find_repo_data() -> Option<PathBuf> {
    None
}

#[cfg(target_os = "windows")]
fn find_repo_data() -> Option<PathBuf> {
    // Climbs up to 6 levels looking for daemon/src/server.ts (dev).
    let mut dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for _ in 0..6 {
        if dir.join("daemon").join("src").join("server.ts").is_file() {
            let d = dir.join("data");
            if d.is_dir() {
                return Some(d);
            }
            return None;
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Download + verification + staging
// ---------------------------------------------------------------------------

fn verify_sha256(path: &Path, expected: &str) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let mut f = std::fs::File::open(path).map_err(|e| format!("abrir bundle: {e}"))?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).map_err(|e| format!("leer bundle: {e}"))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    let got = hex::encode(h.finalize());
    if got.to_lowercase() != expected.trim().to_lowercase() {
        return Err(format!("sha256 no coincide (esperado {expected}, obtenido {got})"));
    }
    Ok(())
}

fn verify_signature(version: &str, target: &str, sha256: &str, sig_hex: &str) -> Result<(), String> {
    let pub_hex = update_pubkey().ok_or_else(|| "sin pubkey compilada".to_string())?;
    verify_signature_with_pubkey(version, target, sha256, sig_hex, &pub_hex)
}

fn verify_signature_with_pubkey(
    version: &str,
    target: &str,
    sha256: &str,
    sig_hex: &str,
    pub_hex: &str,
) -> Result<(), String> {
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};
    let pub_bytes = hex::decode(pub_hex.trim()).map_err(|e| format!("pubkey hex: {e}"))?;
    let pub_arr: [u8; 32] = pub_bytes
        .try_into()
        .map_err(|_| "pubkey debe ser 32 bytes".to_string())?;
    let key = VerifyingKey::from_bytes(&pub_arr).map_err(|e| format!("pubkey inválida: {e}"))?;
    let sig_bytes = hex::decode(sig_hex.trim()).map_err(|e| format!("firma hex: {e}"))?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| "firma debe ser 64 bytes".to_string())?;
    let sig = Signature::from_bytes(&sig_arr);
    let msg = format!("{version}|{target}|{sha256}");
    key.verify(msg.as_bytes(), &sig)
        .map_err(|e| format!("firma inválida: {e}"))?;
    Ok(())
}

/// Downloads the bundle to a user temp, verifies integrity and extracts
/// the version into the install dir, which is writable because the
/// installer uses a per-user destination.
pub fn download_and_stage(check: &UpdateCheck, progress: &Arc<Mutex<UpdateProgress>>) -> Result<PathBuf, String> {
    download_and_stage_at(check, progress, &install_root())
}

fn download_and_stage_at(
    check: &UpdateCheck,
    progress: &Arc<Mutex<UpdateProgress>>,
    root: &Path,
) -> Result<PathBuf, String> {
    update_progress(progress, |p| {
        p.stage = format!("Descargando {}...", check.asset.bundle);
        p.downloaded = 0;
        p.total = None;
        p.done = false;
        p.error = None;
        p.staged_version = None;
    });

    if !valid_version_name(&check.latest) {
        let error = "version invalida para actualizar".to_string();
        record_download_failure(progress, &error);
        return Err(error);
    }

    // Unique name per version + process to avoid collisions between retries.
    let tmp_file = std::env::temp_dir().join(format!(
        "bundeck-{}-{}-{}.zip",
        check.latest,
        current_target(),
        std::process::id()
    ));

    let result = (|| {
        let mut res = agent()
            .get(&check.asset.url)
            .header("User-Agent", "bundeck-launcher")
            .call()
            .map_err(|e| format!("descarga fallida: {e}"))?;
        let total: Option<u64> = res
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse().ok())
            .filter(|t: &u64| *t > 0)
            .or(if check.asset.size > 0 {
                Some(check.asset.size)
            } else {
                None
            });
        update_progress(progress, |p| {
            p.total = total;
            p.downloaded = 0;
        });

        let mut reader = res.body_mut().as_reader();
        let mut out = std::fs::File::create(&tmp_file).map_err(|e| {
            format!("crear temporal en {}: {e}", std::env::temp_dir().display())
        })?;
        let mut buf = [0u8; 65536];
        loop {
            let n = reader.read(&mut buf).map_err(|e| format!("leer red: {e}"))?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n])
                .map_err(|e| format!("escribir temporal: {e}"))?;
            update_progress(progress, |p| p.downloaded += n as u64);
        }
        drop(out);

        set_download_stage(progress, "Verificando integridad...");
        verify_sha256(&tmp_file, &check.asset.sha256)?;
        if let Some(sig) = check.asset.signature.as_deref().filter(|s| !s.is_empty()) {
            set_download_stage(progress, "Verificando firma...");
            match verify_signature(&check.latest, current_target(), &check.asset.sha256, sig) {
                Ok(()) => {}
                Err(_e) if update_pubkey().is_none() => {
                    // Without a configured public key, signature verification is unavailable.
                }
                Err(e) => return Err(format!("firma del bundle no valida: {e}")),
            }
        }

        set_download_stage(progress, "Extrayendo archivos...");
        let dest = versions_dir(root).join(&check.latest);
        clear_pending_update(root, &check.latest);
        if dest.is_dir() {
            std::fs::remove_dir_all(&dest)
                .map_err(|e| friendly_fs_error(root, "limpiar stage previo", e))?;
        }
        std::fs::create_dir_all(&dest)
            .map_err(|e| friendly_fs_error(root, "crear stage", e))?;
        extract_bundle(&tmp_file, &dest)?;

        let has_daemon = dest.join(daemon_file_name()).is_file();
        let has_web = dest.join("web-dist").is_dir();
        if !has_daemon && !has_web {
            return Err("el bundle no trae ni daemon ni web-dist".to_string());
        }
        set_executable_permissions(&dest)?;
        mark_staged_update_pending(root, &check.latest)?;
        Ok(dest)
    })();

    // Best-effort cleanup on every exit, including network and staging failures.
    let _ = std::fs::remove_file(&tmp_file);
    match &result {
        Ok(_) => update_progress(progress, |p| {
            p.done = true;
            p.error = None;
            p.stage = format!("Lista la version {}", check.latest);
            p.staged_version = Some(check.latest.clone());
        }),
        Err(error) => record_download_failure(progress, error),
    }
    result
}

fn update_progress(
    progress: &Arc<Mutex<UpdateProgress>>,
    update: impl FnOnce(&mut UpdateProgress),
) {
    let mut progress = match progress.lock() {
        Ok(progress) => progress,
        Err(poisoned) => poisoned.into_inner(),
    };
    update(&mut progress);
}

fn set_download_stage(progress: &Arc<Mutex<UpdateProgress>>, stage: &str) {
    update_progress(progress, |p| p.stage = stage.to_string());
}

fn record_download_failure(progress: &Arc<Mutex<UpdateProgress>>, error: &str) {
    update_progress(progress, |p| {
        p.done = false;
        p.error = Some(error.to_string());
        p.stage = format!("Fallo de actualizacion: {error}");
        p.staged_version = None;
    });
}

fn extract_bundle(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let f = std::fs::File::open(zip_path).map_err(|e| format!("abrir bundle: {e}"))?;
    let mut zip = zip::ZipArchive::new(f).map_err(|e| format!("bundle zip inválido: {e}"))?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| format!("leer bundle: {e}"))?;
        let name = entry.enclosed_name().ok_or_else(|| "ruta insegura en bundle".to_string())?;
        // Tolerates bundles with a single root folder or loose files.
        let rel = strip_single_top_level(&name).unwrap_or(name.clone());
        if rel.as_os_str().is_empty() {
            continue;
        }
        let out = dest.join(&rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut w = std::fs::File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut w).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// When every entry hangs off a single root folder, strip it.
/// (Simple heuristic on the first name: `a/b` -> `b`.)
fn strip_single_top_level(name: &Path) -> Option<PathBuf> {
    let mut comps = name.components();
    let first = comps.next()?;
    let rest: PathBuf = comps.collect();
    if rest.as_os_str().is_empty() {
        return None; // the root itself
    }
    let first = first.as_os_str().to_string_lossy();
    // Strip only when it looks like a bundle folder (holds a version or "bundeck").
    if first.contains("bundeck") || first.starts_with('v') || first.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        Some(rest)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Apply + rollback
// ---------------------------------------------------------------------------

fn set_executable_permissions(stage: &Path) -> Result<(), String> {
    #[cfg(not(unix))]
    let _ = stage;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Every supervised/assistant binary the launcher spawns by
        // path must be executable after a managed update: extracted
        // files are created 0644 (the zip unix mode is not applied),
        // so without this list the virtual deck (and helpers) would
        // die with Permission denied on Unix (item 241 review F3).
        for name in [
            daemon_file_name(),
            "bundeck-cli".to_string(),
            "bundeck-launcher".to_string(),
            "bundeck-updater".to_string(),
            "bundeck-virtual-deck".to_string(),
            "bundeck-input".to_string(),
            "bundeck-spotify-auth".to_string(),
        ] {
            let path = stage.join(name);
            if path.is_file() {
                let mut permissions = std::fs::metadata(&path)
                    .map_err(|e| e.to_string())?
                    .permissions();
                permissions.set_mode(0o755);
                std::fs::set_permissions(path, permissions).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

/// Copies `db.sqlite*` into the user data folder so the backup
/// survives an uninstall and needs no special permissions.
pub fn backup_database() -> Result<Option<PathBuf>, String> {
    let data = user_data_dir();
    let db = data.join("db.sqlite");
    if !db.is_file() {
        return Ok(None);
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let dest = data
        .join("backups")
        .join(format!("db-{ts}"));
    std::fs::create_dir_all(&dest).map_err(|e| format!("crear backup: {e}"))?;
    for suffix in ["db.sqlite", "db.sqlite-wal", "db.sqlite-shm", "db.sqlite-journal"] {
        let src = data.join(suffix);
        if src.is_file() {
            std::fs::copy(&src, dest.join(suffix)).map_err(|e| format!("backup {suffix}: {e}"))?;
        }
    }
    Ok(Some(dest))
}

/// Activates `version` (must be staged): DB backup, stop daemon, flip
/// `active.json`, start and verify (API + embedded frontend). When the new
/// daemon does not answer with the expected version or its frontend does not serve the UI,
/// roll back to the previous version.
pub fn apply_staged(log: &mut dyn FnMut(String), version: &str) -> Result<(), String> {
    if !valid_version_name(version) {
        return Err("versión inválida para aplicar actualización".to_string());
    }
    let root = install_root();
    let staged = versions_dir(&root).join(version);
    if !staged.is_dir() {
        return Err(format!("versión {version} no descargada"));
    }
    let mut previous = active_version(&root);
    super::monitor::prepare_update();
    log(format!("Backup de la base de datos…"));
    match backup_database() {
        Ok(Some(p)) => log(format!("Backup en {}", p.display())),
        Ok(None) => log("Sin DB previa: nada que respaldar.".to_string()),
        Err(e) => log(format!("Aviso: no se pudo respaldar la DB ({e}); sigo.")),
    }

    // Legacy migration: with no active.json, archive the current install.
    if previous.is_none() {
        log("Migrando instalación plana a versions/…".to_string());
        if let Err(e) = migrate_legacy(&root) {
            log(format!("Aviso migración legacy: {e}"));
        }
        previous = active_version(&root);
    }

    log("Deteniendo daemon actual…".to_string());
    let _ = super::monitor::shutdown_daemon();
    // Strict order: never touch active.json until EVERYTHING the daemon
    // process serves (API + WS + embedded frontend) is down. Only then can
    // the new daemon bind the same ports clash-free. `:4321`
    // (dev Astro, another process) is ignored on purpose.
    super::monitor::wait_for_daemon_stack_down();
    if !super::monitor::daemon_stack_down() {
        return Err(
            "el daemon anterior sigue ocupando los puertos tras ~25s; abortado sin tocar active.json (reintenta en unos segundos)".to_string(),
        );
    }
    log("Daemon detenido (API + WS + embebido caídos).".to_string());

    log(format!("Activando versión {version}…"));

    // Launcher self-update: cannot be replaced hot
    // (locked on Windows). The helper does it after this process exits.
    if staged_launcher_differs(&root, version) {
        log("El launcher también cambia: se aplicará al reiniciar.".to_string());
    }

    let mut launch_and_wait = |expected: &str, emit: &mut dyn FnMut(String)| {
        let (boot, _) = super::monitor::ensure_daemon_spawned();
        for line in boot {
            emit(line);
        }
        // Verification order: the API states the version FIRST and the embedded
        // server serves the UI AFTER. "API OK + broken web" (v1.44.2) is failure and
        // rolls back, never success.
        wait_for_api_version(expected)?;
        verify_frontend_after_api(expected, emit)
    };
    activate_staged_and_verify(&root, version, previous.as_deref(), log, &mut launch_and_wait)
}

fn activate_staged_and_verify(
    root: &Path,
    version: &str,
    previous: Option<&str>,
    log: &mut dyn FnMut(String),
    launch_and_wait: &mut dyn FnMut(&str, &mut dyn FnMut(String)) -> Result<(), String>,
) -> Result<(), String> {
    log("Arrancando daemon nuevo…".to_string());
    // Saves the previous content so it can be restored byte-for-byte when the
    // health-check fails (a `write_active(prev)` with `prev=None` would leave a
    // broken `active.json` with no way back).
    let prev_raw = std::fs::read_to_string(active_file(root)).ok();
    write_active(root, version)?;
    // Anti-firewall stable shim: the listening daemon must always keep the
    // same path so the firewall rule survives updates.
    // The stack is stopped here, so the copy cannot hit a lock.
    match sync_stable_daemon(root, version) {
        Ok(()) => log("Shim estable sincronizado (misma ruta para el firewall).".to_string()),
        Err(e) => log(format!("Aviso: no se pudo sincronizar el shim estable ({e}); sigo con el versionado.")),
    }
    match launch_and_wait(version, log) {
        Ok(()) => {
            log(format!("BunDeck {version} en línea."));
            prune_old_versions(root, version);
            clear_pending_update(root, version);
            Ok(())
        }
        Err(reason) => {
            log(format!(
                "El daemon no confirmó la versión {version} ({reason}); revierto…"
            ));
            if let Some(prev) = previous {
                write_active(root, prev)?;
                // Rollback: the stable shim must return to the previous version so it does
                // not serve a path holding the new binary after reverting.
                let _ = sync_stable_daemon(root, prev);
                clear_pending_update(root, version);
                return match launch_and_wait(prev, log) {
                    Ok(()) => Err(format!(
                        "update a {version} falló ({reason}); restaurada {prev}"
                    )),
                    Err(rollback_reason) => Err(format!(
                        "update a {version} falló ({reason}) y el rollback a {prev} también falló ({rollback_reason})"
                    )),
                };
            }
            // No previous version: never leave `active.json` pointing at the
            // broken version (permanent brick). Restore the previous file when it
            // existed, or delete it to fall back to the legacy path.
            if let Some(raw) = prev_raw {
                let _ = std::fs::write(active_file(root), raw);
            } else {
                let _ = std::fs::remove_file(active_file(root));
            }
            clear_pending_update(root, version);
            Err(format!(
                "update a {version} falló ({reason}) y no había versión anterior para rollback"
            ))
        }
    }
}

fn staged_launcher_differs(root: &Path, version: &str) -> bool {
    let staged = versions_dir(root)
        .join(version)
        .join(format!("bundeck-launcher{}", exe_suffix()));
    staged.is_file()
}

/// Does the `version` stage bring a new launcher? (public for the UI:
/// when it does, restart this process via the helper after applying).
pub fn staged_has_launcher(root: &Path, version: &str) -> bool {
    staged_launcher_differs(root, version)
}

fn wait_for_api_version(expected: &str) -> Result<(), String> {
    let mut last_seen: Option<String> = None;
    for _ in 0..25 {
        if let Some(version) = super::monitor::installed_version() {
            if version == expected {
                return Ok(());
            }
            last_seen = Some(version);
        }
        std::thread::sleep(Duration::from_millis(800));
    }
    match last_seen {
        Some(version) => Err(format!(
            "la API responde como v{version}, no como v{expected}"
        )),
        None => Err("la API no respondió con una versión válida".to_string()),
    }
}

/// After API OK, require the embedded frontend to serve `/index.html` with
/// app HTML. In DEV_MODE there is no embedded server to verify (the daemon
/// disables it): degrade to API-only with a warning, never fail a startup
/// that works today just because it cannot be verified.
fn verify_frontend_after_api(
    expected: &str,
    log: &mut dyn FnMut(String),
) -> Result<(), String> {
    match super::monitor::verify_managed_frontend_index() {
        Ok(super::monitor::FrontendIndex::Served) => {
            log(format!("Frontend de {expected} sirve /index.html."));
            Ok(())
        }
        Ok(super::monitor::FrontendIndex::SkippedDev) => {
            log("DEV_MODE: sin frontend embebido, verificación solo-API.".to_string());
            Ok(())
        }
        Err(reason) => Err(format!("el frontend no sirve /index.html válido ({reason})")),
    }
}

/// When `active.json` is missing, corrupt or points at an incomplete stage but
/// a complete stage exists in `versions/`, repair it writing the best
/// candidate. Returns the healthy active version (or None when there is nothing
/// to repair). Avoids the permanent brick after a kill during `write_active`.
pub fn ensure_active_sane(root: &Path) -> Option<String> {
    if let Some(v) = active_version(root) {
        if staged_update_is_complete(root, &v) {
            return Some(v);
        }
        // Active points at something incomplete: try to recover.
    }
    if let Some(best) = active_version_or_recover(root) {
        let _ = write_active(root, &best);
        return Some(best);
    }
    None
}

/// Moves a flat legacy install into `versions/<installed>/`.
/// `installed` is the version the flat binaries report (the launcher
/// knows it via `--version`, active.json or its own baked-in version).
/// Uses `rename` (the launcher calls it with the daemon stopped): when a
/// file is locked the flat install stays as fallback and we continue.
pub fn migrate_legacy_at(root: &Path, installed: &str) -> Result<(), String> {
    if !valid_version_name(installed) {
        return Err(format!("versión inválida para migrar: {installed}"));
    }
    let dest = versions_dir(root).join(installed);
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    for name in [
        daemon_file_name(),
        format!("bundeck-cli{}", exe_suffix()),
        "web-dist".to_string(),
    ] {
        let src = root.join(&name);
        let dst = dest.join(&name);
        if src.exists() && !dst.exists() {
            std::fs::rename(&src, &dst).map_err(|e| format!("migrar {name}: {e}"))?;
        }
    }
    // A running launcher cannot be moved on Windows: copy it.
    let me = format!("bundeck-launcher{}", exe_suffix());
    let dst = dest.join(&me);
    if !dst.exists() {
        if let Ok(exe) = std::env::current_exe() {
            let _ = std::fs::copy(&exe, &dst);
        }
    }
    if active_version(root).is_none() {
        write_active(root, installed)?;
    }
    Ok(())
}

fn migrate_legacy(root: &Path) -> Result<(), String> {
    let installed = super::monitor::installed_version().unwrap_or_else(|| "0.0.0".to_string());
    migrate_legacy_at(root, &installed)
}

/// Guarantees the versioned layout on a fresh or legacy install:
/// with no `active.json` or `versions/` but flat exes present, archive them
/// into `versions/<current>/` and flip `active.json` (atomic tmp+rename flip
/// via `write_active`). `current` = version the daemon answers on the
/// API, or the launcher's baked-in one when the daemon is down (fresh: both
/// come from the same installer). Returns the migrated version or None when
/// nothing needed migrating. Launcher startup calls it before
/// spawning so `versions/<active>/` ALWAYS starts.
pub fn ensure_versioned_layout(root: &Path) -> Option<String> {
    let current = super::monitor::installed_version()
        .or_else(launcher_baked_version)
        .filter(|v| valid_version_name(v));
    ensure_versioned_layout_at(root, current)
}

fn ensure_versioned_layout_at(root: &Path, current: Option<String>) -> Option<String> {
    // Already inside `versions/<ver>` (e.g. double-clicking the versioned
    // launcher, issue #6): nothing to migrate, and doing so would nest
    // `versions/<ver>/versions/<ver>/`. Defence in depth alongside
    // the `install_root()` normalization.
    if normalize_install_root(root) != root {
        return None;
    }
    if active_version(root).is_some() || versions_dir(root).is_dir() {
        return None;
    }
    if legacy_daemon_next_to_launcher(root).is_none() {
        return None;
    }
    let current = current?;
    migrate_legacy_at(root, &current).ok()?;
    Some(current)
}

/// Launcher baked-in version (build.rs `BUNDECK_VERSION`) or None in dev.
fn launcher_baked_version() -> Option<String> {
    option_env!("BUNDECK_VERSION")
        .filter(|v| !v.trim().is_empty())
        .map(str::to_string)
}

/// Keeps the active + previous 2; deletes old stages.
fn prune_old_versions(root: &Path, keep_active: &str) {
    let dir = versions_dir(root);
    let mut vers: Vec<String> = std::fs::read_dir(&dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.path().is_dir())
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| n != ".tmp")
                .collect()
        })
        .unwrap_or_default();
    vers.sort_by(|a, b| cmp_versions(a, b));
    vers.reverse();
    for old in vers.iter().skip(3) {
        if old == keep_active {
            continue;
        }
        let _ = std::fs::remove_dir_all(dir.join(old));
    }
}

fn cmp_versions(a: &str, b: &str) -> std::cmp::Ordering {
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
    let (mut x, mut y) = (parts(a), parts(b));
    let n = x.len().max(y.len()).max(1);
    x.resize(n, 0);
    y.resize(n, 0);
    x.cmp(&y)
}

// ---------------------------------------------------------------------------
// Launcher self-update helper
// ---------------------------------------------------------------------------

/// Is there a `bundeck-updater` helper next to the launcher (or staged)?
pub fn helper_path() -> Option<PathBuf> {
    let root = install_root();
    for c in [
        root.join(format!("bundeck-updater{}", exe_suffix())),
        std::env::current_exe()
            .ok()
            .and_then(|e| e.parent().map(|p| p.to_path_buf()))
            .unwrap_or_default()
            .join(format!("bundeck-updater{}", exe_suffix())),
    ] {
        if c.is_file() {
            return Some(c);
        }
    }
    None
}

/// Launches the helper to replace the launcher hot and exits.
/// The helper waits for this pid to die, copies
/// `versions/<ver>/bundeck-launcher` over the current exe and relaunches.
/// Leaves a `self-update.lock` lock so an impatient double-click during
/// the helper window never offers "close and start" (it would kill the just-
/// relaunched one).
pub fn handoff_self_update(version: &str) -> Result<(), String> {
    let helper = helper_path().ok_or_else(|| "sin helper bundeck-updater".to_string())?;
    let root = install_root();
    let staged = versions_dir(&root)
        .join(version)
        .join(format!("bundeck-launcher{}", exe_suffix()));
    if !staged.is_file() {
        return Err("el bundle no trae nuevo launcher".to_string());
    }
    mark_self_update_started(&root, version);
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    let pid = std::process::id();
    let mut cmd = std::process::Command::new(&helper);
    cmd.arg("--wait-pid")
        .arg(pid.to_string())
        .arg("--install-dir")
        .arg(&root)
        .arg("--version")
        .arg(version)
        .arg("--target")
        .arg(me)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        if std::env::var("DEV_MODE").as_deref() != Ok("true") {
            cmd.creation_flags(0x08000000);
        }
    }
    cmd.spawn().map_err(|e| format!("lanzar helper: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "bundeck-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    struct BenchmarkTempDir(PathBuf);

    impl BenchmarkTempDir {
        fn new(label: &str) -> Self {
            Self(test_dir(label))
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for BenchmarkTempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn create_complete_stage(root: &Path, version: &str) -> PathBuf {
        let stage = versions_dir(root).join(version);
        std::fs::create_dir_all(stage.join("web-dist")).unwrap();
        for name in [
            daemon_file_name(),
            format!("bundeck-cli{}", exe_suffix()),
            format!("bundeck-launcher{}", exe_suffix()),
            format!("bundeck-updater{}", exe_suffix()),
        ] {
            std::fs::write(stage.join(name), b"test").unwrap();
        }
        std::fs::write(stage.join("web-dist").join("index.html"), b"<html/>").unwrap();
        stage
    }

    #[test]
    fn newer_comparison() {
        assert!(is_newer("1.5.0", "v1.6.0"));
        assert!(!is_newer("1.6.0", "v1.6.0"));
        assert!(!is_newer("1.7.0", "v1.6.0"));
        assert!(is_newer("1.5.10", "1.5.11"));
        // "dev" is not a version: always offer the update.
        assert!(is_newer("dev", "v1.6.0"));
    }

    #[test]
    fn manifest_parses() {
        let raw = r#"{
            "format": 1, "version": "1.6.0", "channel": "stable",
            "assets": {
                "windows-x64": {"bundle":"bundeck-v1.6.0-windows-x64.zip","url":"https://example/x.zip","sha256":"ab","size":1,"signature":null}
            }
        }"#;
        let m: UpdateManifest = serde_json::from_str(raw).unwrap();
        assert_eq!(m.version, "1.6.0");
        assert!(m.assets.contains_key("windows-x64"));
    }

    #[test]
    fn rejects_bundle_from_a_different_release_version() {
        let asset = TargetAsset {
            bundle: "bundeck-v1.6.0-windows-x64.zip".to_string(),
            url: "https://example/bundeck.zip".to_string(),
            sha256: "ab".to_string(),
            size: 1,
            signature: None,
        };
        assert!(validate_asset_version("1.7.0", "windows-x64", &asset).is_err());
        assert!(validate_asset_version(
            "1.6.0",
            "windows-x64",
            &TargetAsset {
                bundle: "bundeck-v1.6.0-windows-x64.zip".to_string(),
                ..asset
            }
        )
        .is_ok());
    }

    #[test]
    fn strip_top_level() {
        assert_eq!(
            strip_single_top_level(Path::new("bundeck-1.6.0/daemon")).unwrap(),
            PathBuf::from("daemon")
        );
        assert!(strip_single_top_level(Path::new("daemon")).is_none());
    }

    #[test]
    fn active_roundtrip_tmp() {
        let dir = std::env::temp_dir().join(format!("bundeck-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        assert!(active_version(&dir).is_none());
        write_active(&dir, "9.9.9").unwrap();
        assert_eq!(active_version(&dir).as_deref(), Some("9.9.9"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pending_update_is_persisted_only_for_a_complete_stage() {
        let dir = std::env::temp_dir().join(format!(
            "bundeck-pending-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let stage = versions_dir(&dir).join("9.9.9");
        std::fs::create_dir_all(stage.join("web-dist")).unwrap();
        for file in [
            daemon_file_name(),
            format!("bundeck-cli{}", exe_suffix()),
            format!("bundeck-launcher{}", exe_suffix()),
            format!("bundeck-updater{}", exe_suffix()),
        ] {
            std::fs::write(stage.join(file), b"test").unwrap();
        }
        std::fs::write(stage.join("web-dist").join("index.html"), b"<html/>").unwrap();

        assert!(mark_staged_update_pending(&dir, "9.9.9").is_ok());
        assert_eq!(pending_update_version_at(&dir).as_deref(), Some("9.9.9"));
        clear_pending_update(&dir, "9.9.9");
        assert!(pending_update_version_at(&dir).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pending_update_rejects_path_like_versions() {
        assert!(!valid_version_name("../1.2.3"));
        assert!(!valid_version_name("1..3"));
        assert!(valid_version_name("1.2.3"));
    }

    #[test]
    fn stage_validation_requires_every_runtime_component() {
        let dir = test_dir("stage-validation");
        let stage = create_complete_stage(&dir, "2.3.4");
        assert!(staged_update_is_complete(&dir, "2.3.4"));

        let missing_cli = stage.join(format!("bundeck-cli{}", exe_suffix()));
        std::fs::remove_file(&missing_cli).unwrap();
        assert!(!staged_update_is_complete(&dir, "2.3.4"));
        std::fs::write(&missing_cli, b"test").unwrap();

        std::fs::remove_file(stage.join("web-dist").join("index.html")).unwrap();
        assert!(!staged_update_is_complete(&dir, "2.3.4"));
        assert!(!staged_update_is_complete(&dir, "../2.3.4"));

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn pending_cleanup_only_removes_matching_inactive_stage() {
        let dir = test_dir("pending-cleanup");
        let active_stage = create_complete_stage(&dir, "1.0.0");
        let pending_stage = create_complete_stage(&dir, "2.0.0");
        write_active(&dir, "1.0.0").unwrap();
        write_pending_update(&dir, "2.0.0").unwrap();

        clear_pending_update(&dir, "1.0.0");
        assert_eq!(pending_update_version_at(&dir).as_deref(), Some("2.0.0"));
        assert!(pending_stage.exists());

        clear_pending_update(&dir, "2.0.0");
        assert!(!pending_update_path(&dir).exists());
        assert!(active_stage.is_dir());
        assert!(!pending_stage.exists());
        assert_eq!(active_version(&dir).as_deref(), Some("1.0.0"));

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn pending_cleanup_rejects_path_like_marker_versions() {
        let dir = test_dir("pending-path-safety");
        let outside_stage = dir.join("victim");
        std::fs::create_dir_all(&outside_stage).unwrap();
        std::fs::write(outside_stage.join("keep.txt"), b"keep").unwrap();
        std::fs::write(
            pending_update_path(&dir),
            serde_json::to_vec(&PendingUpdateDoc {
                version: "../victim".to_string(),
            })
            .unwrap(),
        )
        .unwrap();

        clear_pending_update(&dir, "../victim");

        assert!(outside_stage.join("keep.txt").is_file());
        assert!(pending_update_path(&dir).is_file());
        assert!(pending_update_version_at(&dir).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn bundle_extraction_rejects_parent_traversal() {
        let dir = test_dir("zip-path-safety");
        let zip_path = dir.join("unsafe.zip");
        {
            let file = std::fs::File::create(&zip_path).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let options: zip::write::FileOptions<'_, '_, ()> =
                zip::write::FileOptions::default();
            writer.start_file("../escaped.txt", options).unwrap();
            writer.write_all(b"outside").unwrap();
            writer.finish().unwrap();
        }
        let dest = dir.join("stage");
        std::fs::create_dir_all(&dest).unwrap();

        let error = extract_bundle(&zip_path, &dest).unwrap_err();

        assert!(error.contains("ruta insegura"));
        assert!(!dir.join("escaped.txt").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn apply_staged_rejects_path_like_version_before_touching_install() {
        let mut log = Vec::new();
        let result = apply_staged(&mut |line| log.push(line), "../outside");

        assert!(result.unwrap_err().contains("inválida"));
        assert!(log.is_empty());
    }

    #[test]
    fn active_flip_is_atomic_with_backup_and_no_tmp_left() {
        let root = BenchmarkTempDir::new("active-flip");
        write_active(root.path(), "1.2.3").unwrap();
        assert_eq!(active_version(root.path()).as_deref(), Some("1.2.3"));
        assert!(!root.path().join("active.json.tmp").exists());
        write_active(root.path(), "1.2.4").unwrap();
        assert_eq!(active_version(root.path()).as_deref(), Some("1.2.4"));
        // The previous valid one stays in .bak for recovery; .tmp never remains.
        let bak: ActiveDoc =
            serde_json::from_str(&std::fs::read_to_string(root.path().join("active.json.bak")).unwrap())
                .unwrap();
        assert_eq!(bak.version, "1.2.3");
        assert!(!root.path().join("active.json.tmp").exists());
    }

    #[test]
    fn legacy_flat_install_migrates_to_versioned_dir() {
        let root = BenchmarkTempDir::new("legacy-migrate");
        // Flat legacy install: loose exes + web-dist, no versions/.
        for name in [
            daemon_file_name(),
            format!("bundeck-cli{}", exe_suffix()),
        ] {
            std::fs::write(root.path().join(name), b"fake").unwrap();
        }
        std::fs::create_dir_all(root.path().join("web-dist")).unwrap();
        std::fs::write(root.path().join("web-dist").join("index.html"), b"<html/>").unwrap();

        migrate_legacy_at(root.path(), "1.30.0").unwrap();
        let dest = versions_dir(root.path()).join("1.30.0");
        assert!(dest.join(daemon_file_name()).is_file());
        assert!(dest.join("web-dist").join("index.html").is_file());
        assert_eq!(active_version(root.path()).as_deref(), Some("1.30.0"));
        // A second flip with another version never stomps the already-set active one.
        migrate_legacy_at(root.path(), "9.9.9").unwrap();
        assert_eq!(active_version(root.path()).as_deref(), Some("1.30.0"));

        // ensure_versioned_layout_at never touches versioned or empty roots.
        assert!(ensure_versioned_layout_at(root.path(), Some("9.9.9".to_string())).is_none());
        let empty = BenchmarkTempDir::new("legacy-empty");
        assert!(ensure_versioned_layout_at(empty.path(), Some("1.0.0".to_string())).is_none());
        assert!(!empty.path().join("active.json").exists());
        // An invalid or missing version never creates a layout on a real flat install.
        std::fs::write(empty.path().join(daemon_file_name()), b"fake").unwrap();
        assert!(ensure_versioned_layout_at(empty.path(), Some("../evil".to_string())).is_none());
        assert!(ensure_versioned_layout_at(empty.path(), None).is_none());
        assert!(!empty.path().join("active.json").exists());
        // With a valid version it does migrate the flat install to versions/<current>/.
        assert_eq!(
            ensure_versioned_layout_at(empty.path(), Some("1.31.0".to_string())).as_deref(),
            Some("1.31.0")
        );
        assert_eq!(active_version(empty.path()).as_deref(), Some("1.31.0"));
        assert!(versions_dir(empty.path()).join("1.31.0").join(daemon_file_name()).is_file());
    }

    #[test]
    fn versioned_exe_dir_resolves_to_install_root() {
        // `.../versions/<ver>/` → `...` (issue #6: double-clicking the versioned
        // launcher must not treat its folder as the root).
        let base = std::env::temp_dir().join("bundeck-root-case");
        assert_eq!(
            normalize_install_root(&base.join("versions").join("1.44.2")),
            base
        );
        // Flat, loose `versions/` or non-version name: unchanged.
        assert_eq!(normalize_install_root(&base), base);
        assert_eq!(
            normalize_install_root(&base.join("versions")),
            base.join("versions")
        );
        assert_eq!(
            normalize_install_root(&base.join("versions").join("latest")),
            base.join("versions").join("latest")
        );
        // `versions` uppercase (Windows FS is insensitive): normalizes too.
        assert_eq!(
            normalize_install_root(&base.join("Versions").join("1.44.2")),
            base
        );
    }

    #[test]
    fn no_remigra_cuando_el_launcher_ya_esta_en_versions() {
        // Issue #6 (related): running `versions/<ver>/bundeck-launcher`
        // directly nested `versions/<ver>/versions/<ver>/`.
        let root = BenchmarkTempDir::new("already-versioned");
        let stage = create_complete_stage(root.path(), "1.44.2");
        write_active(root.path(), "1.44.2").unwrap();
        // The launcher runs from the stage: nothing to migrate.
        assert!(ensure_versioned_layout_at(&stage, Some("1.44.2".to_string())).is_none());
        assert!(!stage.join("versions").exists(), "no debe anidar versions/");
        assert!(!stage.join("active.json").exists(), "no debe escribir active.json anidado");
        // And normalization points at the real root for the rest of startup.
        assert_eq!(normalize_install_root(&stage), root.path());
    }

    #[test]
    fn failed_health_check_restores_previous_active_stage() {
        let root = BenchmarkTempDir::new("apply-rollback");
        create_complete_stage(root.path(), "1.0.0");
        let failed_stage = create_complete_stage(root.path(), "2.0.0");
        write_active(root.path(), "1.0.0").unwrap();
        mark_staged_update_pending(root.path(), "2.0.0").unwrap();

        let mut attempts = Vec::new();
        let mut log = Vec::new();
        let mut launch_and_wait = |version: &str, _emit: &mut dyn FnMut(String)| {
            attempts.push(version.to_string());
            if version == "2.0.0" {
                Err("fake health-check failure".to_string())
            } else {
                Ok(())
            }
        };

        let error = activate_staged_and_verify(
            root.path(),
            "2.0.0",
            Some("1.0.0"),
            &mut |line| log.push(line),
            &mut launch_and_wait,
        )
        .unwrap_err();

        assert!(error.contains("restaurada 1.0.0"));
        assert_eq!(
            attempts,
            vec!["2.0.0".to_string(), "1.0.0".to_string()]
        );
        assert_eq!(active_version(root.path()).as_deref(), Some("1.0.0"));
        assert!(!pending_update_path(root.path()).exists());
        assert!(!failed_stage.exists());
        assert!(log.iter().any(|line| line.contains("revierto")));
    }

    #[test]
    fn activa_si_api_y_frontend_confirman_la_nueva_version() {
        let root = BenchmarkTempDir::new("apply-success");
        create_complete_stage(root.path(), "1.0.0");
        create_complete_stage(root.path(), "2.0.0");
        write_active(root.path(), "1.0.0").unwrap();
        mark_staged_update_pending(root.path(), "2.0.0").unwrap();

        let mut attempts = Vec::new();
        let mut log = Vec::new();
        // API OK + frontend OK (what the real closure returns when both
        // probes pass): activation is success, no rollback.
        let mut launch_and_wait = |version: &str, _emit: &mut dyn FnMut(String)| {
            attempts.push(version.to_string());
            Ok(())
        };

        activate_staged_and_verify(
            root.path(),
            "2.0.0",
            Some("1.0.0"),
            &mut |line| log.push(line),
            &mut launch_and_wait,
        )
        .expect("la activación verificada debe tener éxito");

        assert_eq!(attempts, vec!["2.0.0".to_string()]);
        assert_eq!(active_version(root.path()).as_deref(), Some("2.0.0"));
        assert!(!pending_update_path(root.path()).exists());
        assert!(versions_dir(root.path()).join("2.0.0").is_dir());
        assert!(log.iter().any(|line| line.contains("en línea")));
    }

    #[test]
    fn api_ok_con_frontend_roto_hace_rollback() {
        let root = BenchmarkTempDir::new("apply-frontend-rollback");
        create_complete_stage(root.path(), "1.0.0");
        let failed_stage = create_complete_stage(root.path(), "2.0.0");
        write_active(root.path(), "1.0.0").unwrap();
        mark_staged_update_pending(root.path(), "2.0.0").unwrap();

        let mut attempts = Vec::new();
        let mut log = Vec::new();
        // v1.44.2 regression: the API confirms but the embedded server does not serve the UI.
        // The real closure reports it so (see verify_frontend_after_api) and
        // activation must fail with rollback, never declare success.
        let mut launch_and_wait = |version: &str, _emit: &mut dyn FnMut(String)| {
            attempts.push(version.to_string());
            if version == "2.0.0" {
                Err("el frontend no sirve /index.html válido (sirve la página de diagnóstico (web-dist irresoluble), no la app)".to_string())
            } else {
                Ok(())
            }
        };

        let error = activate_staged_and_verify(
            root.path(),
            "2.0.0",
            Some("1.0.0"),
            &mut |line| log.push(line),
            &mut launch_and_wait,
        )
        .unwrap_err();

        assert!(error.contains("restaurada 1.0.0"), "rollback visible: {error}");
        assert_eq!(
            attempts,
            vec!["2.0.0".to_string(), "1.0.0".to_string()]
        );
        assert_eq!(active_version(root.path()).as_deref(), Some("1.0.0"));
        assert!(!pending_update_path(root.path()).exists());
        assert!(!failed_stage.exists());
        assert!(log.iter().any(|line| line.contains("revierto")));
    }

    #[test]
    fn download_failure_updates_progress_from_local_http_error() {
        use std::net::TcpListener;

        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 1024];
            let _ = stream.read(&mut request);
            stream
                .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 4\r\nConnection: close\r\n\r\nnope")
                .unwrap();
        });
        let progress = Arc::new(Mutex::new(UpdateProgress {
            done: true,
            staged_version: Some("1.2.3".to_string()),
            ..UpdateProgress::default()
        }));
        let check = UpdateCheck {
            current: "1.0.0".to_string(),
            latest: "9.8.7".to_string(),
            notes_url: String::new(),
            asset: TargetAsset {
                bundle: "local-test.zip".to_string(),
                url: format!("http://{address}/bundle.zip"),
                sha256: "00".repeat(32),
                size: 4,
                signature: None,
            },
            manifest_signed: false,
        };

        let result = download_and_stage(&check, &progress);
        server.join().unwrap();

        assert!(result.unwrap_err().contains("descarga fallida"));
        let progress = progress.lock().unwrap();
        assert!(!progress.done);
        assert!(progress.error.is_some());
        assert!(progress.stage.contains("Fallo de actualizacion"));
        assert!(progress.staged_version.is_none());
    }

    #[test]
    fn local_http_bundle_is_verified_extracted_and_staged_in_isolated_root() {
        use sha2::{Digest, Sha256};
        use std::io::{Cursor, Write};
        use std::net::TcpListener;

        let version = "8.7.6";
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut cursor);
            let options: zip::write::FileOptions<'_, '_, ()> =
                zip::write::FileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored);
            for (name, contents) in [
                (daemon_file_name(), b"fake daemon".as_slice()),
                (format!("bundeck-cli{}", exe_suffix()), b"fake cli".as_slice()),
                (
                    format!("bundeck-launcher{}", exe_suffix()),
                    b"fake launcher".as_slice(),
                ),
                (
                    format!("bundeck-updater{}", exe_suffix()),
                    b"fake updater".as_slice(),
                ),
                ("web-dist/index.html".to_string(), b"<html/>".as_slice()),
            ] {
                zip.start_file(name, options).unwrap();
                zip.write_all(contents).unwrap();
            }
            zip.finish().unwrap();
        }
        let bundle = cursor.into_inner();
        let bundle_size = bundle.len() as u64;
        let expected_sha256 = hex::encode(Sha256::digest(&bundle));
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 2048];
            let _ = stream.read(&mut request);
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bundle.len()
            )
            .unwrap();
            stream.write_all(&bundle).unwrap();
        });

        let root = BenchmarkTempDir::new("download-stage");
        let progress = Arc::new(Mutex::new(UpdateProgress::default()));
        let check = UpdateCheck {
            current: "8.7.5".to_string(),
            latest: version.to_string(),
            notes_url: String::new(),
            asset: TargetAsset {
                bundle: format!("bundeck-v{version}-{}.zip", current_target()),
                url: format!("http://{address}/bundle.zip"),
                sha256: expected_sha256,
                size: bundle_size,
                signature: None,
            },
            manifest_signed: false,
        };

        let stage = download_and_stage_at(&check, &progress, root.path()).unwrap();
        server.join().unwrap();

        assert_eq!(stage, versions_dir(root.path()).join(version));
        assert!(staged_update_is_complete(root.path(), version));
        assert_eq!(pending_update_version_at(root.path()).as_deref(), Some(version));
        assert!(stage.join("web-dist").join("index.html").is_file());
        let progress = progress.lock().unwrap();
        assert!(progress.done);
        assert!(progress.error.is_none());
        assert_eq!(progress.staged_version.as_deref(), Some(version));
        drop(progress);

        let temp_zip = std::env::temp_dir().join(format!(
            "bundeck-{version}-{}-{}.zip",
            current_target(),
            std::process::id()
        ));
        assert!(!temp_zip.exists(), "downloaded archive should be cleaned up");
    }

    #[test]
    fn permission_error_recommends_user_install() {
        let root = PathBuf::from(r"C:\Program Files\BunDeck");
        let e = std::io::Error::from_raw_os_error(5);
        let msg = friendly_fs_error(&root, "preparar carpeta de versiones", e);
        assert!(msg.contains("perfil de usuario"), " debe sugerir instalación por usuario: {msg}");
        assert!(msg.contains("Program Files"), " debe mostrar la ruta: {msg}");
    }

    #[test]
    fn sha256_ok_and_mismatch() {
        let dir = std::env::temp_dir().join(format!("bundeck-sha-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let f = dir.join("a.bin");
        std::fs::write(&f, b"hola").unwrap();
        // sha256("hola")
        let expect = {
            use sha2::{Digest, Sha256};
            hex::encode(Sha256::digest(b"hola"))
        };
        assert!(verify_sha256(&f, &expect).is_ok());
        assert!(verify_sha256(&f, &"00".repeat(32)).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn download_failure_records_error_without_marking_success() {
        let progress = Arc::new(Mutex::new(UpdateProgress {
            done: true,
            staged_version: Some("1.2.3".to_string()),
            ..UpdateProgress::default()
        }));

        record_download_failure(&progress, "leer red: conexión interrumpida");

        let progress = progress.lock().unwrap();
        assert!(!progress.done);
        assert_eq!(
            progress.error.as_deref(),
            Some("leer red: conexión interrumpida")
        );
        assert!(progress.stage.contains("conexión interrumpida"));
        assert!(progress.staged_version.is_none());
    }

    #[test]
    fn signature_roundtrip_fixed_seed() {
        use ed25519_dalek::{Signer, SigningKey};
        let seed = [7u8; 32];
        let sk = SigningKey::from_bytes(&seed);
        let pub_hex = hex::encode(sk.verifying_key().to_bytes());
        let sha = "ab".repeat(32);
        let msg = format!("1.6.0|linux-x64|{sha}");
        let sig_hex = hex::encode(sk.sign(msg.as_bytes()).to_bytes());
        assert!(verify_signature_with_pubkey(
            "1.6.0",
            "linux-x64",
            &sha,
            &sig_hex,
            &pub_hex,
        )
        .is_ok());
        // Another message does not validate with the same signature.
        assert!(verify_signature_with_pubkey(
            "9.9.9",
            "linux-x64",
            &sha,
            &sig_hex,
            &pub_hex,
        )
        .is_err());
    }

    #[test]
    fn signature_verifies_nodejs_signed_vector() {
        // Vector generated with node:crypto (the real signer of
        // scripts/build-update-manifest.mjs): the ed25519 signature is standard
        // (RFC 8032), so dalek 3 must verify it with no double encoding.
        // random seed -> pubkey derived with createPublicKey.
        let pub_hex = "0d83ccf6c6ec10c1ff1887a0b32b7d68149c626e47eb70ff3c23aa0264f8af24";
        let sha = "ab".repeat(32);
        let sig_hex = "70bf14ff0325800359fbb4bcde91ba0ebaea62d2fb91ca119249171c769d71351b7db050d0a2d34bb9a57a6eda7568fe36fd8e7c225242e49379178051f11308";
        assert!(verify_signature_with_pubkey("1.99.0", "windows-x64", &sha, sig_hex, pub_hex).is_ok());
        // Tampered message: must be rejected.
        assert!(verify_signature_with_pubkey("1.99.1", "windows-x64", &sha, sig_hex, pub_hex).is_err());
    }

    #[test]
    fn extract_bundle_roundtrip() {
        let dir = std::env::temp_dir().join(format!("bundeck-zip-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let zip_path = dir.join("b.zip");
        {
            let f = std::fs::File::create(&zip_path).unwrap();
            let mut w = zip::ZipWriter::new(f);
            let opts: zip::write::FileOptions<'_, '_, ()> =
                zip::write::FileOptions::default();
            w.start_file("bundeck-daemon", opts).unwrap();
            use std::io::Write;
            w.write_all(b"fake").unwrap();
            w.start_file("bundeck-virtual-deck", opts).unwrap();
            w.write_all(b"fake-vd").unwrap();
            w.start_file("web-dist/index.html", opts).unwrap();
            w.write_all(b"<html></html>").unwrap();
            w.finish().unwrap();
        }
        let dest = dir.join("out");
        std::fs::create_dir_all(&dest).unwrap();
        extract_bundle(&zip_path, &dest).unwrap();
        assert!(dest.join("bundeck-daemon").is_file());
        assert!(dest.join("bundeck-virtual-deck").is_file());
        assert!(dest.join("web-dist").join("index.html").is_file());
        // Unix: extraction creates 0644; the staging permission pass
        // must mark the supervised binaries executable (review F3).
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            set_executable_permissions(&dest).unwrap();
            for name in ["bundeck-daemon", "bundeck-virtual-deck"] {
                let mode = std::fs::metadata(dest.join(name)).unwrap().permissions().mode();
                assert!(mode & 0o111 != 0, "{name} must be executable after staging, got mode {mode:o}");
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "opt-in throughput benchmark; run with --release -- --ignored --nocapture"]
    fn benchmark_sha256_verification_throughput() {
        use sha2::{Digest, Sha256};
        use std::io::Write;
        use std::time::Instant;

        const CHUNK_BYTES: usize = 1024 * 1024;
        const CHUNK_COUNT: usize = 128;
        let total_bytes = (CHUNK_BYTES * CHUNK_COUNT) as u64;
        let temp = BenchmarkTempDir::new("benchmark-sha256");
        let file_path = temp.path().join("sha256-throughput.bin");
        let mut file = std::fs::File::create(&file_path).expect("create SHA-256 fixture");
        let mut chunk = vec![0u8; CHUNK_BYTES];
        for (index, byte) in chunk.iter_mut().enumerate() {
            *byte = (index.wrapping_mul(31).wrapping_add(17) & 0xff) as u8;
        }

        let mut digest = Sha256::new();
        for _ in 0..CHUNK_COUNT {
            file.write_all(&chunk).expect("write SHA-256 fixture");
            digest.update(&chunk);
        }
        file.sync_all().expect("flush SHA-256 fixture");
        drop(file);
        let expected = hex::encode(digest.finalize());

        let started = Instant::now();
        verify_sha256(&file_path, &expected).expect("verify generated SHA-256 fixture");
        let elapsed = started.elapsed();
        let mebibytes = total_bytes as f64 / (1024.0 * 1024.0);
        let throughput = mebibytes / elapsed.as_secs_f64();

        println!(
            "benchmark_sha256_verification_throughput: {mebibytes:.1} MiB verified in {:.3}s ({throughput:.1} MiB/s, warm filesystem cache)",
            elapsed.as_secs_f64()
        );
    }

    #[test]
    #[ignore = "opt-in throughput benchmark; run with --release -- --ignored --nocapture"]
    fn benchmark_zip_extraction_throughput() {
        use std::io::Write;
        use std::time::Instant;

        const FILE_COUNT: usize = 32;
        const FILE_BYTES: usize = 4 * 1024 * 1024;
        let total_uncompressed_bytes = (FILE_COUNT * FILE_BYTES) as u64;
        let temp = BenchmarkTempDir::new("benchmark-zip-extraction");
        let zip_path = temp.path().join("extraction-throughput.zip");
        let payload: Vec<u8> = (0..FILE_BYTES)
            .map(|index| (index.wrapping_mul(31).wrapping_add(17) & 0xff) as u8)
            .collect();

        {
            let file = std::fs::File::create(&zip_path).expect("create ZIP fixture");
            let mut writer = zip::ZipWriter::new(file);
            let options: zip::write::FileOptions<'_, '_, ()> =
                zip::write::FileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored);
            for index in 0..FILE_COUNT {
                writer
                    .start_file(
                        format!("bundeck-v0.0.0/web-dist/assets/chunk-{index:02}.bin"),
                        options,
                    )
                    .expect("start ZIP fixture entry");
                writer
                    .write_all(&payload)
                    .expect("write ZIP fixture entry");
            }
            let file = writer.finish().expect("finish ZIP fixture");
            file.sync_all().expect("flush ZIP fixture");
        }

        let archive_bytes = std::fs::metadata(&zip_path)
            .expect("stat ZIP fixture")
            .len();
        let destination = temp.path().join("extracted");
        std::fs::create_dir_all(&destination).expect("create extraction destination");

        let started = Instant::now();
        extract_bundle(&zip_path, &destination).expect("extract generated ZIP fixture");
        let elapsed = started.elapsed();

        let extracted_bytes: u64 = (0..FILE_COUNT)
            .map(|index| {
                let path = destination
                    .join("web-dist")
                    .join("assets")
                    .join(format!("chunk-{index:02}.bin"));
                std::fs::metadata(path)
                    .expect("stat extracted fixture entry")
                    .len()
            })
            .sum();
        assert_eq!(extracted_bytes, total_uncompressed_bytes);

        let seconds = elapsed.as_secs_f64();
        let archive_mib = archive_bytes as f64 / (1024.0 * 1024.0);
        let extracted_mib = extracted_bytes as f64 / (1024.0 * 1024.0);
        println!(
            "benchmark_zip_extraction_throughput: {FILE_COUNT} stored entries, {archive_mib:.1} MiB archive, {extracted_mib:.1} MiB extracted in {seconds:.3}s ({:.1} MiB/s uncompressed, warm filesystem cache)",
            extracted_mib / seconds
        );
    }

    #[test]
    fn stable_shim_syncs_versioned_daemon_and_resolves_stable() {
        let root = BenchmarkTempDir::new("stable-shim");
        // No active version: no stable shim to sync, resolve falls to None.
        assert!(!ensure_stable_daemon_synced(root.path()));
        assert!(resolve_daemon_exe_at(root.path()).is_none());

        // Stage 1.0.0 + active: sync creates the shim with the same content.
        let stage = versions_dir(root.path()).join("1.0.0");
        std::fs::create_dir_all(&stage).unwrap();
        std::fs::write(stage.join(daemon_file_name()), b"daemon-1.0.0").unwrap();
        write_active(root.path(), "1.0.0").unwrap();
        assert!(ensure_stable_daemon_synced(root.path()));
        let stable = stable_daemon_path(root.path());
        assert!(stable.is_file());
        assert_eq!(std::fs::read(&stable).unwrap(), b"daemon-1.0.0");
        assert_eq!(resolve_daemon_exe_at(root.path()).unwrap(), stable);

        // Stage 2.0.0 + flip: the stable shim updates to the new content.
        let stage2 = versions_dir(root.path()).join("2.0.0");
        std::fs::create_dir_all(&stage2).unwrap();
        std::fs::write(stage2.join(daemon_file_name()), b"daemon-2.0.0").unwrap();
        write_active(root.path(), "2.0.0").unwrap();
        sync_stable_daemon(root.path(), "2.0.0").unwrap();
        assert_eq!(std::fs::read(&stable).unwrap(), b"daemon-2.0.0");
        assert_eq!(resolve_daemon_exe_at(root.path()).unwrap(), stable);

        // An invalid version never touches the FS.
        assert!(sync_stable_daemon(root.path(), "../evil").is_err());
    }

    /// Testable variant of `resolve_daemon_exe` with an injected root
    /// (the real one reads the process's `install_root()`).
    fn resolve_daemon_exe_at(root: &Path) -> Option<PathBuf> {
        let stable = stable_daemon_path(root);
        if stable.is_file() {
            return Some(stable);
        }
        if let Some(v) = active_version_or_recover(root) {
            let c = versions_dir(root).join(&v).join(daemon_file_name());
            if c.is_file() {
                return Some(c);
            }
        }
        legacy_daemon_next_to_launcher(root)
    }
}
