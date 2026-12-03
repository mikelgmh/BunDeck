//! Nombres amigables y clasificación ratón-vs-teclado (puro, sin HW).
//!
//! Contexto: en Windows un ratón gaming (p. ej. Logitech G203 LIGHTSYNC,
//! `046d:c092`) expone una colección HID de clase *teclado* para sus botones
//! macro, y el helper la enumeraba como «Teclado HID (046d:c092)». El
//! auto-marcado «posible principal» elegía la primera de la lista: el ratón.
//!
//! Este módulo concentra la lógica testeable sin tocar Win32:
//! - [`parse_mi`]: nº de interfaz `MI_xx` del path del dispositivo.
//! - [`is_generic_keyboard_name`]: ¿es el nombre el genérico del SO?
//! - [`effective_name`]: nombre real con fallback al formato anterior.
//! - [`looks_like_mouse`]: ¿el texto huele a ratón?
//! - [`is_mouse_keyboard_collection`]: heurística del icono (la misma que
//!   `isMouseDevice` en `web/src/composables/useKeypads.ts`; mantener ambas
//!   sincronizadas):
//!
//!   > icono de RATÓN si `parentName`/`name` ~ /mouse|rat[óo]n|maus|souris/i
//!   > O (`hasMouseSibling && (mi ?? 0) > 0`); teclado en otro caso.
//!   > Sin excepciones: no hay concepto de "teclado principal".
//!
//!   Fundamento: los teclados reales suelen colgar la colección de teclado en
//!   `MI_00`; los botones macro de un ratón cuelgan de `MI_01` o superior.
//!   Gemelos idénticos sin serie se fusionan visualmente (ya aceptado).

/// Extrae el nº de interfaz `MI_xx` de un path de dispositivo.
///
/// Acepta `&MI_01`, `#MI_01`, `_MI01`, `MI_01`, con 1-2 dígitos hex,
/// insensible a mayúsculas. `None` si no hay segmento MI.
pub fn parse_mi(path: &str) -> Option<u32> {
    let up = path.to_ascii_uppercase();
    let bytes = up.as_bytes();
    let mut i = 0;
    while i + 2 < bytes.len() {
        if bytes[i] == b'M' && bytes[i + 1] == b'I' {
            // El segmento MI puede venir como `MI_01`, `MI01`, `MI-01`.
            let mut j = i + 2;
            if j < bytes.len() && (bytes[j] == b'_' || bytes[j] == b'-') {
                j += 1;
            }
            let mut val: u32 = 0;
            let mut digits = 0;
            while j < bytes.len() && digits < 2 {
                let b = bytes[j];
                let d = if b.is_ascii_digit() {
                    (b - b'0') as u32
                } else if (b'A'..=b'F').contains(&b) {
                    (b - b'A') as u32 + 10
                } else {
                    break;
                };
                val = val * 16 + d;
                digits += 1;
                j += 1;
            }
            if digits > 0 {
                return Some(val);
            }
        }
        i += 1;
    }
    None
}

/// ¿Es `name` el nombre genérico que pone el SO a los HID de teclado?
///
/// Cubre el inglés (`HID Keyboard Device`), el español
/// (`Dispositivo de teclado HID`), el francés/alemán básicos y el fallback
/// histórico del helper `Teclado HID (vid:pid)` / `Teclado <cualquier cosa
/// corta>`. Un nombre de producto real (Logitech, Razer, …) devuelve `false`.
pub fn is_generic_keyboard_name(name: &str) -> bool {
    let t = name.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_lowercase();
    const GENERIC: [&str; 8] = [
        "hid keyboard device",
        "hid-keyboard device",
        "dispositivo de teclado hid",
        "teclado hid",
        "périphérique clavier hid",
        "clavier hid",
        "hid-tastatur",
        "tastatur",
    ];
    if GENERIC.iter().any(|g| lower == *g || lower.starts_with(&format!("{g} "))) {
        return true;
    }
    // Fallback histórico del helper: «Teclado HID (vid:pid)» o «Teclado <id>».
    if lower.starts_with("teclado ") || lower.starts_with("keyboard ") {
        return true;
    }
    false
}

/// ¿Es `name` un nombre genérico de clase (sin producto real)?
///
/// Cubre los friendly que pone el SO a los HID de teclado/ratón y a los
/// nodos USB (`Dispositivo compuesto USB`, `Dispositivo de entrada USB`),
/// en inglés, español y lo básico de francés/alemán, más el fallback
/// histórico del helper `Teclado HID (vid:pid)`. Un nombre de producto real
/// (Logitech, Razer, …) devuelve `false`. Conservador a propósito: ante la
/// duda dice "real" (un genérico no detectado solo deja el fallback, un
/// producto marcado como genérico perdería su nombre).
pub fn is_generic_device_name(name: &str) -> bool {
    if is_generic_keyboard_name(name) {
        return true;
    }
    let t = name.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_lowercase();
    // Cualquier cosa que empiece por "HID" es clase del driver, no producto
    // ("HID Keyboard Device", "HID-compliant mouse", "HID-konforme Maus"…).
    // Ningún producto real empieza por HID.
    if lower.starts_with("hid") {
        return true;
    }
    const GENERIC: [&str; 22] = [
        "usb composite device",
        "dispositivo compuesto usb",
        "périphérique composite usb",
        "usb-verbundgerät",
        "usb input device",
        "dispositivo de entrada usb",
        "périphérique d'entrée usb",
        "usb-eingabegerät",
        "hid-compliant mouse",
        "mouse compatible con hid",
        "souris compatible hid",
        "hid-konforme maus",
        "hid-compliant consumer control device",
        "dispositivo de control del consumidor compatible con hid",
        "hid-compliant system controller",
        "controlador del sistema compatible con hid",
        "hid-compliant vendor-defined device",
        "dispositivo definido por el proveedor compatible con hid",
        "hid-compliant device",
        "dispositivo compatible con hid",
        "hid-compliant headset",
        "dispositivo de auriculares compatible con hid",
    ];
    if GENERIC
        .iter()
        .any(|g| lower == *g || lower.starts_with(&format!("{g} ")))
    {
        return true;
    }
    false
}

/// Primer nombre real de la lista (producto HID → colección → padre →
/// abuelo → hermano USB); fallback histórico si todo es genérico o falta.
pub fn pick_real_name(cands: &[Option<&str>], vid: u16, pid: u16) -> String {
    for c in cands.iter().flatten() {
        let t = c.trim();
        if !t.is_empty() && !is_generic_device_name(t) {
            return t.to_string();
        }
    }
    format!("Teclado HID ({vid:04x}:{pid:04x})")
}

/// Nombre efectivo a mostrar: el producto HID real primero (string
/// iProduct del dispositivo, p. ej. "Razer BlackWidow"), después el
/// friendly real de la colección, después el del compuesto padre; si todo
/// es genérico o falta, fallback al formato histórico `Teclado HID (vid:pid)`.
/// `name` pasa a ser el nombre real con fallback al actual.
/// (Solo tests: el backend usa `pick_real_name` con la cadena completa.)
#[cfg(test)]
pub fn effective_name_full(
    product: Option<&str>,
    friendly: Option<&str>,
    parent: Option<&str>,
    vid: u16,
    pid: u16,
) -> String {
    pick_real_name(&[product, friendly, parent], vid, pid)
}

/// Nombre efectivo a mostrar: el friendly real salvo que sea genérico, en
/// cuyo caso se sube al friendly del compuesto padre; si ambos son genéricos
/// o faltan, fallback al formato histórico `Teclado HID (vid:pid)`.
/// (Solo tests: el backend usa `effective_name_full` con producto HID.)
#[cfg(test)]
pub fn effective_name(
    friendly: Option<&str>,
    parent: Option<&str>,
    vid: u16,
    pid: u16,
) -> String {
    effective_name_full(None, friendly, parent, vid, pid)
}

/// ¿El texto menciona un ratón? (`/mouse|rat[óo]n|maus|souris/i`).
/// (Solo tests y referencia de la heurística compartida con la web:
/// `isMouseDevice` en `web/src/composables/useKeypads.ts`.)
#[cfg(test)]
pub fn looks_like_mouse(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("mouse")
        || lower.contains("ratón")
        || lower.contains("raton")
        || lower.contains("maus")
        || lower.contains("souris")
}

/// Heurística del icono para una colección HID de clase teclado.
///
/// Icono de RATÓN si el texto (`name` o `parent_name`) menciona un ratón
/// (`/mouse|rat[óo]n|maus|souris/i`) o si el mismo compuesto expone colección
/// de ratón (`has_mouse_sibling`) y la interfaz no es la primera
/// (`mi.unwrap_or(0) > 0`).
/// Ver la cabecera del módulo para el fundamento (MI_00 vs MI≥1).
/// (Solo tests y referencia de la heurística compartida con la web.)
#[cfg(test)]
pub fn is_mouse_keyboard_collection(
    name: &str,
    parent_name: Option<&str>,
    mi: Option<u32>,
    has_mouse_sibling: bool,
) -> bool {
    if looks_like_mouse(name) {
        return true;
    }
    if let Some(p) = parent_name {
        if looks_like_mouse(p) {
            return true;
        }
    }
    if has_mouse_sibling && mi.unwrap_or(0) > 0 {
        return true;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mi_variants() {
        assert_eq!(
            parse_mi(r"\\?\HID#VID_046D&PID_C092&MI_01#8&1f2a#0000#{guid}"),
            Some(1)
        );
        assert_eq!(parse_mi(r"\\?\HID#VID_1532&PID_024E&MI_00#7&abc#{guid}"), Some(0));
        assert_eq!(parse_mi("HID\\VID_046D&PID_C092&MI_1&Col02\\8&1"), Some(1));
        assert_eq!(parse_mi(r"\\?\HID#VID_046D&PID_C52B#7&abc#{guid}"), None);
        assert_eq!(parse_mi(""), None);
        // No confundir «ADMIN» u otras «mi» minúsculas sin dígitos.
        assert_eq!(parse_mi("ADMINISTRATOR"), None);
    }

    #[test]
    fn generic_names_detected() {
        assert!(is_generic_keyboard_name("HID Keyboard Device"));
        assert!(is_generic_keyboard_name("Dispositivo de teclado HID"));
        assert!(is_generic_keyboard_name("Teclado HID (046d:c092)"));
        assert!(is_generic_keyboard_name("Teclado HID1234"));
        assert!(is_generic_keyboard_name(""));
        assert!(!is_generic_keyboard_name("Logitech G203 LIGHTSYNC"));
        assert!(!is_generic_keyboard_name("Razer BlackWidow"));
        assert!(!is_generic_keyboard_name("G213 Prodigy Gaming Keyboard"));
    }

    #[test]
    fn effective_name_prefers_real_then_parent_then_fallback() {        // G203: el HID es genérico pero el padre compuesto es real.
        assert_eq!(
            effective_name(
                Some("HID Keyboard Device"),
                Some("Logitech G203 LIGHTSYNC"),
                0x046d,
                0xc092
            ),
            "Logitech G203 LIGHTSYNC"
        );
        // BlackWidow: friendly propio real.
        assert_eq!(
            effective_name(Some("Razer BlackWidow"), Some("Razer BlackWidow"), 0x1532, 0x024e),
            "Razer BlackWidow"
        );
        // Todo genérico: fallback histórico (estable para la UI antigua).
        assert_eq!(
            effective_name(Some("HID Keyboard Device"), None, 0x046d, 0xc092),
            "Teclado HID (046d:c092)"
        );
        assert_eq!(
            effective_name(None, Some("Dispositivo de teclado HID"), 0x1532, 0x024e),
            "Teclado HID (1532:024e)"
        );
    }

    #[test]
    fn effective_name_full_prefers_hid_product_string() {
        // G203: producto HID real manda sobre friendly genérico.
        assert_eq!(
            effective_name_full(
                Some("G203 LIGHTSYNC Gaming Mouse"),
                Some("HID Keyboard Device"),
                Some("Dispositivo de entrada USB"),
                0x046d,
                0xc092
            ),
            "G203 LIGHTSYNC Gaming Mouse"
        );
        // Producto genérico: se ignora y se sigue con friendly/padre.
        assert_eq!(
            effective_name_full(
                Some("HID Keyboard Device"),
                Some("Razer BlackWidow"),
                None,
                0x1532,
                0x024e
            ),
            "Razer BlackWidow"
        );
        assert_eq!(
            effective_name_full(None, None, None, 0x046d, 0xc092),
            "Teclado HID (046d:c092)"
        );
    }

    #[test]
    fn usb_generic_names_detected() {
        // Genéricos de clase USB/HID (los que pone el SO).
        assert!(is_generic_device_name("Dispositivo compuesto USB"));
        assert!(is_generic_device_name("USB Composite Device"));
        assert!(is_generic_device_name("Dispositivo de entrada USB"));
        assert!(is_generic_device_name("USB Input Device"));
        assert!(is_generic_device_name("Mouse compatible con HID"));
        assert!(is_generic_device_name("HID-compliant mouse"));
        assert!(is_generic_device_name("Dispositivo de control del consumidor compatible con HID"));
        assert!(is_generic_device_name("Controlador del sistema compatible con HID"));
        assert!(is_generic_device_name("Dispositivo definido por el proveedor compatible con HID"));
        assert!(is_generic_device_name("HID-compliant system controller"));
        assert!(is_generic_device_name("Dispositivo de teclado HID"));
        assert!(is_generic_device_name("HID Keyboard Device"));
        assert!(is_generic_device_name("HID-compliant headset"));
        // Todo lo que empieza por HID es clase del driver, no producto.
        assert!(is_generic_device_name("HIDfoo"));
        assert!(is_generic_device_name("hid-konforme Tastatur"));
        assert!(is_generic_device_name(""));
        // Productos reales: jamás genéricos.
        assert!(!is_generic_device_name("G203 LIGHTSYNC"));
        assert!(!is_generic_device_name("Razer BlackWidow"));
        assert!(!is_generic_device_name("Logitech StreamCam"));
        assert!(!is_generic_device_name("PRO"));
    }

    #[test]
    fn pick_real_name_walks_chain_then_sibling() {
        // G203: abuelo compuesto con producto (padre genérico).
        assert_eq!(
            pick_real_name(
                &[
                    None,
                    Some("Dispositivo de teclado HID"),
                    Some("Dispositivo de entrada USB"),
                    Some("G203 LIGHTSYNC"),
                    None,
                ],
                0x046d,
                0xc092
            ),
            "G203 LIGHTSYNC"
        );
        // Razer: cadena genérica, el hermano MI_02 trae el producto.
        assert_eq!(
            pick_real_name(
                &[None, Some("Dispositivo de entrada USB"), Some("Dispositivo de entrada USB"), Some("Dispositivo compuesto USB"), Some("Razer BlackWidow")],
                0x1532,
                0x024e
            ),
            "Razer BlackWidow"
        );
        // Todo genérico: fallback histórico estable.
        assert_eq!(
            pick_real_name(&[None, Some("Dispositivo compuesto USB"), None], 0x1532, 0x024e),
            "Teclado HID (1532:024e)"
        );
    }

    #[test]
    fn mouse_heuristic_g203_vs_blackwidow() {
        // G203: colección de teclado en MI_01 de un VID:PID con ratón.
        assert!(is_mouse_keyboard_collection(
            "HID Keyboard Device",
            Some("Logitech G203 LIGHTSYNC"),
            Some(1),
            true,
        ));
        // Aunque el padre ya resolviera el nombre real, sigue oliendo a ratón.
        assert!(is_mouse_keyboard_collection(
            "Logitech G203 LIGHTSYNC",
            None,
            Some(1),
            true,
        ));
        // Solo por texto, sin sibling ni MI.
        assert!(is_mouse_keyboard_collection(
            "USB Mouse Keyboard",
            None,
            None,
            false,
        ));
        // BlackWidow real en MI_00: teclado.
        assert!(!is_mouse_keyboard_collection(
            "Razer BlackWidow",
            None,
            Some(0),
            false,
        ));
        // Sin MI pero con sibling: teclado (MI_00 implícito, no MI≥1).
        assert!(!is_mouse_keyboard_collection(
            "HID Keyboard Device",
            None,
            None,
            true,
        ));
        // Ratón francés/alemán por texto del padre.
        assert!(is_mouse_keyboard_collection(
            "HID Keyboard Device",
            Some("Souris Logitech"),
            None,
            false,
        ));
        // Sin texto ni sibling: teclado.
        assert!(!is_mouse_keyboard_collection(
            "HID Keyboard Device",
            None,
            None,
            false,
        ));
    }
}
