//! Friendly names and mouse-vs-keyboard classification (pure, no HW).
//!
//! Context: on Windows a gaming mouse (e.g. Logitech G203 LIGHTSYNC,
//! `046d:c092`) exposes a *keyboard*-class HID collection for its macro
//! buttons, and the helper enumerated it as «Teclado HID (046d:c092)». The
//! "possible primary" auto-marking picked the first in the list: the mouse.
//!
//! This module holds the testable logic without touching Win32:
//! - [`parse_mi`]: `MI_xx` interface number from the device path.
//! - [`is_generic_keyboard_name`]: is the name the OS generic one?
//! - [`effective_name`]: real name with fallback to the previous format.
//! - [`looks_like_mouse`]: does the text smell like a mouse?
//! - [`is_mouse_keyboard_collection`]: the icon heuristic (the same as
//!   `isMouseDevice` in `web/src/composables/useKeypads.ts`; keep both
//!   in sync):
//!
//!   > MOUSE icon if `parentName`/`name` ~ /mouse|rat[óo]n|maus|souris/i
//!   > OR (`hasMouseSibling && (mi ?? 0) > 0`); keyboard otherwise.
//!   > No exceptions: there is no "primary keyboard" concept.
//!
//!   Rationale: real keyboards usually hang the keyboard collection on
//!   `MI_00`; a mouse's macro buttons hang on `MI_01` or above.
//!   Identical twins without serials merge visually (already accepted).

/// Extracts the `MI_xx` interface number from a device path.
///
/// Accepts `&MI_01`, `#MI_01`, `_MI01`, `MI_01`, with 1-2 hex digits,
/// case-insensitive. `None` when there is no MI segment.
pub fn parse_mi(path: &str) -> Option<u32> {
    let up = path.to_ascii_uppercase();
    let bytes = up.as_bytes();
    let mut i = 0;
    while i + 2 < bytes.len() {
        if bytes[i] == b'M' && bytes[i + 1] == b'I' {
            // The MI segment may come as `MI_01`, `MI01`, `MI-01`.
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

/// Is `name` the generic name the OS gives keyboard HIDs?
///
/// Covers English (`HID Keyboard Device`), Spanish
/// (`Dispositivo de teclado HID`), basic French/German and the historical
/// helper fallback `Teclado HID (vid:pid)` / `Teclado <anything
/// short>`. A real product name (Logitech, Razer, …) returns `false`.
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
    // Historical helper fallback: «Teclado HID (vid:pid)» or «Teclado <id>».
    if lower.starts_with("teclado ") || lower.starts_with("keyboard ") {
        return true;
    }
    false
}

/// Is `name` a generic class name (no real product)?
///
/// Covers the friendlies the OS gives keyboard/mouse HIDs and USB
/// nodes (`Dispositivo compuesto USB`, `Dispositivo de entrada USB`),
/// in English, Spanish and basic French/German, plus the historical
/// helper fallback `Teclado HID (vid:pid)`. A real product name
/// (Logitech, Razer, …) returns `false`. Conservative on purpose: when in
/// doubt it says "real" (an undetected generic only keeps the fallback; a
/// product marked generic would lose its name).
pub fn is_generic_device_name(name: &str) -> bool {
    if is_generic_keyboard_name(name) {
        return true;
    }
    let t = name.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_lowercase();
    // Anything starting with "HID" is a driver class, not a product
    // ("HID Keyboard Device", "HID-compliant mouse", "HID-konforme Maus"…).
    // No real product starts with HID.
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

/// First real name in the list (HID product → collection → parent →
/// grandparent → USB sibling); historical fallback if all generic or missing.
pub fn pick_real_name(cands: &[Option<&str>], vid: u16, pid: u16) -> String {
    for c in cands.iter().flatten() {
        let t = c.trim();
        if !t.is_empty() && !is_generic_device_name(t) {
            return t.to_string();
        }
    }
    format!("Teclado HID ({vid:04x}:{pid:04x})")
}

/// Effective display name: the real HID product first (device iProduct
/// string, e.g. "Razer BlackWidow"), then the real collection
/// friendly, then the parent composite's; if everything
/// is generic or missing, fall back to the historical `Teclado HID (vid:pid)` format.
/// `name` becomes the real name with fallback to the current one.
/// (Tests only: the backend uses `pick_real_name` with the full chain.)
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

/// Effective display name: the real friendly unless generic, in which
/// case climb to the parent composite's friendly; if both are generic
/// or missing, fall back to the historical `Teclado HID (vid:pid)` format.
/// (Tests only: the backend uses `effective_name_full` with the HID product.)
#[cfg(test)]
pub fn effective_name(
    friendly: Option<&str>,
    parent: Option<&str>,
    vid: u16,
    pid: u16,
) -> String {
    effective_name_full(None, friendly, parent, vid, pid)
}

/// Does the text mention a mouse? (`/mouse|rat[óo]n|maus|souris/i`).
/// (Tests and reference for the heuristic shared with the web:
/// `isMouseDevice` in `web/src/composables/useKeypads.ts`.)
#[cfg(test)]
pub fn looks_like_mouse(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("mouse")
        || lower.contains("ratón")
        || lower.contains("raton")
        || lower.contains("maus")
        || lower.contains("souris")
}

/// Icon heuristic for a keyboard-class HID collection.
///
/// MOUSE icon if the text (`name` or `parent_name`) mentions a mouse
/// (`/mouse|rat[óo]n|maus|souris/i`) or if the same composite exposes a mouse
/// collection (`has_mouse_sibling`) and the interface is not the first
/// (`mi.unwrap_or(0) > 0`).
/// See the module header for the rationale (MI_00 vs MI≥1).
/// (Tests and reference for the heuristic shared with the web.)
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
        // Do not confuse «ADMIN» or other lowercase «mi» without digits.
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
    fn effective_name_prefers_real_then_parent_then_fallback() {        // G203: the HID is generic but the composite parent is real.
        assert_eq!(
            effective_name(
                Some("HID Keyboard Device"),
                Some("Logitech G203 LIGHTSYNC"),
                0x046d,
                0xc092
            ),
            "Logitech G203 LIGHTSYNC"
        );
        // BlackWidow: its own real friendly.
        assert_eq!(
            effective_name(Some("Razer BlackWidow"), Some("Razer BlackWidow"), 0x1532, 0x024e),
            "Razer BlackWidow"
        );
        // All generic: historical fallback (stable for the old UI).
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
        // G203: the real HID product wins over a generic friendly.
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
        // Generic product: ignored; move on to friendly/parent.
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
        // USB/HID class generics (the ones the OS assigns).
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
        // Everything starting with HID is a driver class, not a product.
        assert!(is_generic_device_name("HIDfoo"));
        assert!(is_generic_device_name("hid-konforme Tastatur"));
        assert!(is_generic_device_name(""));
        // Real products: never generic.
        assert!(!is_generic_device_name("G203 LIGHTSYNC"));
        assert!(!is_generic_device_name("Razer BlackWidow"));
        assert!(!is_generic_device_name("Logitech StreamCam"));
        assert!(!is_generic_device_name("PRO"));
    }

    #[test]
    fn pick_real_name_walks_chain_then_sibling() {
        // G203: composite grandparent with the product (generic parent).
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
        // Razer: generic chain, the MI_02 sibling carries the product.
        assert_eq!(
            pick_real_name(
                &[None, Some("Dispositivo de entrada USB"), Some("Dispositivo de entrada USB"), Some("Dispositivo compuesto USB"), Some("Razer BlackWidow")],
                0x1532,
                0x024e
            ),
            "Razer BlackWidow"
        );
        // All generic: stable historical fallback.
        assert_eq!(
            pick_real_name(&[None, Some("Dispositivo compuesto USB"), None], 0x1532, 0x024e),
            "Teclado HID (1532:024e)"
        );
    }

    #[test]
    fn mouse_heuristic_g203_vs_blackwidow() {
        // G203: keyboard collection on MI_01 of a mouse VID:PID.
        assert!(is_mouse_keyboard_collection(
            "HID Keyboard Device",
            Some("Logitech G203 LIGHTSYNC"),
            Some(1),
            true,
        ));
        // Even though the parent already resolved the real name, it still smells like a mouse.
        assert!(is_mouse_keyboard_collection(
            "Logitech G203 LIGHTSYNC",
            None,
            Some(1),
            true,
        ));
        // Text only, no sibling or MI.
        assert!(is_mouse_keyboard_collection(
            "USB Mouse Keyboard",
            None,
            None,
            false,
        ));
        // Real BlackWidow on MI_00: keyboard.
        assert!(!is_mouse_keyboard_collection(
            "Razer BlackWidow",
            None,
            Some(0),
            false,
        ));
        // No MI but with sibling: keyboard (implicit MI_00, not MI≥1).
        assert!(!is_mouse_keyboard_collection(
            "HID Keyboard Device",
            None,
            None,
            true,
        ));
        // French/German mouse via the parent's text.
        assert!(is_mouse_keyboard_collection(
            "HID Keyboard Device",
            Some("Souris Logitech"),
            None,
            false,
        ));
        // No text, no sibling: keyboard.
        assert!(!is_mouse_keyboard_collection(
            "HID Keyboard Device",
            None,
            None,
            false,
        ));
    }
}
