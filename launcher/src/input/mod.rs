//! Common types of the `bundeck-input` helper.
//!
//! `bundeck-input` captures keyboards/numpads per device and talks to the
//! daemon over NDJSON on stdio (see `input_main.rs`). This module defines:
//!
//! - [`Backend`]: trait each OS implements (`list`/`grab`/`release`/`poll`).
//! - [`DeviceInfo`], [`KeyEvent`], [`PermInfo`]: protocol types.
//! - [`stable_id`]: stable `vid:pid:(serial or path hash)` id.
//! - [`create_backend`]: per-OS `cfg` factory (mock only in tests or as a
//!   fallback when the real backend is unavailable).

#[cfg(test)]
pub mod backend_mock;
#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub mod backend_stub;
// Shared pure logic; only the Windows backend uses it in non-test builds.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod correlate;
pub mod keys;
/// Friendly names + mouse-vs-keyboard classification (pure, multi-OS).
pub mod naming;
pub mod proto;

#[cfg(target_os = "linux")]
pub mod backend_linux;
#[cfg(target_os = "macos")]
pub mod backend_macos;
#[cfg(target_os = "windows")]
pub mod backend_windows;

use std::time::{SystemTime, UNIX_EPOCH};

/// NDJSON protocol version. FROZEN: the daemon is built against it.
pub const PROTO_VERSION: &str = "0.1.0";

/// Helper name in the `hello` message.
pub const HELPER_NAME: &str = "bundeck-input";

/// Physical device transport (contract values).
/// (`Pt24g` is not detectable from evdev/Raw Input/IOKit: 2.4 GHz
/// dongles show up as USB; kept for protocol compatibility.)
#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(dead_code)]
pub enum Transport {
    Usb,
    Bluetooth,
    Pt24g,
    Unknown,
}

impl Transport {
    pub fn as_str(&self) -> &'static str {
        match self {
            Transport::Usb => "usb",
            Transport::Bluetooth => "bt",
            Transport::Pt24g => "pt24g",
            Transport::Unknown => "unknown",
        }
    }
}

/// A keyboard/numpad visible to the daemon.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceInfo {
    /// Stable `vid:pid:(serial or path hash)` id. Opaque to the daemon:
    /// it is handed back as-is in `grab`/`release`.
    pub id: String,
    pub vid: u16,
    pub pid: u16,
    pub serial: Option<String>,
    pub name: String,
    pub path: String,
    pub transport: Transport,
    /// Input capabilities; always contains at least `"keyboard"`.
    pub usages: Vec<String>,
    /// The helper NEVER marks a primary: always `false` (no auto-marking of
    /// "first in the list"). The field is kept for protocol
    /// compatibility; the daemon forwards it as-is.
    pub is_primary: bool,
    /// USB parent-composite friendly name (may match `name`).
    /// `None` where the OS does not expose it (Linux/macOS).
    pub parent_name: Option<String>,
    /// MI_xx interface number from the path (`MI_00` → 0). `None` when not applicable.
    pub mi: Option<u32>,
    /// `true` when the same composite also exposes a mouse collection
    /// (a mouse's macro buttons hang on MI≥01 of a keyboard HID).
    pub has_mouse_sibling: bool,
}

/// A key event already attributed to a device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyEvent {
    pub dev: String,
    pub vid: u16,
    pub pid: u16,
    /// Full HID keyboard usage ID (page 0x07 << 16 | id), e.g.
    /// Numpad1 = `0x070059`.
    pub usage: u32,
    /// Canonical code (`Numpad1`, `F13`, `Escape`, …).
    pub code: String,
    pub down: bool,
    /// Epoch in milliseconds.
    pub ts: u64,
}

/// State of an OS permission needed to capture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PermInfo {
    /// `input-monitoring` (macOS) | `evdev-open` (Linux) | `hook` (Windows).
    pub area: String,
    /// `granted` | `denied` | `unknown`.
    pub status: String,
    pub hint: String,
}

/// Capture backend. Must be infallible: when the OS will not allow capture
/// (permission denied, no devices), it stays alive returning an empty
/// list and/or `perm` events; it never dies.
pub trait Backend: Send {
    /// Enumerates keyboards. Never panics; on error returns `vec![]`.
    fn list(&mut self) -> Vec<DeviceInfo>;
    /// Subscribes a device. `swallow=true` asks to swallow the key (block
    /// it from reaching other apps). Returns `false` for an unknown id or
    /// when the grab is impossible.
    ///
    /// `usages`: allowlist of HID usages (page-0x07 ids) to swallow.
    /// - `None` = legacy: swallow everything when `swallow=true`.
    /// - `Some(list)` = swallow ONLY those usages (empty = swallow nothing).
    /// `key` events are ALWAYS emitted; only the blocking changes.
    fn grab(&mut self, dev: &str, swallow: bool, usages: Option<Vec<u32>>) -> bool;
    fn release(&mut self, dev: &str);
    fn release_all(&mut self);
    /// Drains pending events (non-blocking).
    fn poll(&mut self) -> Vec<KeyEvent>;
    /// Usually the OS permissions (input-monitoring, evdev-open, hook).
    /// Empty by default.
    fn perm_probe(&mut self) -> Vec<PermInfo> {
        Vec::new()
    }

    /// Pumps the main-thread message queue (Windows: the `WH_KEYBOARD_LL`
    /// hook runs on the thread that installed it and that thread must
    /// dispatch messages or input hangs). No-op elsewhere.
    fn pump_messages(&mut self) {}

    /// Swallow decision shared by all backends.
    /// - `swallow=false` → never swallows.
    /// - `swallow=true` + `None` (legacy) → swallows every mapped key.
    /// - `swallow=true` + `Some(set)` → swallows only when `hid ∈ set`
    ///   (empty = swallow nothing).
    /// `hid` is the page-0x07 HID id (e.g. 0x59 = Numpad1), the same one
    /// that travels in the `grab` command's `usages` and forms `usage_full`.
    /// Default `false` (stub / backends without swallow). Tests use it
    /// to verify the decision without touching the OS.
    #[allow(dead_code)]
    fn should_swallow(&self, dev: &str, hid: u32) -> bool {
        let _ = (dev, hid);
        false
    }
}

/// Pure selective-decision function (testable on all 3 OSes).
/// See [`Backend::should_swallow`] for the semantics.
pub fn selective_swallow(
    swallow: bool,
    allowlist: Option<&std::collections::HashSet<u32>>,
    hid: u32,
) -> bool {
    if !swallow {
        return false;
    }
    match allowlist {
        None => true,
        Some(set) => set.contains(&hid),
    }
}

/// Normalizes the command's `usages` to a `HashSet` (`None` = legacy).
pub fn normalize_usages(usages: Option<Vec<u32>>) -> Option<std::collections::HashSet<u32>> {
    usages.map(|v| v.into_iter().collect())
}

/// Per-OS factory. If the real backend cannot even be built, returns
/// the empty mock (the helper stays alive and the daemon sees an empty list).
pub fn create_backend() -> Box<dyn Backend> {
    #[cfg(target_os = "linux")]
    {
        return Box::new(backend_linux::LinuxBackend::new());
    }
    #[cfg(target_os = "windows")]
    {
        return Box::new(backend_windows::WindowsBackend::new());
    }
    #[cfg(target_os = "macos")]
    {
        return Box::new(backend_macos::MacosBackend::new());
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        return Box::new(backend_stub::StubBackend::new());
    }
}

/// Current epoch in milliseconds (for `ts` and `pong`).
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Stable `vid:pid:(serial or path hash)` id.
///
/// - `vid`/`pid` as 4 lowercase hex digits (USB convention).
/// - A non-empty serial is used as-is; otherwise a 64-bit FNV-1a hash
///   of the path (8 hex). FNV avoids a dependency just for this.
pub fn stable_id(vid: u16, pid: u16, serial: Option<&str>, path: &str) -> String {
    let suffix = match serial {
        Some(s) if !s.trim().is_empty() => s.trim().to_string(),
        _ => format!("{:08x}", fnv1a64(path)),
    };
    format!("{vid:04x}:{pid:04x}:{suffix}")
}

fn fnv1a64(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Cheap fingerprint of a device list to detect changes
/// (connect/disconnect) without deep comparison.
pub fn devices_fingerprint(devs: &[DeviceInfo]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for d in devs {
        for b in d.id.bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        h ^= 0xff;
    }
    h
}

/// Permission entries to emit: those in `cur` missing from `prev` (new or
/// with changed state/hint). Value comparison; the daemon keeps the
/// already-seen ones, so the delta suffices.
pub fn perm_diff(prev: &[PermInfo], cur: &[PermInfo]) -> Vec<PermInfo> {
    cur.iter()
        .filter(|p| !prev.contains(p))
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn stable_id_prefers_serial() {
        assert_eq!(
            stable_id(0x046d, 0xc52b, Some("ABC123"), "/dev/input/event5"),
            "046d:c52b:ABC123"
        );
    }

    #[test]
    fn stable_id_hashes_path_when_no_serial() {
        let a = stable_id(0x1234, 0x5678, None, "/dev/input/event3");
        let b = stable_id(0x1234, 0x5678, Some(""), "/dev/input/event3");
        let c = stable_id(0x1234, 0x5678, None, "/dev/input/event4");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.starts_with("1234:5678:"));
    }

    #[test]
    fn fingerprint_changes_on_hotplug() {
        let d = DeviceInfo {
            id: "046d:c52b:x".into(),
            vid: 0x046d,
            pid: 0xc52b,
            serial: None,
            name: "k".into(),
            path: "p".into(),
            transport: Transport::Usb,
            usages: vec!["keyboard".into()],
            is_primary: false,
            parent_name: None,
            mi: None,
            has_mouse_sibling: false,
        };
        let e1 = vec![d.clone()];
        let e2 = vec![d.clone(), d.clone()];
        assert_ne!(devices_fingerprint(&e1), devices_fingerprint(&e2));
        assert_eq!(devices_fingerprint(&e1), devices_fingerprint(&e1));
    }

    #[test]
    fn selective_swallow_semantics() {
        // swallow=false never swallows, neither legacy nor allowlisted.
        assert!(!selective_swallow(false, None, 0x59));
        let set: HashSet<u32> = [0x59].into_iter().collect();
        assert!(!selective_swallow(false, Some(&set), 0x59));
        // Legacy (None): swallows everything.
        assert!(selective_swallow(true, None, 0x59));
        assert!(selective_swallow(true, None, 0x04));
        // Allowlist: only the listed ones; empty = nothing.
        assert!(selective_swallow(true, Some(&set), 0x59));
        assert!(!selective_swallow(true, Some(&set), 0x5A));
        let empty: HashSet<u32> = HashSet::new();
        assert!(!selective_swallow(true, Some(&empty), 0x59));
        // Normalization: None = legacy, Some(vec) = set.
        assert!(normalize_usages(None).is_none());
        assert_eq!(
            normalize_usages(Some(vec![89, 90])).unwrap(),
            [89u32, 90u32].into_iter().collect::<HashSet<u32>>()
        );
        assert!(normalize_usages(Some(vec![])).unwrap().is_empty());
    }

    #[test]
    fn perm_diff_emits_only_new_or_changed() {
        let granted = PermInfo {
            area: "hook".into(),
            status: "granted".into(),
            hint: "a".into(),
        };
        let denied = PermInfo {
            area: "hook".into(),
            status: "denied".into(),
            hint: "b".into(),
        };
        // Empty → everything is new.
        assert_eq!(perm_diff(&[], &[granted.clone()]), vec![granted.clone()]);
        // Unchanged → nothing.
        assert!(perm_diff(&[granted.clone()], &[granted.clone()]).is_empty());
        // State change → emit the new one.
        assert_eq!(perm_diff(&[granted.clone()], &[denied.clone()]), vec![denied.clone()]);
    }
}
