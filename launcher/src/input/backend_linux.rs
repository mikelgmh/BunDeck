//! Backend Linux: `evdev` sobre `/dev/input/event*` + reemisión por `uinput`.
//!
//! - Enumeración: abre cada `/dev/input/event*`, se queda con los que tienen
//!   capacidad `EV_KEY` de teclado (alguna tecla de [`crate::input::keys`]).
//! - Atribución por dispositivo: cada `event*` es ya un dispositivo (VID/PID
//!   por `input_id`, nombre, `unique_name` como serial si existe).
//! - Grab exclusivo con `EVIOCGRAB` (`Device::grab`); `swallow=false` lee
//!   compartido sin grab.
//! - **Tragado selectivo**: `EVIOCGRAB` es todo o nada a nivel kernel: si el
//!   grab lleva `usages` (allowlist), el helper sigue haciendo grab exclusivo
//!   pero REEMITE por un teclado virtual `uinput` toda tecla no listada (y
//!   toda tecla no mapeada) para que llegue intacta al resto de apps. Solo lo
//!   listado se traga. Replay fiel: mismo `value` (down=1/up=0/repetición=2)
//!   y `SYN_REPORT` por evento; los modificadores no listados también se
//!   reemiten, así que los combos (Shift+X) siguen funcionando. Sin `usages`
//!   = legacy (traga todo). Los eventos `key` al daemon se emiten SIEMPRE
//!   (listados o no; la repetición `value=2` no se emite al daemon, como
//!   antes, pero SÍ se reemite al SO).
//! - **Sin `uinput`**: fail-open. Si el dispositivo virtual no se pudo crear
//!   (sin permiso en `/dev/uinput`), el grab selectivo NO hace `EVIOCGRAB`
//!   (lee compartido y no traga nada) antes que dejar teclas muertas, y se
//!   emite `perm area:"uinput" status:"denied"` con el hint. El daemon puede
//!   degradar a modo monitor.
//! - `poll` no bloquea: `poll(2)` con timeout 0 sobre el fd y solo entonces
//!   `fetch_events` + drenado.
//! - Sin permiso de lectura en `/dev/input`: lista vacía + `perm`
//!   `evdev-open=denied`; el helper sigue vivo.
//!
//! Permisos (mismo grupo que evdev, sin admin ni drivers):
//! el usuario debe poder leer `/dev/input/event*` Y escribir `/dev/uinput`.
//! Regla udev típica (una sola cubre ambos en la mayoría de distros):
//! ```text
//! # /etc/udev/rules.d/99-bundeck-input.rules
//! KERNEL=="event*", SUBSYSTEM=="input", GROUP="input", MODE="0640"
//! KERNEL=="uinput", GROUP="input", MODE="0660"
//! ```
//! y añadir al usuario al grupo `input` (`usermod -aG input $USER` +
//! reiniciar sesión). En sistemas con `systemd-logind` suele bastar
//! `TAG+="uaccess"` en lugar del grupo.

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
    // NOLINT: poll(2) con timeout 0; error => "no legible" (no bloquea jamás).
    let r = unsafe { poll(&mut pfd as *mut PollFd, 1, 0) };
    r > 0 && (pfd.revents & POLLIN) != 0
}

/// Reemisión de teclas no tragadas al SO (teclado virtual `uinput`).
/// En tests se inyecta un falso que no toca `/dev/uinput`.
trait Reemitter: Send {
    /// Reemite un evento EV_KEY fiel (`value`: 0=up, 1=down, 2=repetición).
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
        // Capacidad para todas las teclas que podamos reemitir: todo EV_KEY
        // 1..=255 (cubre EVDEV_MAP + modificadores/flechas que el daemon no
        // ve pero el SO necesita para combos).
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
    /// `None` = legacy (tragar todo); `Some(set)` = solo esos HIDs.
    allowlist: Option<HashSet<u32>>,
    /// `true` = EVIOCGRAB activo (exclusivo); `false` = lectura compartida
    /// (fail-open cuando uinput no está disponible).
    exclusive: bool,
}

impl Grabbed {
    fn wants(&self, hid: u32) -> bool {
        selective_swallow(self.swallow, self.allowlist.as_ref(), hid)
    }
}

pub struct LinuxBackend {
    grabbed: HashMap<String, Grabbed>,
    /// Resultado del último sondeo de acceso (para `perm_probe`).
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
        // El id contiene el path hasheado, no el path: hay que re-enumerar y
        // comparar ids (estable porque el hash del path no cambia).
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

/// ¿Es un teclado (o numpad) según sus capacidades `EV_KEY`?
fn is_keyboard(dev: &evdev::Device) -> bool {
    use evdev::EvdevEnum as _;
    let Some(keys) = dev.supported_keys() else {
        return false;
    };
    // Basta con que anuncie teclas del contrato (o Enter/Espacio de un
    // teclado genérico). Ratones puros no anuncian ninguna de estas.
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

/// ¿Parece un ratón (para marcar `has_mouse_sibling` en sus hermanos de
/// teclado del mismo vid:pid)? Botones de ratón o ejes relativos.
/// Best-effort: solo se usa dentro de `enumerate` (con el `Device` abierto).
fn is_mouse_candidate(dev: &evdev::Device) -> bool {
    if let Some(keys) = dev.supported_keys() {
        // BTN_LEFT (0x110) == antiguo BTN_MOUSE: cubre LEFT/RIGHT/MIDDLE.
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

/// Marca `has_mouse_sibling` en los teclados cuyo vid:pid aparece entre los
/// candidatos de ratón. Puro (testeable con fixtures, sin HW).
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
    // Ratones candidatos primero (mismo vid:pid que un teclado = sibling).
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
                // EVIOCGNAME ya da el nombre real en Linux.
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
                    // Linux no expone padre compuesto/MI por evdev.
                    parent_name: None,
                    mi: None,
                    // Se rellena abajo con los candidatos de ratón.
                    has_mouse_sibling: false,
                });
                // `dev` se cierra aquí; el grab reabre por path.
            }
            Err(e) => {
                if err.is_none() {
                    err = Some(format!("no se puede abrir {}: {e}", p.display()));
                }
            }
        }
    }
    apply_mouse_siblings(&mut out, &mouse_vidpids);
    // Sin marca de primario: el helper no auto-marca (siempre `false`).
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
            // Actualiza el filtro en caliente (el daemon re-grabea con la
            // allowlist nueva sin soltar el fd).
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
                // Legacy: tragar todo → grab exclusivo o fallo.
                if device.grab().is_err() {
                    return false;
                }
                exclusive = true;
            } else if self.uinput.available() {
                // Selectivo con replay: grab exclusivo + reemisión.
                if device.grab().is_err() {
                    return false;
                }
                exclusive = true;
            } else {
                // Fail-open: sin uinput NO se hace grab (leer compartido y
                // no tragar nada) antes que dejar teclas muertas.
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
            let _ = g.device.ungrab(); // EVIOCGRAB se libera al cerrar de todos modos.
        }
    }

    fn release_all(&mut self) {
        for (_, mut g) in self.grabbed.drain() {
            let _ = g.device.ungrab();
        }
    }

    fn poll(&mut self) -> Vec<KeyEvent> {
        let mut out = Vec::new();
        // Reemisiones pendientes al SO (fuera del préstamo de `grabbed`).
        let mut replay: Vec<(u16, i32)> = Vec::new();
        for g in self.grabbed.values_mut() {
            if !fd_readable(g.device.as_raw_fd()) {
                continue;
            }
            let events = match g.device.fetch_events() {
                Ok(it) => it,
                Err(_) => continue, // dispositivo desconectado: lo verá el rescan.
            };
            for ev in events {
                let evdev::InputEventKind::Key(_) = ev.kind() else {
                    continue;
                };
                let code = ev.code();
                let value = ev.value();
                // Evento al daemon: solo teclas mapeadas y down/up.
                // (La repetición value=2 no se emite al daemon —como antes—
                // pero SÍ se reemite al SO si no está tragada.)
                if let Some((canon, hid)) = evdev_to_canonical(code) {
                    let down = match value {
                        1 => true,
                        0 => false,
                        _ => {
                            // Repetición de tecla mapeada: solo replay.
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
                    // ¿Tragar o reemitir?
                    if g.exclusive && g.swallow && g.allowlist.is_some() {
                        if !selective_swallow(true, g.allowlist.as_ref(), hid) {
                            replay.push((code, value));
                        }
                    }
                } else {
                    // No mapeada: con grab exclusivo el kernel la retiene;
                    // hay que reemitirla para no dejarla muerta (salvo legacy,
                    // que por contrato traga todo).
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

    /// Falso que no toca `/dev/uinput`: solo registra lo reemitido.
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
        // Sin uinput (fail-open): exclusive=false → should_swallow false.
        let b = LinuxBackend::with_reemitter(Box::new(FakeReemitter {
            avail: false,
            ..Default::default()
        }));
        assert!(!b.uinput.available());
        // La decisión pura vive en `selective_swallow` (testeada en mod.rs);
        // aquí solo se verifica el cableado del trait con allowlist vacía.
        assert!(!selective_swallow(true, Some(&HashSet::new()), 0x59));
        assert!(selective_swallow(true, None, 0x59));
        let _ = b;
    }

    #[test]
    fn grabbed_wants_respects_allowlist_without_device() {
        // `Grabbed::wants` es pura (no toca el fd): se verifica la semántica
        // vía `selective_swallow` con los mismos argumentos que usa el poll.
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
        // Solo el G203 comparte compuesto con un ratón.
        apply_mouse_siblings(&mut devs, &[(0x046d, 0xc092)]);
        assert!(devs[0].has_mouse_sibling);
        assert!(!devs[1].has_mouse_sibling);
        // Sin candidatos: todo false.
        apply_mouse_siblings(&mut devs, &[]);
        assert!(!devs[0].has_mouse_sibling);
        assert!(!devs[1].has_mouse_sibling);
    }
}
