//! Tipos comunes del helper `bundeck-input`.
//!
//! `bundeck-input` captura teclados/numpads por dispositivo y habla con el
//! daemon por NDJSON en stdio (ver `input_main.rs`). Este módulo define:
//!
//! - [`Backend`]: trait que implementa cada SO (`list`/`grab`/`release`/`poll`).
//! - [`DeviceInfo`], [`KeyEvent`], [`PermInfo`]: tipos del protocolo.
//! - [`stable_id`]: id estable `vid:pid:(serial o hash del path)`.
//! - [`create_backend`]: factoría con `cfg` por SO (mock solo en tests o como
//!   reserva si el backend real no está disponible).

#[cfg(test)]
pub mod backend_mock;
#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub mod backend_stub;
// Lógica pura compartida; solo el backend Windows la usa en builds no-test.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod correlate;
pub mod keys;
/// Nombres amigables + clasificación ratón-vs-teclado (puro, multi-SO).
pub mod naming;
pub mod proto;

#[cfg(target_os = "linux")]
pub mod backend_linux;
#[cfg(target_os = "macos")]
pub mod backend_macos;
#[cfg(target_os = "windows")]
pub mod backend_windows;

use std::time::{SystemTime, UNIX_EPOCH};

/// Versión del protocolo NDJSON. CONGELADA: el daemon se construye contra ella.
pub const PROTO_VERSION: &str = "0.1.0";

/// Nombre del helper en el mensaje `hello`.
pub const HELPER_NAME: &str = "bundeck-input";

/// Transporte físico del dispositivo (valores del contrato).
/// (`Pt24g` no es detectable desde evdev/Raw Input/IOKit: las llaves de
/// 2.4 GHz se presentan como USB; se conserva por compatibilidad de protocolo.)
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

/// Un teclado/numpad visible para el daemon.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceInfo {
    /// Id estable `vid:pid:(serial o hash del path)`. Opaco para el daemon:
    /// lo devuelve tal cual en `grab`/`release`.
    pub id: String,
    pub vid: u16,
    pub pid: u16,
    pub serial: Option<String>,
    pub name: String,
    pub path: String,
    pub transport: Transport,
    /// Capacidades de entrada; siempre contiene al menos `"keyboard"`.
    pub usages: Vec<String>,
    /// El helper NO marca primario: siempre `false` (sin auto-marcado del
    /// "primero de la lista"). Se conserva el campo por compatibilidad de
    /// protocolo; el daemon lo reenvía tal cual.
    pub is_primary: bool,
    /// Friendly del compuesto padre USB (puede coincidir con `name`).
    /// `None` donde el SO no lo expone (Linux/macOS).
    pub parent_name: Option<String>,
    /// Nº de interfaz MI_xx del path (`MI_00` → 0). `None` si no aplica.
    pub mi: Option<u32>,
    /// `true` si el mismo compuesto expone además una colección de ratón
    /// (los botones macro de un ratón cuelgan de MI≥01 de un HID de teclado).
    pub has_mouse_sibling: bool,
}

/// Un evento de tecla ya atribuido a un dispositivo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyEvent {
    pub dev: String,
    pub vid: u16,
    pub pid: u16,
    /// HID keyboard usage ID completo (página 0x07 << 16 | id), p.ej.
    /// Numpad1 = `0x070059`.
    pub usage: u32,
    /// Código canónico (`Numpad1`, `F13`, `Escape`, …).
    pub code: String,
    pub down: bool,
    /// Epoch en milisegundos.
    pub ts: u64,
}

/// Estado de un permiso del SO necesario para capturar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PermInfo {
    /// `input-monitoring` (macOS) | `evdev-open` (Linux) | `hook` (Windows).
    pub area: String,
    /// `granted` | `denied` | `unknown`.
    pub status: String,
    pub hint: String,
}

/// Backend de captura. Debe ser infalible: si el SO no permite capturar
/// (permiso denegado, sin dispositivos), sigue vivo devolviendo lista vacía
/// y/o eventos `perm`, jamás muere.
pub trait Backend: Send {
    /// Enumera teclados. Nunca panica; ante error devuelve `vec![]`.
    fn list(&mut self) -> Vec<DeviceInfo>;
    /// Suscribe un dispositivo. `swallow=true` pide tragar la tecla (bloquear
    /// que llegue a otras apps). Devuelve `false` si el id es desconocido o
    /// el grab no es posible.
    ///
    /// `usages`: allowlist de HID usages (ids de página 0x07) a tragar.
    /// - `None` = legacy: tragar todo si `swallow=true`.
    /// - `Some(lista)` = tragar SOLO esos usages (vacía = no tragar nada).
    /// Los eventos `key` se emiten SIEMPRE; solo cambia el bloqueo.
    fn grab(&mut self, dev: &str, swallow: bool, usages: Option<Vec<u32>>) -> bool;
    fn release(&mut self, dev: &str);
    fn release_all(&mut self);
    /// Drena eventos pendientes (no bloquea).
    fn poll(&mut self) -> Vec<KeyEvent>;
    /// Suelen los permisos del SO (input-monitoring, evdev-open, hook).
    /// Por defecto sin información.
    fn perm_probe(&mut self) -> Vec<PermInfo> {
        Vec::new()
    }

    /// Bombea la cola de mensajes del hilo principal (Windows: el hook
    /// `WH_KEYBOARD_LL` se ejecuta en el hilo que lo instaló y ese hilo debe
    /// despachar mensajes o la entrada se cuelga). No-op en el resto de SO.
    fn pump_messages(&mut self) {}

    /// Decisión de tragado compartida por todos los backends.
    /// - `swallow=false` → jamás traga.
    /// - `swallow=true` + `None` (legacy) → traga toda tecla mapeada.
    /// - `swallow=true` + `Some(set)` → traga solo si `hid ∈ set`
    ///   (vacío = no tragar nada).
    /// `hid` es el HID id de página 0x07 (p.ej. 0x59 = Numpad1), el mismo
    /// que viaja en `usages` del comando `grab` y el que forma `usage_full`.
    /// Por defecto `false` (stub / backends sin swallow). La usan los tests
    /// para verificar la decisión sin tocar el SO.
    #[allow(dead_code)]
    fn should_swallow(&self, dev: &str, hid: u32) -> bool {
        let _ = (dev, hid);
        false
    }
}

/// Función pura de decisión selectiva (testeable en los 3 SO).
/// Ver [`Backend::should_swallow`] para la semántica.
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

/// Normaliza `usages` del comando a `HashSet` (`None` = legacy).
pub fn normalize_usages(usages: Option<Vec<u32>>) -> Option<std::collections::HashSet<u32>> {
    usages.map(|v| v.into_iter().collect())
}

/// Factoría por SO. Si el backend real no se puede ni construir, se devuelve
/// el mock vacío (el helper sigue vivo y el daemon lo ve como lista vacía).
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

/// Epoch actual en milisegundos (para `ts` y `pong`).
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Id estable `vid:pid:(serial o hash del path)`.
///
/// - `vid`/`pid` en minúsculas de 4 dígitos hex (convención USB).
/// - Si hay serial no vacío se usa tal cual; si no, hash FNV-1a de 64 bits
///   del path (8 hex). FNV evita traer dependencias solo para esto.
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

/// Huella barata de una lista de dispositivos para detectar cambios
/// (conexiones/desconexiones) sin comparar a fondo.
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

/// Entradas de permiso a emitir: las de `cur` ausentes en `prev` (nuevas o
/// con estado/hint cambiado). Comparación por valor; el daemon conserva las
/// ya vistas, así que basta con el delta.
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
        // swallow=false jamás traga, ni en legacy ni con allowlist.
        assert!(!selective_swallow(false, None, 0x59));
        let set: HashSet<u32> = [0x59].into_iter().collect();
        assert!(!selective_swallow(false, Some(&set), 0x59));
        // Legacy (None): traga todo.
        assert!(selective_swallow(true, None, 0x59));
        assert!(selective_swallow(true, None, 0x04));
        // Allowlist: solo lo listado; vacía = nada.
        assert!(selective_swallow(true, Some(&set), 0x59));
        assert!(!selective_swallow(true, Some(&set), 0x5A));
        let empty: HashSet<u32> = HashSet::new();
        assert!(!selective_swallow(true, Some(&empty), 0x59));
        // Normalización: None = legacy, Some(vec) = set.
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
        // Vacío → todo es nuevo.
        assert_eq!(perm_diff(&[], &[granted.clone()]), vec![granted.clone()]);
        // Sin cambios → nada.
        assert!(perm_diff(&[granted.clone()], &[granted.clone()]).is_empty());
        // Cambio de estado → se emite el nuevo.
        assert_eq!(perm_diff(&[granted.clone()], &[denied.clone()]), vec![denied.clone()]);
    }
}
