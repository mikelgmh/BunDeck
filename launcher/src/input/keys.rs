//! Tablas de códigos canónicos del protocolo.
//!
//! Código canónico -> HID keyboard usage (página `0x07`):
//!
//! | Código | Usage | Uso HID |
//! |---|---|---|
//! | Numpad0-9 | `0x62`,`0x59`-`0x61` | Keypad 0-9 |
//! | NumpadDivide/Multiply/Subtract/Add | `0x54`-`0x57` | Keypad `/`,`*`,`-`,`+` |
//! | NumpadEnter | `0x58` | Keypad ENTER |
//! | NumpadDecimal | `0x63` | Keypad `.` |
//! | NumLock | `0x53` | Num Lock |
//! | F13-F24 | `0x68`-`0x73` | F13-F24 |
//! | Escape/Backspace/Tab/Enter/Espacio | `0x29`,`0x2A`,`0x2B`,`0x28`,`0x2C` | estándar |
//!
//! `usage_full(id)` devuelve el usage de 32 bits (`0x07` << 16 | id) que viaja
//! en el campo `usage` del evento `key`.
//!
//! NOTA sobre el ejemplo del contrato: `{"code":"Numpad1","usage":458810}`
//! mezcla valores ilustrativos (458810 = `0x07003A` = F1, no Numpad1).
//! Emitimos el usage correcto: Numpad1 = `0x070059` = 458841.

/// Usage de 32 bits para un id de la página de teclado HID (`0x07`).
pub const fn usage_full(hid_id: u32) -> u32 {
    (0x07 << 16) | hid_id
}

/// (código canónico, HID id) para todas las teclas del contrato.
// Tablas compartidas: cada SO consume la suya; `allow(dead_code)` porque en
// un build dado solo se usa la de esa plataforma (+ tests).
#[allow(dead_code)]
pub const CANONICAL: &[(&str, u32)] = &[
    ("NumpadDivide", 0x54),
    ("NumpadMultiply", 0x55),
    ("NumpadSubtract", 0x56),
    ("NumpadAdd", 0x57),
    ("NumpadEnter", 0x58),
    ("Numpad1", 0x59),
    ("Numpad2", 0x5A),
    ("Numpad3", 0x5B),
    ("Numpad4", 0x5C),
    ("Numpad5", 0x5D),
    ("Numpad6", 0x5E),
    ("Numpad7", 0x5F),
    ("Numpad8", 0x60),
    ("Numpad9", 0x61),
    ("Numpad0", 0x62),
    ("NumpadDecimal", 0x63),
    ("NumLock", 0x53),
    ("F13", 0x68),
    ("F14", 0x69),
    ("F15", 0x6A),
    ("F16", 0x6B),
    ("F17", 0x6C),
    ("F18", 0x6D),
    ("F19", 0x6E),
    ("F20", 0x6F),
    ("F21", 0x70),
    ("F22", 0x71),
    ("F23", 0x72),
    ("F24", 0x73),
    ("Escape", 0x29),
    ("Backspace", 0x2A),
    ("Tab", 0x2B),
    ("Enter", 0x28),
    ("Space", 0x2C),
];

/// Busca el código canónico por HID id.
#[allow(dead_code)]
pub fn code_for_hid(hid_id: u32) -> Option<&'static str> {
    CANONICAL
        .iter()
        .find(|(_, id)| *id == hid_id)
        .map(|(code, _)| *code)
}

/// Busca el HID id por código canónico.
#[allow(dead_code)]
pub fn hid_for_code(code: &str) -> Option<u32> {
    CANONICAL
        .iter()
        .find(|(c, _)| *c == code)
        .map(|(_, id)| *id)
}

// ---------------------------------------------------------------------------
// Linux evdev (códigos de <linux/input-event-codes.h>)
// ---------------------------------------------------------------------------

/// Mapeo código evdev EV_KEY -> (código canónico, HID id).
/// Solo teclas del contrato; el resto se ignora en el backend.
#[allow(dead_code)]
pub const EVDEV_MAP: &[(u16, &str, u32)] = &[
    (82, "Numpad0", 0x62),      // KEY_KP0
    (79, "Numpad1", 0x59),      // KEY_KP1
    (80, "Numpad2", 0x5A),      // KEY_KP2
    (81, "Numpad3", 0x5B),      // KEY_KP3
    (75, "Numpad4", 0x5C),      // KEY_KP4
    (76, "Numpad5", 0x5D),      // KEY_KP5
    (77, "Numpad6", 0x5E),      // KEY_KP6
    (71, "Numpad7", 0x5F),      // KEY_KP7
    (72, "Numpad8", 0x60),      // KEY_KP8
    (73, "Numpad9", 0x61),      // KEY_KP9
    (98, "NumpadDivide", 0x54), // KEY_KPSLASH
    (55, "NumpadMultiply", 0x55), // KEY_KPASTERISK
    (74, "NumpadSubtract", 0x56), // KEY_KPMINUS
    (78, "NumpadAdd", 0x57),    // KEY_KPPLUS
    (96, "NumpadEnter", 0x58),  // KEY_KPENTER
    (83, "NumpadDecimal", 0x63), // KEY_KPDOT
    (69, "NumLock", 0x53),      // KEY_NUMLOCK
    (183, "F13", 0x68),         // KEY_F13
    (184, "F14", 0x69),
    (185, "F15", 0x6A),
    (186, "F16", 0x6B),
    (187, "F17", 0x6C),
    (188, "F18", 0x6D),
    (189, "F19", 0x6E),
    (190, "F20", 0x6F),
    (191, "F21", 0x70),
    (192, "F22", 0x71),
    (193, "F23", 0x72),
    (194, "F24", 0x73),
    (1, "Escape", 0x29),        // KEY_ESC
    (14, "Backspace", 0x2A),    // KEY_BACKSPACE
    (15, "Tab", 0x2B),          // KEY_TAB
    (28, "Enter", 0x28),        // KEY_ENTER
    (57, "Space", 0x2C),        // KEY_SPACE
];

#[allow(dead_code)]
pub fn evdev_to_canonical(evdev_code: u16) -> Option<(&'static str, u32)> {
    EVDEV_MAP
        .iter()
        .find(|(c, _, _)| *c == evdev_code)
        .map(|(_, code, hid)| (*code, *hid))
}

// ---------------------------------------------------------------------------
// Windows (Virtual-Key)
// ---------------------------------------------------------------------------

/// Mapeo Virtual-Key -> (código canónico, HID id).
/// `VK_RETURN` (0x0D) necesita el flag extendido (E0) para distinguir
/// `Enter` de `NumpadEnter`: ver `vk_to_canonical`.
#[allow(dead_code)]
pub const VK_MAP: &[(u16, &str, u32)] = &[
    (0x60, "Numpad0", 0x62), // VK_NUMPAD0
    (0x61, "Numpad1", 0x59),
    (0x62, "Numpad2", 0x5A),
    (0x63, "Numpad3", 0x5B),
    (0x64, "Numpad4", 0x5C),
    (0x65, "Numpad5", 0x5D),
    (0x66, "Numpad6", 0x5E),
    (0x67, "Numpad7", 0x5F),
    (0x68, "Numpad8", 0x60),
    (0x69, "Numpad9", 0x61),
    (0x6F, "NumpadDivide", 0x54),   // VK_DIVIDE
    (0x6A, "NumpadMultiply", 0x55),  // VK_MULTIPLY
    (0x6D, "NumpadSubtract", 0x56),  // VK_SUBTRACT
    (0x6B, "NumpadAdd", 0x57),       // VK_ADD
    (0x6E, "NumpadDecimal", 0x63),   // VK_DECIMAL
    (0x90, "NumLock", 0x53),         // VK_NUMLOCK
    (0x7C, "F13", 0x68),             // VK_F13
    (0x7D, "F14", 0x69),
    (0x7E, "F15", 0x6A),
    (0x7F, "F16", 0x6B),
    (0x80, "F17", 0x6C),
    (0x81, "F18", 0x6D),
    (0x82, "F19", 0x6E),
    (0x83, "F20", 0x6F),
    (0x84, "F21", 0x70),
    (0x85, "F22", 0x71),
    (0x86, "F23", 0x72),
    (0x87, "F24", 0x73),
    (0x1B, "Escape", 0x29),   // VK_ESCAPE
    (0x08, "Backspace", 0x2A), // VK_BACK
    (0x09, "Tab", 0x2B),       // VK_TAB
    (0x20, "Space", 0x2C),     // VK_SPACE
];

/// Resuelve un Virtual-Key a tecla canónica.
///
/// `extended` = flag E0 (Raw Input `RI_KEY_E0` / hook `LLKHF_EXTENDED`):
/// con `VK_RETURN` distingue `NumpadEnter` (extendido) de `Enter`.
#[allow(dead_code)]
pub fn vk_to_canonical(vk: u16, extended: bool) -> Option<(&'static str, u32)> {
    if vk == 0x0D {
        // VK_RETURN
        return Some(if extended {
            ("NumpadEnter", 0x58)
        } else {
            ("Enter", 0x28)
        });
    }
    VK_MAP
        .iter()
        .find(|(v, _, _)| *v == vk)
        .map(|(_, code, hid)| (*code, *hid))
}

// ---------------------------------------------------------------------------
// Windows scancode set-1 (make code + flag extendido E0) → HID
// ---------------------------------------------------------------------------

/// Mapeo scancode set-1 (make) + extendido → (código canónico, HID id).
///
/// Windows decide el bloqueo por aquí (el hook da `scanCode` + `LLKHF_EXTENDED`;
/// Raw Input da `MakeCode` + `RI_KEY_E0/E1`): el VK no basta porque `VK_RETURN`
/// mezcla Enter/NumpadEnter y varios VK colisionan según layout. La tabla cubre
/// alfanumérico completo, función (F1-F12 + F13-F24), numpad, Enter/NumpadEnter
/// (por extendido), modificadores y navegación.
///
/// NOTAS:
/// - F13-F24 en set-1 son `0x64`-`0x6F` no-extendidos (teclados 122 teclas /
///   `MapVirtualKey(VSC→VK)`); si un teclado los manda por otro camino se usa
///   el fallback VK (`vk_to_canonical`).
/// - `PrintScreen`/`Pause` (secuencias E0/E1 multi-byte) no se mapean: pasan
///   siempre (documentado; raros en numpads).
/// - HID ids según USB HID Usage Tables §10 (página 0x07).
#[allow(dead_code)]
pub const SCANCODE_MAP: &[(u8, bool, &str, u32)] = &[
    // Fila superior / escape.
    (0x01, false, "Escape", 0x29),
    (0x02, false, "Digit1", 0x1E),
    (0x03, false, "Digit2", 0x1F),
    (0x04, false, "Digit3", 0x20),
    (0x05, false, "Digit4", 0x21),
    (0x06, false, "Digit5", 0x22),
    (0x07, false, "Digit6", 0x23),
    (0x08, false, "Digit7", 0x24),
    (0x09, false, "Digit8", 0x25),
    (0x0A, false, "Digit9", 0x26),
    (0x0B, false, "Digit0", 0x27),
    (0x0C, false, "Minus", 0x2D),
    (0x0D, false, "Equal", 0x2E),
    (0x0E, false, "Backspace", 0x2A),
    (0x0F, false, "Tab", 0x2B),
    // Fila QWERTY.
    (0x10, false, "KeyQ", 0x14),
    (0x11, false, "KeyW", 0x1A),
    (0x12, false, "KeyE", 0x08),
    (0x13, false, "KeyR", 0x15),
    (0x14, false, "KeyT", 0x17),
    (0x15, false, "KeyY", 0x1C),
    (0x16, false, "KeyU", 0x18),
    (0x17, false, "KeyI", 0x0C),
    (0x18, false, "KeyO", 0x12),
    (0x19, false, "KeyP", 0x13),
    (0x1A, false, "BracketLeft", 0x2F),
    (0x1B, false, "BracketRight", 0x30),
    // Enter vs NumpadEnter: mismo make, distinto extendido.
    (0x1C, false, "Enter", 0x28),
    (0x1C, true, "NumpadEnter", 0x58),
    (0x1D, false, "ControlLeft", 0xE0),
    (0x1D, true, "ControlRight", 0xE4),
    // Fila ASDF.
    (0x1E, false, "KeyA", 0x04),
    (0x1F, false, "KeyS", 0x16),
    (0x20, false, "KeyD", 0x07),
    (0x21, false, "KeyF", 0x09),
    (0x22, false, "KeyG", 0x0A),
    (0x23, false, "KeyH", 0x0B),
    (0x24, false, "KeyJ", 0x0D),
    (0x25, false, "KeyK", 0x0E),
    (0x26, false, "KeyL", 0x0F),
    (0x27, false, "Semicolon", 0x33),
    (0x28, false, "Quote", 0x34),
    (0x29, false, "Backquote", 0x35),
    (0x2A, false, "ShiftLeft", 0xE1),
    (0x2B, false, "Backslash", 0x31),
    // Fila ZXCV.
    (0x2C, false, "KeyZ", 0x1D),
    (0x2D, false, "KeyX", 0x1B),
    (0x2E, false, "KeyC", 0x06),
    (0x2F, false, "KeyV", 0x19),
    (0x30, false, "KeyB", 0x05),
    (0x31, false, "KeyN", 0x11),
    (0x32, false, "KeyM", 0x10),
    (0x33, false, "Comma", 0x36),
    (0x34, false, "Period", 0x37),
    (0x35, false, "Slash", 0x38),
    (0x35, true, "NumpadDivide", 0x54),
    (0x36, false, "ShiftRight", 0xE5),
    (0x37, false, "NumpadMultiply", 0x55),
    (0x38, false, "AltLeft", 0xE2),
    (0x38, true, "AltRight", 0xE6),
    (0x39, false, "Space", 0x2C),
    (0x3A, false, "CapsLock", 0x39),
    // Función F1-F10.
    (0x3B, false, "F1", 0x3A),
    (0x3C, false, "F2", 0x3B),
    (0x3D, false, "F3", 0x3C),
    (0x3E, false, "F4", 0x3D),
    (0x3F, false, "F5", 0x3E),
    (0x40, false, "F6", 0x3F),
    (0x41, false, "F7", 0x40),
    (0x42, false, "F8", 0x41),
    (0x43, false, "F9", 0x42),
    (0x44, false, "F10", 0x43),
    (0x45, false, "NumLock", 0x53),
    (0x46, false, "ScrollLock", 0x47),
    // Numpad principal.
    (0x47, false, "Numpad7", 0x5F),
    (0x47, true, "Home", 0x4A),
    (0x48, false, "Numpad8", 0x60),
    (0x48, true, "ArrowUp", 0x52),
    (0x49, false, "Numpad9", 0x61),
    (0x49, true, "PageUp", 0x4B),
    (0x4A, false, "NumpadSubtract", 0x56),
    (0x4B, false, "Numpad4", 0x5C),
    (0x4B, true, "ArrowLeft", 0x50),
    (0x4C, false, "Numpad5", 0x5D),
    (0x4D, false, "Numpad6", 0x5E),
    (0x4D, true, "ArrowRight", 0x4F),
    (0x4E, false, "NumpadAdd", 0x57),
    (0x4F, false, "Numpad1", 0x59),
    (0x4F, true, "End", 0x4D),
    (0x50, false, "Numpad2", 0x5A),
    (0x50, true, "ArrowDown", 0x51),
    (0x51, false, "Numpad3", 0x5B),
    (0x51, true, "PageDown", 0x4E),
    (0x52, false, "Numpad0", 0x62),
    (0x52, true, "Insert", 0x49),
    (0x53, false, "NumpadDecimal", 0x63),
    (0x53, true, "Delete", 0x4C),
    // F11-F12.
    (0x57, false, "F11", 0x44),
    (0x58, false, "F12", 0x45),
    // GUI / Apps (solo extendidos).
    (0x5B, true, "MetaLeft", 0xE3),
    (0x5C, true, "MetaRight", 0xE7),
    (0x5D, true, "ContextMenu", 0x65),
    // F13-F24 (teclados extendidos; no-extendidos 0x64-0x6F).
    (0x64, false, "F13", 0x68),
    (0x65, false, "F14", 0x69),
    (0x66, false, "F15", 0x6A),
    (0x67, false, "F16", 0x6B),
    (0x68, false, "F17", 0x6C),
    (0x69, false, "F18", 0x6D),
    (0x6A, false, "F19", 0x6E),
    (0x6B, false, "F20", 0x6F),
    (0x6C, false, "F21", 0x70),
    (0x6D, false, "F22", 0x71),
    (0x6E, false, "F23", 0x72),
    (0x6F, false, "F24", 0x73),
];

/// Resuelve scancode set-1 a tecla canónica.
#[allow(dead_code)]
pub fn scancode_to_canonical(make: u8, extended: bool) -> Option<(&'static str, u32)> {
    SCANCODE_MAP
        .iter()
        .find(|(m, e, _, _)| *m == make && *e == extended)
        .map(|(_, _, code, hid)| (*code, *hid))
}

/// Resuelve HID para el hook Windows: scancode primero, fallback a VK
/// (para F13-F24 enviados por caminos no estándar y teclas del contrato
/// con nombre de numpad). Devuelve `(código, hid)`.
#[allow(dead_code)]
pub fn hook_hid(make: u8, extended: bool, vk: u16) -> Option<(&'static str, u32)> {
    if let Some(hit) = scancode_to_canonical(make, extended) {
        return Some(hit);
    }
    vk_to_canonical(vk, extended)
}

/// Mapeo CGKeyCode -> (código canónico, HID id).
/// Limitación documentada: macOS solo define hasta F20; F21-F24 no existen
/// en `kVK_*` y no se pueden capturar por tap (vuelven `None` → pasan).
/// El tap decide por esta tabla + allowlist: lo no listado (o no mapeado)
/// pasa intacto; lo listado se traga. Los eventos `key` se emiten siempre.
#[allow(dead_code)]
pub const MAC_MAP: &[(u16, &str, u32)] = &[
    (82, "Numpad0", 0x62),      // kVK_ANSI_Keypad0
    (83, "Numpad1", 0x59),
    (84, "Numpad2", 0x5A),
    (85, "Numpad3", 0x5B),
    (86, "Numpad4", 0x5C),
    (87, "Numpad5", 0x5D),
    (88, "Numpad6", 0x5E),
    (89, "Numpad7", 0x5F),
    (91, "Numpad8", 0x60),
    (92, "Numpad9", 0x61),
    (75, "NumpadDivide", 0x54),   // kVK_ANSI_KeypadDivide
    (67, "NumpadMultiply", 0x55),  // kVK_ANSI_KeypadMultiply
    (78, "NumpadSubtract", 0x56),  // kVK_ANSI_KeypadMinus
    (69, "NumpadAdd", 0x57),       // kVK_ANSI_KeypadPlus
    (76, "NumpadEnter", 0x58),     // kVK_ANSI_KeypadEnter
    (65, "NumpadDecimal", 0x63),   // kVK_ANSI_KeypadDecimal
    (71, "NumLock", 0x53),         // kVK_ANSI_KeypadClear (Clear hace de NumLock)
    (81, "NumpadEquals", 0x67),    // kVK_ANSI_KeypadEquals (numpads extendidos)
    (105, "F13", 0x68),            // kVK_F13
    (107, "F14", 0x69),
    (113, "F15", 0x6A),
    (106, "F16", 0x6B),
    (64, "F17", 0x6C),
    (79, "F18", 0x6D),
    (80, "F19", 0x6E),
    (90, "F20", 0x6F),
    (53, "Escape", 0x29),    // kVK_Escape
    (51, "Backspace", 0x2A), // kVK_Delete ("Delete" de Apple = Backspace)
    (48, "Tab", 0x2B),       // kVK_Tab
    (36, "Enter", 0x28),     // kVK_Return
    (49, "Space", 0x2C),     // kVK_Space
];

#[allow(dead_code)]
pub fn mac_to_canonical(keycode: u16) -> Option<(&'static str, u32)> {
    MAC_MAP
        .iter()
        .find(|(k, _, _)| *k == keycode)
        .map(|(_, code, hid)| (*code, *hid))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn canonical_covers_contract() {
        let names: HashSet<&str> = CANONICAL.iter().map(|(c, _)| *c).collect();
        for n in [
            "Numpad0", "Numpad1", "Numpad2", "Numpad3", "Numpad4", "Numpad5", "Numpad6",
            "Numpad7", "Numpad8", "Numpad9", "NumpadDivide", "NumpadMultiply",
            "NumpadSubtract", "NumpadAdd", "NumpadEnter", "NumpadDecimal", "NumLock",
        ] {
            assert!(names.contains(n), "falta {n}");
        }
        for i in 13..=24 {
            assert!(names.contains(format!("F{i}").as_str()), "falta F{i}");
        }
        for n in ["Escape", "Backspace", "Tab", "Enter", "Space"] {
            assert!(names.contains(n), "falta {n}");
        }
    }

    #[test]
    fn hid_ids_follow_usb_spec() {
        // Valores de referencia de la especificación USB HID (página 0x07).
        assert_eq!(hid_for_code("Numpad1"), Some(0x59));
        assert_eq!(hid_for_code("Numpad0"), Some(0x62));
        assert_eq!(hid_for_code("NumpadDecimal"), Some(0x63));
        assert_eq!(hid_for_code("NumpadEnter"), Some(0x58));
        assert_eq!(hid_for_code("NumLock"), Some(0x53));
        assert_eq!(hid_for_code("F13"), Some(0x68));
        assert_eq!(hid_for_code("F24"), Some(0x73));
        assert_eq!(hid_for_code("Enter"), Some(0x28));
        assert_eq!(hid_for_code("Escape"), Some(0x29));
        // F13-F24 consecutivos: 0x68 + (n-13).
        for i in 13..=24u32 {
            assert_eq!(
                hid_for_code(&format!("F{i}")),
                Some(0x68 + (i - 13)),
                "F{i}"
            );
        }
        // Usage completo del ejemplo corregido: Numpad1 = 0x070059.
        assert_eq!(usage_full(0x59), 0x070059);
        assert_eq!(usage_full(0x59), 458841);
    }

    #[test]
    fn evdev_table_spot_checks() {
        assert_eq!(evdev_to_canonical(79), Some(("Numpad1", 0x59))); // KEY_KP1
        assert_eq!(evdev_to_canonical(96), Some(("NumpadEnter", 0x58))); // KEY_KPENTER
        assert_eq!(evdev_to_canonical(69), Some(("NumLock", 0x53))); // KEY_NUMLOCK
        assert_eq!(evdev_to_canonical(183), Some(("F13", 0x68))); // KEY_F13
        assert_eq!(evdev_to_canonical(194), Some(("F24", 0x73))); // KEY_F24
        assert_eq!(evdev_to_canonical(28), Some(("Enter", 0x28))); // KEY_ENTER
        assert_eq!(evdev_to_canonical(999), None);
    }

    #[test]
    fn vk_table_spot_checks_and_return_split() {
        assert_eq!(vk_to_canonical(0x61, false), Some(("Numpad1", 0x59)));
        assert_eq!(vk_to_canonical(0x6E, false), Some(("NumpadDecimal", 0x63)));
        assert_eq!(vk_to_canonical(0x7C, false), Some(("F13", 0x68)));
        assert_eq!(vk_to_canonical(0x87, false), Some(("F24", 0x73)));
        // VK_RETURN se desdobla por el flag extendido.
        assert_eq!(vk_to_canonical(0x0D, false), Some(("Enter", 0x28)));
        assert_eq!(vk_to_canonical(0x0D, true), Some(("NumpadEnter", 0x58)));
        assert_eq!(vk_to_canonical(0x41, false), None); // 'A' no es del contrato
    }

    #[test]
    fn mac_table_spot_checks() {
        assert_eq!(mac_to_canonical(83), Some(("Numpad1", 0x59)));
        assert_eq!(mac_to_canonical(65), Some(("NumpadDecimal", 0x63)));
        assert_eq!(mac_to_canonical(105), Some(("F13", 0x68)));
        assert_eq!(mac_to_canonical(53), Some(("Escape", 0x29)));
        assert_eq!(mac_to_canonical(81), Some(("NumpadEquals", 0x67)));
        // F21-F24 no existen en macOS.
        assert_eq!(hid_for_code("F21"), Some(0x70));
        assert!(MAC_MAP.iter().all(|(_, c, _)| *c != "F21"));
    }

    #[test]
    fn scancode_table_spot_checks() {
        use super::{hook_hid, scancode_to_canonical};
        // Alfanumérico.
        assert_eq!(scancode_to_canonical(0x1E, false), Some(("KeyA", 0x04)));
        assert_eq!(scancode_to_canonical(0x39, false), Some(("Space", 0x2C)));
        // Enter vs NumpadEnter por extendido (mismo make 0x1C).
        assert_eq!(scancode_to_canonical(0x1C, false), Some(("Enter", 0x28)));
        assert_eq!(scancode_to_canonical(0x1C, true), Some(("NumpadEnter", 0x58)));
        // Numpad.
        assert_eq!(scancode_to_canonical(0x4F, false), Some(("Numpad1", 0x59)));
        assert_eq!(scancode_to_canonical(0x35, true), Some(("NumpadDivide", 0x54)));
        assert_eq!(scancode_to_canonical(0x37, false), Some(("NumpadMultiply", 0x55)));
        // Función + F13-F24.
        assert_eq!(scancode_to_canonical(0x3B, false), Some(("F1", 0x3A)));
        assert_eq!(scancode_to_canonical(0x58, false), Some(("F12", 0x45)));
        assert_eq!(scancode_to_canonical(0x64, false), Some(("F13", 0x68)));
        assert_eq!(scancode_to_canonical(0x6F, false), Some(("F24", 0x73)));
        // Modificadores L/R por extendido.
        assert_eq!(scancode_to_canonical(0x1D, false), Some(("ControlLeft", 0xE0)));
        assert_eq!(scancode_to_canonical(0x1D, true), Some(("ControlRight", 0xE4)));
        // Navegación extendida comparte make con numpad.
        assert_eq!(scancode_to_canonical(0x48, false), Some(("Numpad8", 0x60)));
        assert_eq!(scancode_to_canonical(0x48, true), Some(("ArrowUp", 0x52)));
        // Fallback VK cuando el scancode no existe.
        assert_eq!(hook_hid(0x00, false, 0x61), Some(("Numpad1", 0x59)));
        assert_eq!(hook_hid(0xFF, false, 0x41), None);
        // PrintScreen/Pause no mapeados: pasan siempre.
        assert_eq!(scancode_to_canonical(0xE0, false), None);
    }
}
