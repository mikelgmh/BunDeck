//! Captura global de atajos para la grabadora de la web.
//!
//! El navegador no puede ver `Impr Pant`, `Win`, `Alt+Tab`… (el SO los
//! intercepta antes). Este hilo abre un cliente WS contra el daemon y se
//! suscribe al topic `hotkey`:
//! - Al llegar `hotkey.capture-requested { session, timeoutMs }` instala el
//!   hook de bajo nivel de la plataforma, que TRAGA las teclas mientras se
//!   graba (suprime Recortes/Win/…; `Ctrl+Alt+Supr` es intragable por diseño
//!   de Windows) y completa con la primera tecla no-modificadora (`Esc`
//!   sola = cancelar; `Impr Pant` completa en el keydown porque no manda
//!   keyup de forma fiable).
//! - El resultado vuelve por REST (`POST /api/v1/hotkey-capture/result`,
//!   mismo patrón que `post_trigger` en `shortcuts.rs`).
//! - Sin soporte en la plataforma (Wayland/sin DISPLAY, hook denegado, sin
//!   permiso de accesibilidad en macOS…): devuelve `{ unsupported: true }`
//!   para que la web caiga a su grabador local del navegador.
//!
//! El hilo es detached y vive lo que el proceso (igual que `shortcuts.rs`).
//! Una captura cada vez: el daemon rechaza sesiones concurrentes (409).

use std::time::Duration;

/// Modificadores en vocabulario canónico (minúsculas, igual que daemon/web).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Mods {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
}

impl Mods {
    fn any(self) -> bool {
        self.ctrl || self.alt || self.shift || self.meta
    }
}

/// "ctrl" + "printscreen" → "ctrl+printscreen". Se permite una sola tecla
/// sin modificadores ("f5", "enter"), igual que el grabador de la web.
pub fn combo_from_parts(m: Mods, key: &str) -> String {
    let mut parts: Vec<&str> = Vec::with_capacity(5);
    if m.ctrl {
        parts.push("ctrl");
    }
    if m.alt {
        parts.push("alt");
    }
    if m.shift {
        parts.push("shift");
    }
    if m.meta {
        parts.push("meta");
    }
    parts.push(key);
    parts.join("+")
}

/// Normaliza un nombre de tecla al vocabulario del daemon (minúsculas).
/// `None` = no expresable (se sigue esperando otra tecla).
pub fn normalize_key_name(raw: &str) -> Option<String> {
    let k = raw.trim().to_lowercase();
    if k.is_empty() {
        return None;
    }
    if k.chars().count() == 1 {
        return Some(k);
    }
    Some(
        match k.as_str() {
            "snapshot" | "prtsc" | "print" => "printscreen",
            "return" => "enter",
            "del" => "del",
            "apps" | "menu" => "contextmenu",
            "pgup" => "pageup",
            "pgdn" => "pagedown",
            "spacebar" => "space",
            _ => return Some(k),
        }
        .to_string(),
    )
}

/// Resultado de una captura (hilo de plataforma → POST al daemon).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureResult {
    Combo(String),
    Cancelled,
    TimedOut,
    Unsupported,
}

/// Arranca el hilo de captura global (detached).
pub fn start_capture() {
    std::thread::spawn(|| {
        imp::run();
    });
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod imp {
    use super::*;

    const RECONNECT_WAIT: Duration = Duration::from_secs(5);

    /// Puerto WS descubierto vía /config (fallback al canónico 3003).
    fn ws_port() -> u16 {
        let url = format!("http://127.0.0.1:{}/config", crate::monitor::api_port());
        let agent: ureq::Agent = ureq::Agent::new_with_config(
            ureq::Agent::config_builder()
                .timeout_connect(Some(Duration::from_millis(1500)))
                .timeout_per_read(Some(Duration::from_millis(1500)))
                .timeout_per_write(Some(Duration::from_millis(1500)))
                .build(),
        );
        if let Ok(mut res) = agent.get(&url).call() {
            if let Ok(v) = res.body_mut().read_json::<serde_json::Value>() {
                if let Some(p) = v.get("wsPort").and_then(|p| p.as_u64()) {
                    if p > 0 && p < 65536 {
                        return p as u16;
                    }
                }
            }
        }
        3003
    }

    fn api_base() -> String {
        format!("http://127.0.0.1:{}", crate::monitor::api_port())
    }

    /// Devuelve el resultado al daemon (REST, como `post_trigger`).
    fn post_result(session: &str, result: &CaptureResult) -> bool {
        let body = match result {
            CaptureResult::Combo(combo) => serde_json::json!({ "session": session, "combo": combo }),
            CaptureResult::Cancelled | CaptureResult::TimedOut => {
                serde_json::json!({ "session": session, "cancelled": true })
            }
            CaptureResult::Unsupported => serde_json::json!({ "session": session, "unsupported": true }),
        };
        let agent: ureq::Agent = ureq::Agent::new_with_config(
            ureq::Agent::config_builder()
                .timeout_connect(Some(Duration::from_millis(2000)))
                .timeout_per_read(Some(Duration::from_millis(2000)))
                .timeout_per_write(Some(Duration::from_millis(2000)))
                .build(),
        );
        agent
            .post(&format!("{}/api/v1/hotkey-capture/result", api_base()))
            .send_json(body)
            .is_ok()
    }

    pub(super) fn run() {
        loop {
            if let Err(e) = ws_session() {
                eprintln!(
                    "{}",
                    crate::strings::format("log.capture_ws_error", &[("error", &e)])
                );
            }
            std::thread::sleep(RECONNECT_WAIT);
        }
    }

    /// Una sesión WS: suscribe al topic `hotkey` y atiende peticiones hasta
    /// que el socket caiga (el bucle exterior reconecta).
    fn ws_session() -> Result<(), String> {
        use tungstenite::Message;
        let url = format!("ws://127.0.0.1:{}/", ws_port());
        let (mut socket, _) =
            tungstenite::connect(url.as_str()).map_err(|e| format!("connect {url}: {e}"))?;
        socket
            .send(Message::Text(
                serde_json::json!({ "type": "subscribe", "payload": { "topics": ["hotkey"] } }).to_string().into(),
            ))
            .map_err(|e| format!("subscribe: {e}"))?;
        loop {
            let msg = socket.read().map_err(|e| format!("read: {e}"))?;
            match msg {
                Message::Text(text) => {
                    if let Some((session, timeout_ms)) = parse_request(&text) {
                        let res = super::platform::capture_blocking(Duration::from_millis(timeout_ms));
                        match &res {
                            CaptureResult::Combo(combo) => eprintln!(
                                "{}",
                                crate::strings::format(
                                    "log.capture_done",
                                    &[("session", &session), ("combo", combo)]
                                )
                            ),
                            _ => eprintln!(
                                "{}",
                                crate::strings::format(
                                    "log.capture_finished",
                                    &[("session", &session), ("status", &format!("{res:?}"))]
                                )
                            ),
                        }
                        if !post_result(&session, &res) {
                            eprintln!(
                                "{}",
                                crate::strings::format("log.capture_post_failed", &[("session", &session)])
                            );
                        }
                    }
                }
                Message::Ping(data) => {
                    let _ = socket.send(Message::Pong(data));
                }
                Message::Close(_) => return Err("daemon closed the connection".to_string()),
                _ => {}
            }
        }
    }

    /// Extrae `(session, timeoutMs)` de un `hotkey.capture-requested`.
    /// `None` para cualquier otro mensaje (tráfico del resto de topics).
    fn parse_request(text: &str) -> Option<(String, u64)> {
        let v: serde_json::Value = serde_json::from_str(text).ok()?;
        if v.get("type")?.as_str()? != "hotkey.capture-requested" {
            return None;
        }
        let p = v.get("payload")?;
        let session = p.get("session")?.as_str()?.to_string();
        if session.is_empty() {
            return None;
        }
        let timeout_ms = p.get("timeoutMs").and_then(|t| t.as_u64()).unwrap_or(15000);
        Some((session, timeout_ms.clamp(1000, 60000)))
    }

    #[cfg(test)]
    mod tests {
        use super::parse_request;

        #[test]
        fn ignora_otro_trafico_ws() {
            assert_eq!(parse_request(r#"{"type":"connected","payload":{}}"#), None);
            assert_eq!(
                parse_request(r#"{"type":"shortcut.triggered","payload":{"id":"x"}}"#),
                None
            );
            assert_eq!(parse_request("no-json"), None);
        }

        #[test]
        fn extrae_sesion_y_clampa_timeout() {
            let (s, t) = parse_request(
                r#"{"type":"hotkey.capture-requested","payload":{"session":"abc","timeoutMs":5000}}"#,
            )
            .unwrap();
            assert_eq!((s.as_str(), t), ("abc", 5000));
            let (_, t) = parse_request(
                r#"{"type":"hotkey.capture-requested","payload":{"session":"abc","timeoutMs":999999}}"#,
            )
            .unwrap();
            assert_eq!(t, 60000);
        }
    }
}

/// Sin plataforma soportada: el hilo no hace nada (el daemon expira la
/// sesión y la web cae a su grabador local).
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod imp {
    pub(super) fn run() {
        eprintln!("{}", crate::strings::get("log.capture_unsupported"));
    }
}

// ---------------------------------------------------------------------------
// Plataforma: captura bloqueante con supresión de teclas.
// ---------------------------------------------------------------------------

/// Punto de entrada de la plataforma (hilo efímero por petición).
#[cfg(windows)]
mod platform {
    use super::{combo_from_parts, normalize_key_name, CaptureResult, Mods};
    use std::time::{Duration, Instant};

    /// VK → nombre canónico (minúsculas). Letras/dígitos/F1-F24 + especiales.
    /// `None` = tecla no expresable con el vocabulario del daemon.
    pub fn key_name_from_vk(vk: u32) -> Option<String> {
        if (0x41..=0x5A).contains(&vk) {
            return Some(((vk as u8).to_ascii_lowercase() as char).to_string());
        }
        if (0x30..=0x39).contains(&vk) {
            return Some(((vk as u8) as char).to_string());
        }
        if (0x70..=0x87).contains(&vk) {
            return Some(format!("f{}", vk - 0x6F));
        }
        // Numpad: sin distinción en el vocabulario del daemon (siempre
        // ejecutable); se colapsa al dígito.
        if (0x60..=0x69).contains(&vk) {
            return Some(((vk - 0x60 + 0x30) as u8 as char).to_string());
        }
        let name: &str = match vk {
            0x0D => "enter",
            0x09 => "tab",
            0x20 => "space",
            0x08 => "backspace",
            0x2E => "delete",
            0x1B => "escape",
            0x25 => "left",
            0x26 => "up",
            0x27 => "right",
            0x28 => "down",
            0x24 => "home",
            0x23 => "end",
            0x21 => "pageup",
            0x22 => "pagedown",
            0x2D => "insert",
            0x2C => "printscreen",
            0x91 => "scrolllock",
            0x13 => "pause",
            0x14 => "capslock",
            0x90 => "numlock",
            0x5D => "contextmenu",
            _ => return oem_char(vk),
        };
        Some(name.to_string())
    }

    /// OEM_* (ñ, ç, símbolos según layout): mejor esfuerzo vía ToUnicode con
    /// el layout activo; un solo carácter alfanumérico/simbolo vale.
    fn oem_char(vk: u32) -> Option<String> {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetKeyboardLayout, GetKeyboardState, MapVirtualKeyW, ToUnicodeEx, MAPVK_VK_TO_VSC_EX,
        };
        unsafe {
            let layout = GetKeyboardLayout(0);
            let scancode = MapVirtualKeyW(vk, MAPVK_VK_TO_VSC_EX);
            if scancode == 0 {
                return None;
            }
            let mut state = [0u8; 256];
            if GetKeyboardState(&mut state).is_err() {
                return None;
            }
            let mut buf = [0u16; 8];
            let n = ToUnicodeEx(vk, scancode, &state, &mut buf, 0, Some(layout));
            if n == 1 {
                if let Some(c) = char::decode_utf16([buf[0]]).next().and_then(|r| r.ok()) {
                    if c.is_alphanumeric() || c.is_ascii_punctuation() {
                        return normalize_key_name(&c.to_lowercase().to_string());
                    }
                }
            }
            None
        }
    }

    fn is_modifier_vk(vk: u32) -> bool {
        matches!(
            vk,
            0x10 | 0x11 | 0x12 | 0xA0 | 0xA1 | 0xA2 | 0xA3 | 0xA4 | 0xA5 | 0x5B | 0x5C
        )
    }

    struct Shared {
        mods: Mods,
        done: Option<CaptureResult>,
    }

    static STATE: std::sync::Mutex<Shared> = std::sync::Mutex::new(Shared {
        mods: Mods {
            ctrl: false,
            alt: false,
            shift: false,
            meta: false,
        },
        done: None,
    });

    fn reset_state() {
        if let Ok(mut s) = STATE.lock() {
            s.mods = Mods::default();
            s.done = None;
        }
    }

    unsafe extern "system" fn hook_proc(
        ncode: i32,
        wparam: windows::Win32::Foundation::WPARAM,
        lparam: windows::Win32::Foundation::LPARAM,
    ) -> windows::Win32::Foundation::LRESULT {
        use windows::Win32::Foundation::LRESULT;
        use windows::Win32::UI::WindowsAndMessaging::{
            CallNextHookEx, HHOOK, HC_ACTION, KBDLLHOOKSTRUCT, WM_KEYDOWN, WM_SYSKEYDOWN,
        };
        if ncode != HC_ACTION as i32 {
            return CallNextHookEx(Some(HHOOK(std::ptr::null_mut())), ncode, wparam, lparam);
        }
        let kb = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        let down = wparam.0 as u32 == WM_KEYDOWN || wparam.0 as u32 == WM_SYSKEYDOWN;
        if let Ok(mut s) = STATE.lock() {
            if s.done.is_some() {
                return LRESULT(1); // SUPRIMIR restos mientras se desinstala
            }
            match kb.vkCode {
                0xA0 | 0xA1 | 0x10 => s.mods.shift = down,
                0xA2 | 0xA3 | 0x11 => s.mods.ctrl = down,
                0xA4 | 0xA5 | 0x12 => s.mods.alt = down,
                0x5B | 0x5C => s.mods.meta = down,
                _ => {}
            }
            if down {
                // Esc solo = cancelar (con modificadores es un combo válido).
                if kb.vkCode == 0x1B && !s.mods.any() {
                    s.done = Some(CaptureResult::Cancelled);
                } else if !is_modifier_vk(kb.vkCode) {
                    if let Some(name) = key_name_from_vk(kb.vkCode) {
                        s.done = Some(CaptureResult::Combo(combo_from_parts(s.mods, &name)));
                    }
                    // Tecla no expresable: se sigue esperando (con timeout).
                }
            }
        }
        LRESULT(1) // SUPRIMIR: nada llega al sistema mientras se graba
    }

    pub(super) fn capture_blocking(timeout: Duration) -> CaptureResult {
        use windows::Win32::Foundation::{HINSTANCE, HWND};
        use windows::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows::Win32::UI::WindowsAndMessaging::*;
        reset_state();
        unsafe {
            let hook = SetWindowsHookExW(
                WH_KEYBOARD_LL,
                Some(hook_proc),
                Some(HINSTANCE(GetModuleHandleW(None).map(|h| h.0).unwrap_or(std::ptr::null_mut()))),
                0,
            );
            let hook = match hook {
                Ok(h) => h,
                Err(_) => return CaptureResult::Unsupported,
            };
            let deadline = Instant::now() + timeout;
            loop {
                if let Ok(s) = STATE.lock() {
                    if s.done.is_some() {
                        break;
                    }
                }
                if Instant::now() >= deadline {
                    if let Ok(mut s) = STATE.lock() {
                        if s.done.is_none() {
                            s.done = Some(CaptureResult::TimedOut);
                        }
                    }
                    break;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                let ms = remaining.as_millis().min(u32::MAX as u128) as u32;
                let _ = MsgWaitForMultipleObjects(None, false, ms, QS_ALLINPUT);
                let mut msg: MSG = std::mem::zeroed();
                while PeekMessageW(&mut msg, Some(HWND(std::ptr::null_mut())), 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
            let _ = UnhookWindowsHookEx(hook);
            STATE
                .lock()
                .ok()
                .and_then(|mut s| s.done.take())
                .unwrap_or(CaptureResult::TimedOut)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::key_name_from_vk;
        use crate::capture::{combo_from_parts, Mods};

        #[test]
        fn vk_basicos() {
            assert_eq!(key_name_from_vk(0x41), Some("a".to_string()));
            assert_eq!(key_name_from_vk(0x5A), Some("z".to_string()));
            assert_eq!(key_name_from_vk(0x30), Some("0".to_string()));
            assert_eq!(key_name_from_vk(0x70), Some("f1".to_string()));
            assert_eq!(key_name_from_vk(0x87), Some("f24".to_string()));
            assert_eq!(key_name_from_vk(0x2C), Some("printscreen".to_string()));
            assert_eq!(key_name_from_vk(0x25), Some("left".to_string()));
            assert_eq!(key_name_from_vk(0x0D), Some("enter".to_string()));
            assert_eq!(key_name_from_vk(0x60), Some("0".to_string()));
        }

        #[test]
        fn combo_con_printscreen() {
            let m = Mods { ctrl: true, alt: false, shift: false, meta: false };
            assert_eq!(combo_from_parts(m, "printscreen"), "ctrl+printscreen");
        }
    }
}

/// Linux/X11: agarra el teclado (XGrabKeyboard = supresión) y traduce el
/// primer KeyPress. Sin DISPLAY (Wayland puro…) → Unsupported.
#[cfg(target_os = "linux")]
mod platform {
    use super::{combo_from_parts, normalize_key_name, CaptureResult, Mods};
    use std::time::{Duration, Instant};
    use x11rb::protocol::xproto::KeyButMask;

    // Máscaras de X.h (sin depender de la API exacta de ModMask de x11rb).
    const SHIFT_MASK: u16 = 1 << 0;
    const CONTROL_MASK: u16 = 1 << 2;
    const ALT_MASK: u16 = 1 << 3; // Mod1
    const META_MASK: u16 = 1 << 6; // Mod4 (Win/Super)

    /// Traduce el `state` de un KeyPress X11 a modificadores canónicos.
    /// `KeyButMask` no se compara con enteros (`& mask != 0` no compila):
    /// se usa su API `contains`, como el `CGEventFlags::contains` de macOS.
    pub fn mods_from_state(state: KeyButMask) -> Mods {
        Mods {
            ctrl: state.contains(CONTROL_MASK),
            alt: state.contains(ALT_MASK),
            shift: state.contains(SHIFT_MASK),
            meta: state.contains(META_MASK),
        }
    }

    /// Keysym X11 → nombre canónico. `None` = modificador o no expresable.
    pub fn keysym_name(keysym: u32) -> Option<String> {
        // ASCII imprimible directo (las mayúsculas se minusculizan).
        if (0x20..=0x7e).contains(&keysym) {
            let c = keysym as u8 as char;
            return normalize_key_name(&c.to_lowercase().to_string());
        }
        let name: &str = match keysym {
            0xff08 => "backspace",
            0xff09 => "tab",
            0xff0d => "enter",
            0xff1b => "escape",
            0xff63 => "insert",
            0xffff => "delete",
            0xff50 => "home",
            0xff51 => "left",
            0xff52 => "up",
            0xff53 => "right",
            0xff54 => "down",
            0xff55 => "pageup",
            0xff56 => "pagedown",
            0xff57 => "end",
            0xff61 => "printscreen",
            0xff14 => "scrolllock",
            0xff13 => "pause",
            0xffe5 => "capslock",
            0xff7f => "numlock",
            0xff67 => "contextmenu",
            0xffbe..=0xffd5 => return Some(format!("f{}", keysym - 0xffbe + 1)),
            _ => return None,
        };
        Some(name.to_string())
    }

    pub(super) fn capture_blocking(timeout: Duration) -> CaptureResult {
        use x11rb::connection::Connection;
        use x11rb::protocol::xproto::{ConnectionExt, GrabMode, GrabStatus};
        use x11rb::protocol::Event;
        use x11rb::CURRENT_TIME;

        let display = std::env::var("DISPLAY").ok().filter(|s| !s.is_empty());
        let display = match display {
            Some(d) => d,
            None => return CaptureResult::Unsupported,
        };
        let (conn, screen) = match x11rb::connect(Some(display.as_str())) {
            Ok(t) => t,
            Err(_) => return CaptureResult::Unsupported,
        };
        let root = match conn.setup().roots.get(screen) {
            Some(s) => s.root,
            None => return CaptureResult::Unsupported,
        };
        // Grab = supresión: mientras dura, las teclas solo nos llegan a
        // nosotros (igual que el hook LL en Windows).
        let grabbed = conn
            .grab_keyboard(false, root, CURRENT_TIME, GrabMode::ASYNC, GrabMode::ASYNC)
            .ok()
            .and_then(|c| c.reply().ok())
            .map(|r| r.status == GrabStatus::SUCCESS)
            .unwrap_or(false);
        if !grabbed {
            return CaptureResult::Unsupported;
        }
        let _ = conn.flush();
        let deadline = Instant::now() + timeout;
        let outcome = loop {
            if Instant::now() >= deadline {
                break CaptureResult::TimedOut;
            }
            let ev = match conn.poll_for_event() {
                Ok(e) => e,
                Err(_) => break CaptureResult::Unsupported,
            };
            match ev {
                Some(Event::KeyPress(e)) => {
                    let mods = mods_from_state(e.state);
                    let shift = mods.shift;
                    let keysyms = conn
                        .get_keyboard_mapping(e.detail, 1)
                        .ok()
                        .and_then(|c| c.reply().ok())
                        .map(|r| r.keysyms)
                        .unwrap_or_default();
                    let ks = if shift && keysyms.len() > 1 {
                        keysyms[1]
                    } else {
                        keysyms.first().copied().unwrap_or(0)
                    };
                    // Esc solo = cancelar.
                    if ks == 0xff1b && !mods.any() {
                        break CaptureResult::Cancelled;
                    }
                    if let Some(name) = keysym_name(ks) {
                        // Los modificadores puros no completan (se espera la tecla).
                        break CaptureResult::Combo(combo_from_parts(mods, &name));
                    }
                }
                _ => std::thread::sleep(Duration::from_millis(5)),
            }
        };
        let _ = conn.ungrab_keyboard(CURRENT_TIME);
        outcome
    }
}

/// macOS: CGEventTap a nivel de sesión (supresión neutralizando a Null).
/// Sin permiso de accesibilidad la creación falla → Unsupported.
#[cfg(target_os = "macos")]
mod platform {
    use super::{combo_from_parts, CaptureResult, Mods};
    use std::sync::{Mutex, OnceLock};
    use std::time::Duration;

    /// Keycode macOS (HID) → nombre canónico. Espejo de la tabla del daemon.
    pub fn mac_key_name(code: u32) -> Option<String> {
        let name: &str = match code {
            0 => "a", 1 => "s", 2 => "d", 3 => "f", 4 => "h", 5 => "g", 6 => "z",
            7 => "x", 8 => "c", 9 => "v", 11 => "b", 12 => "q", 13 => "w",
            14 => "e", 15 => "r", 16 => "y", 17 => "t", 18 => "1", 19 => "2",
            20 => "3", 21 => "4", 22 => "6", 23 => "5", 24 => "=", 25 => "9",
            26 => "7", 27 => "-", 28 => "8", 29 => "0", 30 => "]", 31 => "o",
            32 => "u", 33 => "[", 34 => "i", 35 => "p", 36 => "enter", 37 => "l",
            38 => "j", 39 => "'", 40 => "k", 41 => ";", 42 => "\\", 43 => ",",
            44 => "/", 45 => "n", 46 => "m", 47 => ".", 48 => "tab", 49 => "space",
            50 => "`", 51 => "backspace", 53 => "escape",
            96 => "f5", 97 => "f6", 98 => "f7", 99 => "f3", 100 => "f8",
            101 => "f9", 103 => "f11", 105 => "f13", 106 => "f16", 107 => "f14",
            109 => "f10", 111 => "f12", 113 => "f15", 118 => "f4", 120 => "f2",
            122 => "f1", 64 => "f17", 79 => "f18", 80 => "f19", 90 => "f20",
            123 => "left", 124 => "right", 125 => "down", 126 => "up",
            114 => "insert", 115 => "home", 116 => "pageup", 117 => "delete",
            119 => "end", 121 => "pagedown",
            _ => return None,
        };
        Some(name.to_string())
    }

    fn is_modifier_code(code: u32) -> bool {
        matches!(code, 54 | 55 | 56 | 57 | 58 | 59 | 60 | 61 | 62 | 63)
    }

    static OUTCOME: OnceLock<Mutex<Option<CaptureResult>>> = OnceLock::new();
    fn slot() -> &'static Mutex<Option<CaptureResult>> {
        OUTCOME.get_or_init(|| Mutex::new(None))
    }

    /// Callback del tap (core-graphics 0.23): recibe `&CGEvent` y devuelve
    /// `Option<CGEvent>`. 0.23 no permite devolver NULL para tragar la tecla,
    /// así que la supresión se hace neutralizando el evento a `Null`
    /// (el sistema ignora los eventos Null) y devolviendo `None`
    /// (el wrapper reenvía el evento ya neutralizado).
    fn tap_callback(
        _proxy: core_graphics::event::CGEventTapProxy,
        _etype: core_graphics::event::CGEventType,
        event: &core_graphics::event::CGEvent,
    ) -> Option<core_graphics::event::CGEvent> {
        use core_graphics::event::{CGEventFlags, CGEventType, EventField};
        let code = event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE) as u32;
        let flags = event.get_flags();
        let mods = Mods {
            ctrl: flags.contains(CGEventFlags::CGEventFlagControl),
            alt: flags.contains(CGEventFlags::CGEventFlagAlternate),
            shift: flags.contains(CGEventFlags::CGEventFlagShift),
            meta: flags.contains(CGEventFlags::CGEventFlagCommand),
        };
        if code == 53 && !mods.any() {
            *slot().lock().unwrap() = Some(CaptureResult::Cancelled);
            core_foundation::runloop::CFRunLoop::get_current().stop();
        } else if !is_modifier_code(code) {
            if let Some(name) = mac_key_name(code) {
                *slot().lock().unwrap() = Some(CaptureResult::Combo(combo_from_parts(mods, &name)));
                core_foundation::runloop::CFRunLoop::get_current().stop();
            }
        }
        // SUPRIMIR siempre durante la captura (también modificadores puros).
        event.set_type(CGEventType::Null);
        None
    }

    pub(super) fn capture_blocking(timeout: Duration) -> CaptureResult {
        use core_foundation::runloop::{kCFRunLoopCommonModes, CFRunLoop};
        use core_graphics::event::{
            CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType,
        };
        *slot().lock().unwrap() = None;
        let tap = match CGEventTap::new(
            CGEventTapLocation::Session,
            CGEventTapPlacement::HeadInsertEventTap,
            CGEventTapOptions::Default,
            vec![CGEventType::KeyDown],
            tap_callback,
        ) {
            Ok(t) => t,
            Err(_) => return CaptureResult::Unsupported,
        };
        tap.enable();
        let source = match tap.mach_port.create_runloop_source(0) {
            Ok(s) => s,
            Err(_) => return CaptureResult::Unsupported,
        };
        let rl = CFRunLoop::get_current();
        rl.add_source(&source, unsafe { kCFRunLoopCommonModes });
        // Timeout: para el runloop desde otro hilo (CFRunLoopStop es seguro).
        let rl_timeout = rl.clone();
        std::thread::spawn(move || {
            std::thread::sleep(timeout);
            rl_timeout.stop();
        });
        CFRunLoop::run_current();
        slot().lock().unwrap().take().unwrap_or(CaptureResult::TimedOut)
    }
}

#[cfg(test)]
mod tests {
    use super::{combo_from_parts, normalize_key_name, Mods};

    #[test]
    fn combo_ordena_modificadores() {
        let m = Mods { ctrl: true, alt: true, shift: true, meta: true };
        assert_eq!(combo_from_parts(m, "p"), "ctrl+alt+shift+meta+p");
        assert_eq!(combo_from_parts(Mods::default(), "f5"), "f5");
    }

    #[test]
    fn normaliza_nombres() {
        assert_eq!(normalize_key_name("A"), Some("a".to_string()));
        assert_eq!(normalize_key_name("PrintScreen"), Some("printscreen".to_string()));
        assert_eq!(normalize_key_name("Snapshot"), Some("printscreen".to_string()));
        assert_eq!(normalize_key_name("Return"), Some("enter".to_string()));
        assert_eq!(normalize_key_name("ArrowLeft"), Some("arrowleft".to_string()));
        assert_eq!(normalize_key_name(""), None);
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn keysym_basicos() {
        use super::platform::keysym_name;
        assert_eq!(keysym_name(0x61), Some("a".to_string()));
        assert_eq!(keysym_name(0x41), Some("a".to_string()));
        assert_eq!(keysym_name(0xff61), Some("printscreen".to_string()));
        assert_eq!(keysym_name(0xffbe), Some("f1".to_string()));
        assert_eq!(keysym_name(0xff1b), Some("escape".to_string()));
        // Modificadores puros no completan.
        assert_eq!(keysym_name(0xffe1), None);
        assert_eq!(keysym_name(0xffe3), None);
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn mods_from_state_basicos() {
        use super::platform::mods_from_state;
        use x11rb::protocol::xproto::KeyButMask;
        assert_eq!(mods_from_state(KeyButMask::default()), Mods::default());
        assert_eq!(
            mods_from_state(KeyButMask::CONTROL),
            Mods { ctrl: true, ..Default::default() }
        );
        // Mod1 = Alt, Mod4 = Win/Super (máscaras de X.h).
        assert_eq!(
            mods_from_state(KeyButMask::MOD1),
            Mods { alt: true, ..Default::default() }
        );
        assert_eq!(
            mods_from_state(KeyButMask::SHIFT),
            Mods { shift: true, ..Default::default() }
        );
        assert_eq!(
            mods_from_state(KeyButMask::MOD4),
            Mods { meta: true, ..Default::default() }
        );
        assert_eq!(
            mods_from_state(KeyButMask::CONTROL | KeyButMask::SHIFT),
            Mods { ctrl: true, shift: true, ..Default::default() }
        );
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn mac_basicos() {
        use super::platform::mac_key_name;
        assert_eq!(mac_key_name(0), Some("a".to_string()));
        assert_eq!(mac_key_name(53), Some("escape".to_string()));
        assert_eq!(mac_key_name(122), Some("f1".to_string()));
        assert_eq!(mac_key_name(123), Some("left".to_string()));
    }
}
