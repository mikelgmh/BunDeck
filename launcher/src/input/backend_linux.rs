//! Linux backend: `evdev` over `/dev/input/event*` + replay via `uinput`.
//!
//! - Enumeration: opens each `/dev/input/event*`, keeps those with
//!   `EV_KEY` keyboard capability (any key of [`crate::input::keys`]).
//! - Per-device attribution: each `event*` is already a device (VID/PID
//!   from `input_id`, name, `unique_name` as serial when present).
//! - Exclusive grab with `EVIOCGRAB` (`Device::grab`); `swallow=false` reads
//!   shared, no grab.
//! - **Selective swallowing**: `EVIOCGRAB` is all-or-nothing at kernel level: if the
//!   grab carries `usages` (allowlist), the helper still grabs exclusively
//!   but REPLAYS through a virtual `uinput` keyboard every unlisted key (and
//!   every unmapped key) so it reaches the other apps intact. Only the
//!   listed ones are swallowed. Faithful replay: same `value` (down=1/up=0/repeat=2)
//!   and `SYN_REPORT` per event; unlisted modifiers are also
//!   replayed, so combos (Shift+X) keep working. Without `usages`
//!   = legacy (swallow everything). `key` events to the daemon are ALWAYS emitted
//!   (listed or not; `value=2` repeat is not emitted to the daemon, as
//!   before, but IS replayed to the OS).
//! - **Without `uinput`**: fail-open. If the virtual device could not be created
//!   (no permission on `/dev/uinput`), the selective grab does NOT `EVIOCGRAB`
//!   (reads shared and swallows nothing) rather than leave dead keys, and
//!   emits `perm area:"uinput" status:"denied"` with the hint. The daemon can
//!   degrade to monitor mode.
//! - `poll` never blocks: `poll(2)` with timeout 0 on the fd and only then
//!   `fetch_events` + drain.
//! - Without read permission on `/dev/input`: empty list + `perm`
//!   `evdev-open=denied`; the helper stays alive.
//!
//! Permissions (same group as evdev, no admin or drivers):
//! the user must be able to read `/dev/input/event*` AND write `/dev/uinput`.
//! Typical udev rule (a single one covers both on most distros):
//! ```text
//! # /etc/udev/rules.d/99-bundeck-input.rules
//! KERNEL=="event*", SUBSYSTEM=="input", GROUP="input", MODE="0640"
//! KERNEL=="uinput", GROUP="input", MODE="0660"
//! ```
//! and add the user to the `input` group (`usermod -aG input $USER` +
//! re-login). On systems with `systemd-logind` it usually suffices to
//! use `TAG+="uaccess"` instead of the group.

use std::collections::{HashMap, HashSet};
use std::os::unix::io::AsRawFd;

use super::{
    Backend, DeviceInfo, KeyEvent, PermInfo, Transport, normalize_usages, now_ms,
    selective_swallow, stable_id,
};
use crate::input::keys::{EVDEV_MAP, evdev_to_canonical, usage_full};

const INPUT_DIR: &str = "/dev/input";

#[repr(C)]
struct PollFd {
    fd: i32,
    events: i16,
    revents: i16,
}
const POLLIN: i16 = 0x1;

unsafe extern "C" {
    fn poll(fds: *mut PollFd, nfds: u64, timeout: i32) -> i32;
}

fn fd_readable(fd: i32) -> bool {
    let mut pfd = PollFd {
        fd,
        events: POLLIN,
        revents: 0,
    };
    // NOLINT: poll(2) with timeout 0; error => "unreadable" (never blocks).
    let r = unsafe { poll(&mut pfd as *mut PollFd, 1, 0) };
    r > 0 && (pfd.revents & POLLIN) != 0
}

/// Replay of unswallowed keys to the OS (virtual `uinput` keyboard).
/// In tests a fake that never touches `/dev/uinput` is injected.
trait Reemitter: Send {
    /// Replays a faithful EV_KEY event (`value`: 0=up, 1=down, 2=repeat).
    fn emit_key(&mut self, code: u16, value: i32);
    fn available(&self) -> bool;
    fn error(&self) -> Option<String> {
        None
    }
}

struct UinputReemitter {
    dev: Option<evdev::uinput::VirtualDevice>,
    err: Option<String>,
}

impl UinputReemitter {
    fn new() -> Self {
        match Self::create() {
            Ok(dev) => {
                eprintln!("[bundeck-input] uinput virtual listo (replay selectivo)");
                Self { dev: Some(dev), err: None }
            }
            Err(e) => {
                let msg = format!("sin uinput ({e}): el tragado selectivo queda desactivado (fail-open)");
                eprintln!("[bundeck-input] {msg}");
                Self { dev: None, err: Some(msg) }
            }
        }
    }

    fn create() -> std::io::Result<evdev::uinput::VirtualDevice> {
        // Capability for every key we may replay: all of EV_KEY
        // 1..=255 (covers EVDEV_MAP + modifiers/arrows the daemon does not
        // see but the OS needs for combos).
        let mut keys = evdev::AttributeSet::<evdev::Key>::new();
        for i in 1..=255u16 {
            keys.insert(evdev::Key::new(i));
        }
        evdev::uinput::VirtualDeviceBuilder::new()?
            .name(&"bundeck-input-replay")
            .input_id(evdev::InputId::new(evdev::BusType::BUS_VIRTUAL, 0xBDEC, 0x0001, 1))
            .with_keys(&keys)?
            .build()
    }
}

impl Reemitter for UinputReemitter {
    fn emit_key(&mut self, code: u16, value: i32) {
        let Some(dev) = self.dev.as_mut() else {
            return;
        };
        let ev = evdev::InputEvent::new(evdev::EventType::KEY, code, value);
        if dev.emit(&[ev]).is_err() {
            eprintln!("[bundeck-input] uinput emit falló (code={code} value={value})");
        }
    }

    fn available(&self) -> bool {
        self.dev.is_some()
    }

    fn error(&self) -> Option<String> {
        self.err.clone()
    }
}

struct Grabbed {
    device: evdev::Device,
    id: String,
    vid: u16,
    pid: u16,
    swallow: bool,
    /// `None` = legacy (swallow everything); `Some(set)` = only those HIDs.
    allowlist: Option<HashSet<u32>>,
    /// `true` = EVIOCGRAB active (exclusive); `false` = shared read
    /// (fail-open when uinput is unavailable).
    exclusive: bool,
}

impl Grabbed {
    fn wants(&self, hid: u32) -> bool {
        selective_swallow(self.swallow, self.allowlist.as_ref(), hid)
    }
}

pub struct LinuxBackend {
    grabbed: HashMap<String, Grabbed>,
    /// Result of the last access probe (for `perm_probe`).
    last_open_error: Option<String>,
    uinput: Box<dyn Reemitter>,
}

impl LinuxBackend {
    pub fn new() -> Self {
        Self::with_reemitter(Box::new(UinputReemitter::new()))
    }

    fn with_reemitter(uinput: Box<dyn Reemitter>) -> Self {
        Self {
            grabbed: HashMap::new(),
            last_open_error: None,
            uinput,
        }
    }

    fn path_for_id(&mut self, dev: &str) -> Option<String> {
        // The id contains the hashed path, not the path: re-enumerate and
        // compare ids (stable because the path hash does not change).
        self.list()
            .into_iter()
            .find(|d| d.id == dev)
            .map(|d| d.path)
    }
}

impl Default for LinuxBackend {
    fn default() -> Self {
        Self::new()
    }
}

/// Is it a keyboard (or numpad) per its `EV_KEY` capabilities?
fn is_keyboard(dev: &evdev::Device) -> bool {
    use evdev::EvdevEnum as _;
    let Some(keys) = dev.supported_keys() else {
        return false;
    };
    // Any contract key suffices (or the Enter/Space of a generic
    // keyboard). Pure mice announce none of these.
    EVDEV_MAP
        .iter()
        .any(|(code, _, _)| keys.contains(evdev::Key::from_index(*code as usize)))
}

fn transport_of(dev: &evdev::Device) -> Transport {
    let bt = dev.input_id().bus_type();
    if bt == evdev::BusType::BUS_USB {
        Transport::Usb
    } else if bt == evdev::BusType::BUS_BLUETOOTH {
        Transport::Bluetooth
    } else {
        Transport::Unknown
    }
}

/// Does it look like a mouse (to mark `has_mouse_sibling` on its
/// same-vid:pid keyboard siblings)? Mouse buttons or relative axes.
/// Best-effort: only used inside `enumerate` (with the `Device` open).
fn is_mouse_candidate(dev: &evdev::Device) -> bool {
    if let Some(keys) = dev.supported_keys() {
        // BTN_LEFT (0x110) == the old BTN_MOUSE: covers LEFT/RIGHT/MIDDLE.
        if keys.contains(evdev::Key::BTN_LEFT)
            || keys.contains(evdev::Key::BTN_RIGHT)
            || keys.contains(evdev::Key::BTN_MIDDLE)
        {
            return true;
        }
    }
    if let Some(rel) = dev.supported_relative_axes() {
        if rel.contains(evdev::RelativeAxisType::REL_X)
            || rel.contains(evdev::RelativeAxisType::REL_Y)
        {
            return true;
        }
    }
    false
}

/// Marks `has_mouse_sibling` on keyboards whose vid:pid appears among
/// the mouse candidates. Pure (testable with fixtures, no HW).
pub fn apply_mouse_siblings(devs: &mut [DeviceInfo], mouse_vidpids: &[(u16, u16)]) {
    use std::collections::HashSet;
    let set: HashSet<(u16, u16)> = mouse_vidpids.iter().copied().collect();
    for d in devs.iter_mut() {
        d.has_mouse_sibling = set.contains(&(d.vid, d.pid));
    }
}

fn enumerate() -> (Vec<DeviceInfo>, Option<String>) {
    let mut out = Vec::new();
    let mut err: Option<String> = None;
    let rd = match std::fs::read_dir(INPUT_DIR) {
        Ok(rd) => rd,
        Err(e) => return (out, Some(format!("no se puede leer {INPUT_DIR}: {e}"))),
    };
    let mut paths: Vec<_> = rd
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("event"))
        })
        .collect();
    paths.sort();
    // Mouse candidates first (same vid:pid as a keyboard = sibling).
    let mut mouse_vidpids: Vec<(u16, u16)> = Vec::new();
    for p in &paths {
        let Ok(dev) = evdev::Device::open(p) else {
            continue;
        };
        if is_keyboard(&dev) {
            continue;
        }
        if is_mouse_candidate(&dev) {
            let iid = dev.input_id();
            mouse_vidpids.push((iid.vendor(), iid.product()));
        }
    }
    for p in paths {
        match evdev::Device::open(&p) {
            Ok(dev) => {
                if !is_keyboard(&dev) {
                    continue;
                }
                let iid = dev.input_id();
                let serial = dev.unique_name().and_then(|s| {
                    let s = s.trim();
                    if s.is_empty() {
                        None
                    } else {
                        Some(s.to_string())
                    }
                });
                let path_s = p.to_string_lossy().into_owned();
                // EVIOCGNAME already gives the real name on Linux.
                let name = dev.name().unwrap_or("Linux keyboard").to_string();
                out.push(DeviceInfo {
                    id: stable_id(iid.vendor(), iid.product(), serial.as_deref(), &path_s),
                    vid: iid.vendor(),
                    pid: iid.product(),
                    serial,
                    name,
                    path: path_s,
                    transport: transport_of(&dev),
                    usages: vec!["keyboard".to_string()],
                    is_primary: false,
                    // Linux does not expose composite parent/MI via evdev.
                    parent_name: None,
                    mi: None,
                    // Filled below with the mouse candidates.
                    has_mouse_sibling: false,
                });
                // `dev` closes here; the grab reopens by path.
            }
            Err(e) => {
                if err.is_none() {
                    err = Some(format!("no se puede abrir {}: {e}", p.display()));
                }
            }
        }
    }
    apply_mouse_siblings(&mut out, &mouse_vidpids);
    // No primary mark: the helper never auto-marks (always `false`).
    (out, err)
}

impl Backend for LinuxBackend {
    fn list(&mut self) -> Vec<DeviceInfo> {
        let (devs, err) = enumerate();
        self.last_open_error = err;
        devs
    }

    fn grab(&mut self, dev: &str, swallow: bool, usages: Option<Vec<u32>>) -> bool {
        let allowlist = normalize_usages(usages);
        let selective = allowlist.is_some();
        if self.grabbed.contains_key(dev) {
            // Updates the filter at runtime (the daemon re-grabs with the
            // new allowlist without releasing the fd).
            let need_exclusive = swallow && (!selective || self.uinput.available());
            if let Some(g) = self.grabbed.get_mut(dev) {
                g.swallow = swallow;
                g.allowlist = allowlist;
                if need_exclusive && !g.exclusive {
                    if g.device.grab().is_err() {
                        return false;
                    }
                    g.exclusive = true;
                } else if !need_exclusive && g.exclusive {
                    let _ = g.device.ungrab();
                    g.exclusive = false;
                }
            }
            return true;
        }
        let Some(path) = self.path_for_id(dev) else {
            return false;
        };
        let mut device = match evdev::Device::open(&path) {
            Ok(d) => d,
            Err(_) => return false,
        };
        let mut exclusive = false;
        if swallow {
            if !selective {
                // Legacy: swallow everything → exclusive grab or failure.
                if device.grab().is_err() {
                    return false;
                }
                exclusive = true;
            } else if self.uinput.available() {
                // Selective with replay: exclusive grab + replay.
                if device.grab().is_err() {
                    return false;
                }
                exclusive = true;
            } else {
                // Fail-open: without uinput there is NO grab (read shared and
                // swallow nothing) rather than leave dead keys.
                eprintln!(
                    "[bundeck-input] grab {dev}: sin uinput, lectura compartida sin bloqueo (fail-open)"
                );
                exclusive = false;
            }
        }
        let info = self.list().into_iter().find(|d| d.id == dev);
        let (vid, pid) = info.map(|d| (d.vid, d.pid)).unwrap_or((0, 0));
        self.grabbed.insert(
            dev.to_string(),
            Grabbed {
                device,
                id: dev.to_string(),
                vid,
                pid,
                swallow,
                allowlist,
                exclusive,
            },
        );
        true
    }

    fn release(&mut self, dev: &str) {
        if let Some(mut g) = self.grabbed.remove(dev) {
            let _ = g.device.ungrab(); // EVIOCGRAB is released on close anyway.
        }
    }

    fn release_all(&mut self) {
        for (_, mut g) in self.grabbed.drain() {
            let _ = g.device.ungrab();
        }
    }

    fn poll(&mut self) -> Vec<KeyEvent> {
        let mut out = Vec::new();
        // Pending replays to the OS (outside the `grabbed` borrow).
        let mut replay: Vec<(u16, i32)> = Vec::new();
        for g in self.grabbed.values_mut() {
            if !fd_readable(g.device.as_raw_fd()) {
                continue;
            }
            let events = match g.device.fetch_events() {
                Ok(it) => it,
                Err(_) => continue, // device disconnected: the rescan will see it.
            };
            for ev in events {
                let evdev::InputEventKind::Key(_) = ev.kind() else {
                    continue;
                };
                let code = ev.code();
                let value = ev.value();
                // Event to the daemon: mapped keys and down/up only.
                // (value=2 repeat is not emitted to the daemon — as before —
                // but IS replayed to the OS when not swallowed.)
                if let Some((canon, hid)) = evdev_to_canonical(code) {
                    let down = match value {
                        1 => true,
                        0 => false,
                        _ => {
                            // Mapped-key repeat: replay only.
                            if g.exclusive
                                && g.swallow
                                && !selective_swallow(true, g.allowlist.as_ref(), hid)
                                && g.allowlist.is_some()
                            {
                                replay.push((code, value));
                            }
                            continue;
                        }
                    };
                    out.push(KeyEvent {
                        dev: g.id.clone(),
                        vid: g.vid,
                        pid: g.pid,
                        usage: usage_full(hid),
                        code: canon.to_string(),
                        down,
                        ts: now_ms(),
                    });
                    // Swallow or replay?
                    if g.exclusive && g.swallow && g.allowlist.is_some() {
                        if !selective_swallow(true, g.allowlist.as_ref(), hid) {
                            replay.push((code, value));
                        }
                    }
                } else {
                    // Unmapped: with an exclusive grab the kernel holds it;
                    // it must be replayed so it does not die (except legacy,
                    // which by contract swallows everything).
                    if g.exclusive && g.swallow && g.allowlist.is_some() {
                        replay.push((code, value));
                    }
                }
            }
        }
        for (code, value) in replay {
            self.uinput.emit_key(code, value);
        }
        out
    }

    fn should_swallow(&self, dev: &str, hid: u32) -> bool {
        self.grabbed
            .get(dev)
            .is_some_and(|g| g.exclusive && g.wants(hid))
    }

    fn perm_probe(&mut self) -> Vec<PermInfo> {
        let mut out = Vec::new();
        if let Some(e) = &self.last_open_error {
            out.push(PermInfo {
                area: "evdev-open".to_string(),
                status: "denied".to_string(),
                hint: format!(
                    "{e}. Añade tu usuario al grupo `input` o concede lectura a /dev/input/event*"
                ),
            });
        }
        if let Some(e) = self.uinput.error() {
            out.push(PermInfo {
                area: "uinput".to_string(),
                status: "denied".to_string(),
                hint: format!(
                    "{e}. Mismo grupo que evdev: crea /etc/udev/rules.d/99-bundeck-input.rules con \
                     `KERNEL==\"uinput\", GROUP=\"input\", MODE=\"0660\"` (o TAG+=\"uaccess\"), \
                     añade al usuario a `input` y reinicia sesión."
                ),
            });
        }
        out
    }
}

impl Drop for LinuxBackend {
    fn drop(&mut self) {
        self.release_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fake that never touches `/dev/uinput`: only records replays.
    #[derive(Default)]
    struct FakeReemitter {
        pub emitted: Vec<(u16, i32)>,
        pub avail: bool,
    }

    impl Reemitter for FakeReemitter {
        fn emit_key(&mut self, code: u16, value: i32) {
            self.emitted.push((code, value));
        }
        fn available(&self) -> bool {
            self.avail
        }
    }

    #[test]
    fn selective_swallow_decision_is_pure() {
        // Without uinput (fail-open): exclusive=false → should_swallow false.
        let b = LinuxBackend::with_reemitter(Box::new(FakeReemitter {
            avail: false,
            ..Default::default()
        }));
        assert!(!b.uinput.available());
        // The pure decision lives in `selective_swallow` (tested in mod.rs);
        // here only the trait wiring is verified, with an empty allowlist.
        assert!(!selective_swallow(true, Some(&HashSet::new()), 0x59));
        assert!(selective_swallow(true, None, 0x59));
        let _ = b;
    }

    #[test]
    fn grabbed_wants_respects_allowlist_without_device() {
        // `Grabbed::wants` is pure (never touches the fd): the semantics are verified
        // via `selective_swallow` with the same arguments the poll uses.
        let allow: HashSet<u32> = [0x59u32].into_iter().collect();
        assert!(selective_swallow(true, Some(&allow), 0x59));
        assert!(!selective_swallow(true, Some(&allow), 0x5A));
        assert!(!selective_swallow(false, Some(&allow), 0x59));
        assert!(selective_swallow(true, None, 0x5A));
    }

    #[test]
    fn mouse_sibling_marks_same_vidpid_keyboards() {
        use super::super::{DeviceInfo, Transport};
        let mut devs = vec![
            DeviceInfo {
                id: "046d:c092:x".into(),
                vid: 0x046d,
                pid: 0xc092,
                serial: None,
                name: "G203 LIGHTSYNC".into(),
                path: "p0".into(),
                transport: Transport::Usb,
                usages: vec!["keyboard".into()],
                is_primary: false,
                parent_name: Some("G203 LIGHTSYNC".into()),
                mi: Some(1),
                has_mouse_sibling: false,
            },
            DeviceInfo {
                id: "1532:024e:y".into(),
                vid: 0x1532,
                pid: 0x024e,
                serial: None,
                name: "Razer BlackWidow".into(),
                path: "p1".into(),
                transport: Transport::Usb,
                usages: vec!["keyboard".into()],
                is_primary: false,
                parent_name: Some("Razer BlackWidow".into()),
                mi: Some(0),
                has_mouse_sibling: false,
            },
        ];
        // Only the G203 shares a composite with a mouse.
        apply_mouse_siblings(&mut devs, &[(0x046d, 0xc092)]);
        assert!(devs[0].has_mouse_sibling);
        assert!(!devs[1].has_mouse_sibling);
        // No candidates: everything false.
        apply_mouse_siblings(&mut devs, &[]);
        assert!(!devs[0].has_mouse_sibling);
        assert!(!devs[1].has_mouse_sibling);
    }
}
