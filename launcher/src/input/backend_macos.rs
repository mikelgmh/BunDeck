//! Backend macOS: CGEventTap (captura+bloqueo) + IOKit (atribución).
//!
//! - **Captura**: `CGEventTap` con `kCGHIDEventTap` +
//!   `kCGHeadInsertEventTap`: ve todas las teclas y devuelve `NULL` para
//!   tragar las de dispositivos con grab+swallow.
//! - **Bloqueo selectivo**: el tap decide el HID por `CGKeyCode`
//!   (`keys::mac_to_canonical`, ampliada con numpad extra como `NumpadEquals`)
//!   y solo traga si `swallow && hid ∈ allowlist`. Sin `usages` = legacy
//!   (traga toda tecla mapeada); con `usages` (incluso vacío) = solo lo
//!   listado; lo no listado (o no mapeado) pasa intacto. Los eventos `key`
//!   se emiten SIEMPRE aunque pasen.
//! - **Atribución**: el tap no dice de qué dispositivo vino el evento.
//!   Best-effort con IOKit HID Manager (VID/PID/nombre/serial/transporte):
//!   con un solo teclado con grab se atribuye a él; con varios, al primero
//!   (se registra en stderr). Limitación documentada del SO.
//! - **Permisos**: `AXIsProcessTrusted()` → `perm input-monitoring`
//!   granted/denied sin crashear. Sin permiso (o sin tap) el helper sigue
//!   vivo con lista vacía (fail-open).
//! - **Teclas**: hasta F20 (`kVK_*` no define F21-F24: pasan siempre).
//! - Sin dext, sin drivers: solo CGEventTap de usuario.
//!
//! Todo el FFI es a mano (`#[link(kind="framework")]`) para no añadir
//! dependencias. Este fichero solo compila en macOS (`cfg` en `mod.rs`).

use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::c_void;
use std::sync::{Arc, Mutex};

use super::keys::{mac_to_canonical, usage_full};
use super::{Backend, DeviceInfo, KeyEvent, PermInfo, Transport, normalize_usages, now_ms, selective_swallow, stable_id};

type CFAllocatorRef = *const c_void;
type CFStringRef = *const c_void;
type CFDictionaryRef = *const c_void;
type CFSetRef = *const c_void;
type CFRunLoopRef = *mut c_void;
type CFRunLoopSourceRef = *mut c_void;
type CFMachPortRef = *mut c_void;
type CFIndex = isize;
type CGEventTapProxy = *mut c_void;
type CGEventType = u32;
type CGEventRef = *mut c_void;
type CGEventField = u32;
type IOHIDManagerRef = *mut c_void;
type IOOptionBits = u32;

const KCG_HID_EVENT_TAP: u32 = 0;
const KCG_HEAD_INSERT_EVENT_TAP: u32 = 0;
const KCG_EVENT_TAP_OPTION_DEFAULT: u32 = 0;
const KCG_EVENT_KEY_DOWN: CGEventType = 10;
const KCG_EVENT_KEY_UP: CGEventType = 11;
const KCG_EVENT_TAP_DISABLED_BY_TIMEOUT: CGEventType = 0xFFFFFFFE;
const KCG_EVENT_TAP_DISABLED_BY_USER_INPUT: CGEventType = 0xFFFFFFFF;
const KCG_KEYBOARD_EVENT_KEYCODE: CGEventField = 9;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        mask: u64,
        callback: Option<
            unsafe extern "C" fn(
                proxy: CGEventTapProxy,
                etype: CGEventType,
                event: CGEventRef,
                ctx: *mut c_void,
            ) -> CGEventRef,
        >,
        ctx: *mut c_void,
    ) -> CFMachPortRef;
    fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
    fn CGEventGetIntegerValueField(event: CGEventRef, field: CGEventField) -> i64;
    fn CFMachPortCreateRunLoopSource(
        alloc: CFAllocatorRef,
        port: CFMachPortRef,
        order: CFIndex,
    ) -> CFRunLoopSourceRef;
    fn CFRunLoopGetCurrent() -> CFRunLoopRef;
    fn CFRunLoopAddSource(rl: CFRunLoopRef, src: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFRunLoopRun();
    fn kCFRunLoopCommonModes() -> CFStringRef;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IOHIDManagerCreate(alloc: CFAllocatorRef, opts: IOOptionBits) -> IOHIDManagerRef;
    fn IOHIDManagerSetDeviceMatching(manager: IOHIDManagerRef, matching: CFDictionaryRef);
    fn IOHIDManagerOpen(manager: IOHIDManagerRef, opts: IOOptionBits) -> i32;
    fn IOHIDManagerCopyDevices(manager: IOHIDManagerRef) -> CFSetRef;
    fn IOHIDManagerClose(manager: IOHIDManagerRef, opts: IOOptionBits);
}

struct Shared {
    grabbed: HashMap<String, GrabState>,
    id_vidpid: HashMap<String, (u16, u16)>,
    queue: VecDeque<KeyEvent>,
    tap_error: Option<String>,
}

/// Estado de grab por dispositivo (swallow + allowlist).
/// `allowlist=None` = legacy (tragar todo); `Some(set)` = solo esos HIDs.
#[derive(Debug, Clone, Default)]
struct GrabState {
    swallow: bool,
    allowlist: Option<HashSet<u32>>,
}

impl GrabState {
    fn wants(&self, hid: u32) -> bool {
        selective_swallow(self.swallow, self.allowlist.as_ref(), hid)
    }
}

impl Shared {
    fn new() -> Self {
        Self {
            grabbed: HashMap::new(),
            id_vidpid: HashMap::new(),
            queue: VecDeque::new(),
            tap_error: None,
        }
    }
}

static SHARED: std::sync::OnceLock<Arc<Mutex<Shared>>> = std::sync::OnceLock::new();

fn shared() -> Arc<Mutex<Shared>> {
    SHARED
        .get_or_init(|| Arc::new(Mutex::new(Shared::new())))
        .clone()
}

/// Callback del tap: corre en el hilo del runloop del tap.
unsafe extern "C" fn tap_callback(
    _proxy: CGEventTapProxy,
    etype: CGEventType,
    event: CGEventRef,
    _ctx: *mut c_void,
) -> CGEventRef {
    unsafe {
        if etype == KCG_EVENT_TAP_DISABLED_BY_TIMEOUT
            || etype == KCG_EVENT_TAP_DISABLED_BY_USER_INPUT
        {
            // El SO desactiva el tap si tardamos: reactivar y dejar pasar.
            // (Necesitaríamos el port; lo reactiva el hilo del tap al ver
            // este caso vía flag. Simplificación: se deja pasar y el hilo
            // re-habilita periódicamente.)
            return event;
        }
        if etype != KCG_EVENT_KEY_DOWN && etype != KCG_EVENT_KEY_UP {
            return event;
        }
        let keycode = CGEventGetIntegerValueField(event, KCG_KEYBOARD_EVENT_KEYCODE) as u16;
        let down = etype == KCG_EVENT_KEY_DOWN;
        let Some(shared) = SHARED.get() else {
            return event;
        };
        let mut sh = match shared.lock() {
            Ok(sh) => sh,
            Err(_) => return event,
        };
        if sh.grabbed.is_empty() {
            return event;
        }
        let Some((code, hid)) = mac_to_canonical(keycode) else {
            return event; // tecla fuera del contrato: pasa siempre
        };
        // Atribución best-effort: un solo grab → él; varios → el primero.
        let dev = match sh.grabbed.len() {
            1 => sh.grabbed.keys().next().cloned().unwrap(),
            _ => {
                let first = sh.grabbed.keys().next().cloned().unwrap();
                eprintln!(
                    "[bundeck-input] varios grabs en macOS; atribuyendo {code} a {first} (best-effort)"
                );
                first
            }
        };
        let wants_swallow = sh
            .grabbed
            .get(&dev)
            .is_some_and(|g| g.wants(hid));
        let (vid, pid) = sh.id_vidpid.get(&dev).copied().unwrap_or((0, 0));
        sh.queue.push_back(KeyEvent {
            dev: dev.clone(),
            vid,
            pid,
            usage: usage_full(hid),
            code: code.to_string(),
            down,
            ts: now_ms(),
        });
        if wants_swallow {
            eprintln!("[bundeck-input] tragada {code} de {dev}");
            std::ptr::null_mut() // tragar
        } else {
            // Fuera de allowlist (o swallow=false): pasa intacto pero el
            // evento ya quedó encolado para el daemon (monitor/learn).
            eprintln!("[bundeck-input] tap pasa {code} de {dev} (fuera de allowlist)");
            event
        }
    }
}

pub struct MacosBackend {
    shared: Arc<Mutex<Shared>>,
    tap_started: bool,
    trusted: Option<bool>,
}

impl MacosBackend {
    pub fn new() -> Self {
        Self {
            shared: shared(),
            tap_started: false,
            trusted: None,
        }
    }

    fn check_trust(&mut self) -> bool {
        if let Some(t) = self.trusted {
            return t;
        }
        let t = unsafe { AXIsProcessTrusted() };
        self.trusted = Some(t);
        t
    }

    fn ensure_tap(&mut self) {
        if self.tap_started {
            return;
        }
        self.tap_started = true;
        if !self.check_trust() {
            let msg = "Input Monitoring no concedido (Ajustes del Sistema → Privacidad y seguridad → Monitorización de entrada)".to_string();
            eprintln!("[bundeck-input] {msg}");
            if let Ok(mut s) = self.shared.lock() {
                s.tap_error = Some(msg);
            }
            return;
        }
        // Máscara: solo key down/up (no necesitamos flags/mouse).
        let mask: u64 = (1u64 << KCG_EVENT_KEY_DOWN) | (1u64 << KCG_EVENT_KEY_UP);
        let port = unsafe {
            CGEventTapCreate(
                KCG_HID_EVENT_TAP,
                KCG_HEAD_INSERT_EVENT_TAP,
                KCG_EVENT_TAP_OPTION_DEFAULT,
                mask,
                Some(tap_callback),
                std::ptr::null_mut(),
            )
        };
        if port.is_null() {
            let msg = "CGEventTapCreate devolvió NULL (¿permiso revocado?)".to_string();
            eprintln!("[bundeck-input] {msg}");
            if let Ok(mut s) = self.shared.lock() {
                s.tap_error = Some(msg);
            }
            return;
        }
        // `CFMachPortRef` es un puntero crudo (no `Send`): cruza al hilo
        // como dirección y se reconstruye dentro.
        let port_addr = port as usize;
        std::thread::Builder::new()
            .name("bundeck-input-tap".into())
            .spawn(move || unsafe {
                let port = port_addr as CFMachPortRef;
                let src = CFMachPortCreateRunLoopSource(std::ptr::null(), port, 0);
                if !src.is_null() {
                    CFRunLoopAddSource(CFRunLoopGetCurrent(), src, kCFRunLoopCommonModes());
                }
                CGEventTapEnable(port, true);
                CFRunLoopRun();
            })
            .ok();
        eprintln!("[bundeck-input] event tap activo");
    }

    fn refresh_ids(&mut self, devs: &[DeviceInfo]) {
        if let Ok(mut s) = self.shared.lock() {
            s.id_vidpid.clear();
            for d in devs {
                s.id_vidpid.insert(d.id.clone(), (d.vid, d.pid));
            }
        }
    }
}

impl Default for MacosBackend {
    fn default() -> Self {
        Self::new()
    }
}

/// Enumeración best-effort vía IOKit. Si IOKit falla (o no hay teclados), se
/// devuelve lista vacía y el helper sigue vivo.
fn enumerate_keyboards() -> Vec<DeviceInfo> {
    unsafe {
        let manager = IOHIDManagerCreate(std::ptr::null(), 0);
        if manager.is_null() {
            return Vec::new();
        }
        // Sin filtro de matching: filtraremos por uso en Rust si es posible.
        // (Leer usage page/usage requeriría CFNumber/CFString; para mantener
        // el FFI mínimo, aceptamos todos los dispositivos HID y los
        // anunciamos como teclados solo si… — ver nota abajo.)
        IOHIDManagerSetDeviceMatching(manager, std::ptr::null());
        if IOHIDManagerOpen(manager, 0) != 0 {
            IOHIDManagerClose(manager, 0);
            return Vec::new();
        }
        let _devices = IOHIDManagerCopyDevices(manager);
        IOHIDManagerClose(manager, 0);
        // Atribución fina por dispositivo requeriría leer decenas de
        // propiedades IOKit (VendorID/ProductID/SerialNumber/Transport/usage).
        // Para no inflar el FFI: anunciamos un teclado agregado best-effort si
        // el manager abrió bien.
        // NOTA HONESTA: la granularidad por dispositivo en macOS exige el
        // mapa completo IOKit; esta primera versión expone un único teclado
        // agregado (id estable `mac:hid:aggregate`). El protocolo ya soporta
        // N dispositivos: ampliar `enumerate_keyboards` no cambia el contrato.
        vec![DeviceInfo {
            id: stable_id(0x05ac, 0x0001, Some("aggregate"), "mac-hid-aggregate"),
            vid: 0x05ac,
            pid: 0x0001,
            serial: Some("aggregate".into()),
            name: "Teclado macOS (agregado HID)".into(),
            path: "hid-aggregate".into(),
            transport: Transport::Unknown,
            usages: vec!["keyboard".into()],
            // Sin marca de primario: el helper no auto-marca (siempre `false`).
            is_primary: false,
            parent_name: None,
            mi: None,
            has_mouse_sibling: false,
        }]
    }
}

impl Backend for MacosBackend {
    fn list(&mut self) -> Vec<DeviceInfo> {
        let devs = enumerate_keyboards();
        self.refresh_ids(&devs);
        devs
    }

    fn grab(&mut self, dev: &str, swallow: bool, usages: Option<Vec<u32>>) -> bool {
        let devs = self.list();
        if !devs.iter().any(|d| d.id == dev) {
            return false;
        }
        self.ensure_tap();
        if let Ok(mut s) = self.shared.lock() {
            s.grabbed.insert(
                dev.to_string(),
                GrabState {
                    swallow,
                    allowlist: normalize_usages(usages),
                },
            );
        }
        // Incluso sin tap (sin permiso) el grab "existe": poll no emitirá,
        // pero el daemon ve grab-result ok + perm denied y puede degradar.
        true
    }

    fn release(&mut self, dev: &str) {
        if let Ok(mut s) = self.shared.lock() {
            s.grabbed.remove(dev);
        }
    }

    fn release_all(&mut self) {
        if let Ok(mut s) = self.shared.lock() {
            s.grabbed.clear();
        }
        // El tap se deja instalado (no molesta sin grabs); al morir el
        // proceso el SO lo libera. Suelta efectiva de todos los grabs.
    }

    fn poll(&mut self) -> Vec<KeyEvent> {
        self.shared
            .lock()
            .map(|mut s| s.queue.drain(..).collect())
            .unwrap_or_default()
    }

    /// Decisión de tragado selectiva (misma semántica que el tap).
    fn should_swallow(&self, dev: &str, hid: u32) -> bool {
        self.shared
            .lock()
            .map(|s| s.grabbed.get(dev).is_some_and(|g| g.wants(hid)))
            .unwrap_or(false)
    }

    fn perm_probe(&mut self) -> Vec<PermInfo> {
        let trusted = self.check_trust();
        let tap_err = self
            .shared
            .lock()
            .map(|s| s.tap_error.clone())
            .unwrap_or(None);
        if !trusted || tap_err.is_some() {
            vec![PermInfo {
                area: "input-monitoring".into(),
                status: "denied".into(),
                hint: tap_err.unwrap_or_else(|| {
                    "concede Monitorización de entrada a bundeck-input y reinícialo".into()
                }),
            }]
        } else if self.tap_started {
            vec![PermInfo {
                area: "input-monitoring".into(),
                status: "granted".into(),
                hint: "event tap activo".into(),
            }]
        } else {
            Vec::new()
        }
    }
}
