//! Backend simulado: para tests y como reserva si el backend real del SO no
//! está disponible (el helper sigue vivo con lista vacía en vez de morir).
//!
//! Soporta la allowlist selectiva del contrato (`grab` con `usages`):
//! los eventos `key` se emiten SIEMPRE (listados o no); `should_swallow`
//! decide el bloqueo. En tests sin SO esto sustituye al hook/tap/uinput.

use std::collections::{HashMap, HashSet, VecDeque};

use super::{Backend, DeviceInfo, KeyEvent, PermInfo, Transport, normalize_usages, selective_swallow, stable_id};

/// Un backend en memoria. Los tests inyectan dispositivos y teclas.
#[derive(Debug, Default)]
pub struct MockBackend {
    devices: Vec<MockDevice>,
    grabbed: HashMap<String, GrabState>,
    pending: VecDeque<KeyEvent>,
    perms: Vec<PermInfo>,
    /// Si es `true`, `grab` siempre falla (simula permiso denegado).
    pub fail_grab: bool,
}

/// Estado de grab por dispositivo (swallow + allowlist selectiva).
#[derive(Debug, Clone, Default)]
struct GrabState {
    swallow: bool,
    /// `None` = legacy (tragar todo); `Some(set)` = solo esos HIDs.
    allowlist: Option<HashSet<u32>>,
}

#[derive(Debug, Clone)]
pub struct MockDevice {
    pub vid: u16,
    pub pid: u16,
    pub serial: Option<String>,
    pub name: String,
    pub path: String,
    pub transport: Transport,
    pub parent_name: Option<String>,
    pub mi: Option<u32>,
    pub has_mouse_sibling: bool,
}

impl MockDevice {
    pub fn keyboard(path: &str) -> Self {
        Self {
            vid: 0x046d,
            pid: 0xc52b,
            serial: None,
            name: "Mock Keyboard".into(),
            path: path.into(),
            transport: Transport::Usb,
            parent_name: None,
            mi: None,
            has_mouse_sibling: false,
        }
    }
}

impl MockBackend {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_devices(devs: Vec<MockDevice>) -> Self {
        Self {
            devices: devs,
            ..Self::default()
        }
    }

    pub fn with_perm(mut self, area: &str, status: &str, hint: &str) -> Self {
        self.perms.push(PermInfo {
            area: area.into(),
            status: status.into(),
            hint: hint.into(),
        });
        self
    }

    fn to_info(d: &MockDevice) -> DeviceInfo {
        DeviceInfo {
            id: stable_id(d.vid, d.pid, d.serial.as_deref(), &d.path),
            vid: d.vid,
            pid: d.pid,
            serial: d.serial.clone(),
            name: d.name.clone(),
            path: d.path.clone(),
            transport: d.transport.clone(),
            usages: vec!["keyboard".into()],
            // Sin auto-marcado: el helper no marca primario (siempre `false`).
            is_primary: false,
            parent_name: d.parent_name.clone(),
            mi: d.mi,
            has_mouse_sibling: d.has_mouse_sibling,
        }
    }

    pub fn device_id(&self, idx: usize) -> String {
        let d = &self.devices[idx];
        stable_id(d.vid, d.pid, d.serial.as_deref(), &d.path)
    }

    /// Inyecta una tecla como si viniera del dispositivo `idx`.
    /// Sin efecto si ese dispositivo no está en `grab`.
    /// Los eventos se emiten SIEMPRE (listados o no); devuelve si se
    /// habría tragado (bloqueado) según la allowlist.
    pub fn inject_key(&mut self, idx: usize, usage: u32, code: &str, down: bool, ts: u64) -> bool {
        let id = self.device_id(idx);
        let Some(state) = self.grabbed.get(&id) else {
            return false;
        };
        // `usage` aquí es el full (`0x070059`); la allowlist guarda HID ids
        // (página 0x07). Compara el byte bajo de 16 bits… no: el id es
        // `usage & 0xFFFF` (p.ej. 0x070059 → 0x59 = 89).
        let hid = usage & 0xFFFF;
        let swallowed = selective_swallow(state.swallow, state.allowlist.as_ref(), hid);
        let d = &self.devices[idx];
        self.pending.push_back(KeyEvent {
            dev: id,
            vid: d.vid,
            pid: d.pid,
            usage,
            code: code.into(),
            down,
            ts,
        });
        swallowed
    }

    pub fn is_grabbed(&self, id: &str) -> bool {
        self.grabbed.contains_key(id)
    }

    /// ¿Se tragaría `hid` (HID id, p.ej. 0x59) en este dispositivo?
    /// `false` si no hay grab o la allowlist no lo incluye.
    pub fn swallowed_for(&self, id: &str, hid: u32) -> bool {
        match self.grabbed.get(id) {
            Some(st) => selective_swallow(st.swallow, st.allowlist.as_ref(), hid),
            None => false,
        }
    }

    pub fn grabbed_ids(&self) -> HashSet<String> {
        self.grabbed.keys().cloned().collect()
    }
}

impl Backend for MockBackend {
    fn list(&mut self) -> Vec<DeviceInfo> {
        self.devices.iter().map(Self::to_info).collect()
    }

    fn grab(&mut self, dev: &str, swallow: bool, usages: Option<Vec<u32>>) -> bool {
        if self.fail_grab {
            return false;
        }
        let known = self.list().iter().any(|d| d.id == dev);
        if !known {
            return false;
        }
        self.grabbed.insert(
            dev.to_string(),
            GrabState {
                swallow,
                allowlist: normalize_usages(usages),
            },
        );
        true
    }

    fn release(&mut self, dev: &str) {
        self.grabbed.remove(dev);
    }

    fn release_all(&mut self) {
        self.grabbed.clear();
    }

    fn poll(&mut self) -> Vec<KeyEvent> {
        self.pending.drain(..).collect()
    }

    fn perm_probe(&mut self) -> Vec<PermInfo> {
        self.perms.clone()
    }

    fn should_swallow(&self, dev: &str, hid: u32) -> bool {
        self.swallowed_for(dev, hid)
    }
}

#[cfg(test)]
mod tests {
    use super::super::keys::{hid_for_code, usage_full};
    use super::*;

    fn two_keyboards() -> MockBackend {
        MockBackend::with_devices(vec![
            MockDevice {
                path: "/dev/input/event1".into(),
                serial: Some("SER1".into()),
                ..MockDevice::keyboard("/dev/input/event1")
            },
            MockDevice {
                path: "/dev/input/event2".into(),
                serial: None,
                ..MockDevice::keyboard("/dev/input/event2")
            },
        ])
    }

    #[test]
    fn end_to_end_list_grab_key_release() {
        let mut b = two_keyboards();
        // list: dos dispositivos, NINGUNO primario (lo decide el daemon).
        let devs = b.list();
        assert_eq!(devs.len(), 2);
        assert!(devs.iter().all(|d| !d.is_primary));
        assert!(devs.iter().all(|d| d.usages == vec!["keyboard"]));

        let id0 = b.device_id(0);
        let id1 = b.device_id(1);
        assert_ne!(id0, id1);

        // grab del primero con swallow (legacy: sin allowlist).
        assert!(b.grab(&id0, true, None));
        assert!(b.is_grabbed(&id0));
        // grab de id desconocido falla.
        assert!(!b.grab("ffff:ffff:zzz", true, None));

        // tecla en el grabado → poll la devuelve; en el no grabado se ignora.
        b.inject_key(0, usage_full(hid_for_code("Numpad1").unwrap()), "Numpad1", true, 7);
        b.inject_key(1, usage_full(0x59), "Numpad1", true, 8);
        let evs = b.poll();
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0].dev, id0);
        assert_eq!(evs[0].code, "Numpad1");
        assert_eq!(evs[0].usage, usage_full(0x59));
        assert!(evs[0].down);

        // release: ya no emite.
        b.release(&id0);
        assert!(!b.is_grabbed(&id0));
        b.inject_key(0, usage_full(0x59), "Numpad1", true, 9);
        assert!(b.poll().is_empty());

        // release_all limpia todo.
        assert!(b.grab(&id0, false, None));
        assert!(b.grab(&id1, false, None));
        b.release_all();
        assert!(b.grabbed_ids().is_empty());
    }

    #[test]
    fn empty_backend_stays_alive() {
        let mut b = MockBackend::new().with_perm(
            "evdev-open",
            "denied",
            "sin permiso de lectura en /dev/input",
        );
        assert!(b.list().is_empty());
        assert!(!b.grab("x", true, None));
        assert!(b.poll().is_empty());
        assert_eq!(b.perm_probe().len(), 1);
    }

    #[test]
    fn selective_allowlist_only_swallows_listed() {
        let mut b = two_keyboards();
        let id0 = b.device_id(0);
        // grab con allowlist [89] (Numpad1): solo esa se traga.
        assert!(b.grab(&id0, true, Some(vec![0x59])));
        assert!(b.swallowed_for(&id0, 0x59));
        assert!(!b.swallowed_for(&id0, 0x5A));
        assert!(b.should_swallow(&id0, 0x59));
        assert!(!b.should_swallow(&id0, 0x5A));

        // e2e mock: listada se traga, no listada pasa, AMBAS se emiten.
        let s1 = b.inject_key(0, usage_full(0x59), "Numpad1", true, 10);
        let s2 = b.inject_key(0, usage_full(0x5A), "Numpad2", true, 11);
        assert!(s1, "Numpad1 listada debe tragarse");
        assert!(!s2, "Numpad2 no listada debe pasar");
        let evs = b.poll();
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0].code, "Numpad1");
        assert_eq!(evs[1].code, "Numpad2");
    }

    #[test]
    fn empty_allowlist_swallows_nothing_but_still_emits() {
        let mut b = two_keyboards();
        let id0 = b.device_id(0);
        assert!(b.grab(&id0, true, Some(vec![])));
        assert!(!b.swallowed_for(&id0, 0x59));
        let s = b.inject_key(0, usage_full(0x59), "Numpad1", true, 12);
        assert!(!s);
        assert_eq!(b.poll().len(), 1);
    }

    #[test]
    fn legacy_without_usages_swallows_all() {
        let mut b = two_keyboards();
        let id0 = b.device_id(0);
        assert!(b.grab(&id0, true, None));
        assert!(b.swallowed_for(&id0, 0x59));
        assert!(b.swallowed_for(&id0, 0x04)); // cualquiera, legacy
        assert!(b.inject_key(0, usage_full(0x59), "Numpad1", true, 13));
        assert_eq!(b.poll().len(), 1);
        // swallow=false jamás traga aunque haya allowlist.
        assert!(b.grab(&id0, false, Some(vec![0x59])));
        assert!(!b.swallowed_for(&id0, 0x59));
    }
}
