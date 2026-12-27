//! Global shortcut capture for the web recorder.
//!
//! The browser cannot see `Print Screen`, `Win`, `Alt+Tab`… (the OS
//! intercepts them first). This thread opens a WS client to the daemon and
//! subscribes to the `hotkey` topic:
//! - On `hotkey.capture-requested { session, timeoutMs }` it installs the
//!   platform low-level hook, which SWALLOWS keys while
//!   recording (suppresses Snipping/Win/…; `Ctrl+Alt+Del` cannot be swallowed by
//!   Windows design) and completes with the first non-modifier key (`Esc`
//!   alone = cancel; `Print Screen` completes on keydown because it does not
//!   reliably send keyup).
//! - The result goes back over REST (`POST /api/v1/hotkey-capture/result`,
//!   same pattern as `post_trigger` in `shortcuts.rs`).
//! - Without platform support (Wayland/no DISPLAY, denied hook, no
//!   accessibility permission on macOS…): returns `{ unsupported: true }`
//!   so the web app falls back to its local browser recorder.
//!
//! The thread is detached and lives as long as the process (like `shortcuts.rs`).
//! One capture at a time: the daemon rejects concurrent sessions (409).

use std::time::Duration;

/// Modifiers in canonical vocabulary (lowercase, same as daemon/web).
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

/// "ctrl" + "printscreen" → "ctrl+printscreen". A single key
/// without modifiers is allowed ("f5", "enter"), like the web recorder.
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

/// Normalizes a key name to the daemon vocabulary (lowercase).
/// `None` = not expressible (keep waiting for another key).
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

/// Result of a capture (platform thread → POST to the daemon).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureResult {
    Combo(String),
    Cancelled,
    TimedOut,
    Unsupported,
}

/// Starts the global capture thread (detached).
pub fn start_capture() {
    std::thread::spawn(|| {
        imp::run();
    });
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod imp {
    use super::*;

    const RECONNECT_WAIT: Duration = Duration::from_secs(5);

    /// WS port discovered via /config (fallback to canonical 3003).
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

    /// Returns the result to the daemon (REST, like `post_trigger`).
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

    /// One WS session: subscribes to the `hotkey` topic and serves requests until
    /// the socket drops (the outer loop reconnects).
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

    /// Extracts `(session, timeoutMs)` from a `hotkey.capture-requested`.
    /// `None` for any other message (other topics' traffic).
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

/// Unsupported platform: the thread does nothing (the daemon expires the
/// session and the web app falls back to its local recorder).
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod imp {
    pub(super) fn run() {
        eprintln!("{}", crate::strings::get("log.capture_unsupported"));
    }
}

// ---------------------------------------------------------------------------
// Platform: blocking capture with key suppression.
// ---------------------------------------------------------------------------

/// Platform entry point (ephemeral thread per request).
#[cfg(windows)]
mod platform {
    use super::{combo_from_parts, normalize_key_name, CaptureResult, Mods};
    use std::time::{Duration, Instant};

    /// VK → canonical name (lowercase). Letters/digits/F1-F24 + specials.
    /// `None` = key not expressible in the daemon vocabulary.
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
        // Numpad: no distinction in the daemon vocabulary (always
        // executable); collapses to the digit.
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

    /// OEM_* (ñ, ç, layout-dependent symbols): best effort via ToUnicode with
    /// the active layout; any single alphanumeric/symbol character counts.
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
                return LRESULT(1); // SUPPRESS leftovers while uninstalling
            }
            match kb.vkCode {
                0xA0 | 0xA1 | 0x10 => s.mods.shift = down,
                0xA2 | 0xA3 | 0x11 => s.mods.ctrl = down,
                0xA4 | 0xA5 | 0x12 => s.mods.alt = down,
                0x5B | 0x5C => s.mods.meta = down,
                _ => {}
            }
            if down {
                // Esc alone = cancel (with modifiers it is a valid combo).
                if kb.vkCode == 0x1B && !s.mods.any() {
                    s.done = Some(CaptureResult::Cancelled);
                } else if !is_modifier_vk(kb.vkCode) {
                    if let Some(name) = key_name_from_vk(kb.vkCode) {
                        s.done = Some(CaptureResult::Combo(combo_from_parts(s.mods, &name)));
                    }
                    // Unexpressible key: keep waiting (with timeout).
                }
            }
        }
        LRESULT(1) // SUPPRESS: nothing reaches the system while recording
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

/// Linux/X11: grabs the keyboard (XGrabKeyboard = suppression) and translates
/// the first KeyPress. Without DISPLAY (pure Wayland…) → Unsupported.
#[cfg(target_os = "linux")]
mod platform {
    use super::{combo_from_parts, normalize_key_name, CaptureResult, Mods};
    use std::time::{Duration, Instant};
    use x11rb::protocol::xproto::KeyButMask;

    // X.h masks (without depending on x11rb's exact ModMask API).
    const SHIFT_MASK: u16 = 1 << 0;
    const CONTROL_MASK: u16 = 1 << 2;
    const ALT_MASK: u16 = 1 << 3; // Mod1
    const META_MASK: u16 = 1 << 6; // Mod4 (Win/Super)

    /// Translates an X11 KeyPress `state` to canonical modifiers.
    /// `KeyButMask` is not compared with integers (`& mask != 0` does not compile):
    /// its `contains` API is used, like macOS's `CGEventFlags::contains`.
    pub fn mods_from_state(state: KeyButMask) -> Mods {
        Mods {
            ctrl: state.contains(CONTROL_MASK),
            alt: state.contains(ALT_MASK),
            shift: state.contains(SHIFT_MASK),
            meta: state.contains(META_MASK),
        }
    }

    /// X11 keysym → canonical name. `None` = modifier or not expressible.
    pub fn keysym_name(keysym: u32) -> Option<String> {
        // Direct printable ASCII (uppercase is lowercased).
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
        // Grab = suppression: while held, keys only reach
        // us (same as the LL hook on Windows).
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
                    // Esc alone = cancel.
                    if ks == 0xff1b && !mods.any() {
                        break CaptureResult::Cancelled;
                    }
                    if let Some(name) = keysym_name(ks) {
                        // Bare modifiers do not complete (wait for the key).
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

/// macOS: session-level CGEventTap (suppression by neutralizing to Null).
/// Without accessibility permission creation fails → Unsupported.
#[cfg(target_os = "macos")]
mod platform {
    use super::{combo_from_parts, CaptureResult, Mods};
    use std::sync::{Mutex, OnceLock};
    use std::time::Duration;

    /// macOS keycode (HID) → canonical name. Mirror of the daemon table.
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

    /// Tap callback (core-graphics 0.23): takes `&CGEvent` and returns
    /// `Option<CGEvent>`. 0.23 cannot return NULL to swallow the key,
    /// so suppression neutralizes the event to `Null`
    /// (the system ignores Null events) and returns `None`
    /// (the wrapper forwards the already-neutralized event).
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
        // ALWAYS SUPPRESS during capture (bare modifiers too).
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
        // Timeout: stop the runloop from another thread (CFRunLoopStop is safe).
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
        // Bare modifiers do not complete.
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
        // Mod1 = Alt, Mod4 = Win/Super (X.h masks).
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
