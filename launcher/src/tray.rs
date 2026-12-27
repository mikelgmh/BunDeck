//! Launcher tray icon (system tray) — Windows ONLY.
//!
//! The tray belongs solely to the launcher (the daemon has no tray of its own).
//! Clicking it opens the web panel in the browser. The menu can
//! manage the daemon (start/stop/restart), check for updates
//! and quit (stops the daemon and closes the launcher).
//!
//! Direct Win32 implementation (`Shell_NotifyIconW`) on a hidden HWND
//! with its own message loop on a dedicated thread. Events travel
//! to the main thread over an `mpsc` it blocks on.
//!
//! No GPUI window: this tray is the launcher's whole UI. The visual panel
//! lives on the web (`SettingsDialog` → System section + `SystemUpdateDialog`).

use std::sync::mpsc::{self, Receiver};

const MENU_OPEN: usize = 1;
const MENU_START: usize = 2;
const MENU_STOP: usize = 3;
const MENU_RESTART: usize = 4;
const MENU_UPDATE: usize = 5;
const MENU_QUIT: usize = 6;

/// Tray events towards the main thread.
#[derive(Debug, Clone)]
pub enum TrayEvent {
    /// Left click or "Abrir en la web": open the dashboard in the browser.
    OpenPanel,
    /// "Iniciar": start the managed daemon (retries until it is up).
    StartDaemon,
    /// "Detener": ask the daemon to shut down.
    StopDaemon,
    /// "Reiniciar": stop and start the daemon again.
    RestartDaemon,
    /// "Buscar actualizaciones": background check + download.
    CheckUpdates,
    /// "Salir": stops the daemon and closes the launcher.
    Quit,
    /// Virtual Deck submenu (item 241): spawn/show this deck now.
    VirtualDeckShow(String),
    /// Virtual Deck submenu: hide == stop the process (no hidden mode).
    VirtualDeckHide(String),
    /// Virtual Deck submenu: toggle always-on-top (persist + restart).
    VirtualDeckToggleTop(String),
    /// Virtual Deck submenu: quit this deck's process only.
    VirtualDeckStop(String),
}

/// One ready-to-render Virtual Deck tray item (pure; both the Win32
/// popup menu and the macOS menu are built from this list).
#[derive(Debug, Clone)]
pub struct VdTrayItem {
    pub label: String,
    pub checked: bool,
    pub enabled: bool,
    pub event: TrayEvent,
}

/// Builds the per-deck tray items from a supervisor snapshot:
/// Show/Hide toggle, Always-on-top check, Quit (only while running).
pub fn vd_tray_items(
    snapshot: &[(crate::virtual_deck_supervisor::VirtualDeckDefinition, bool)],
) -> Vec<VdTrayItem> {
    let mut out = Vec::new();
    for (def, running) in snapshot {
        let show_label = crate::strings::get(if *running { "tray.vd_hide" } else { "tray.vd_show" });
        out.push(VdTrayItem {
            label: format!("{}: {}", def.name, show_label),
            checked: false,
            enabled: true,
            event: if *running {
                TrayEvent::VirtualDeckHide(def.id.clone())
            } else {
                TrayEvent::VirtualDeckShow(def.id.clone())
            },
        });
        out.push(VdTrayItem {
            label: format!("{}: {}", def.name, crate::strings::get("tray.vd_always_on_top")),
            checked: def.always_on_top,
            enabled: true,
            event: TrayEvent::VirtualDeckToggleTop(def.id.clone()),
        });
        out.push(VdTrayItem {
            label: format!("{}: {}", def.name, crate::strings::get("tray.vd_quit")),
            checked: false,
            enabled: *running,
            event: TrayEvent::VirtualDeckStop(def.id.clone()),
        });
    }
    out
}

fn menu_event(command: usize) -> Option<TrayEvent> {
    match command {
        MENU_OPEN => Some(TrayEvent::OpenPanel),
        MENU_START => Some(TrayEvent::StartDaemon),
        MENU_STOP => Some(TrayEvent::StopDaemon),
        MENU_RESTART => Some(TrayEvent::RestartDaemon),
        MENU_UPDATE => Some(TrayEvent::CheckUpdates),
        MENU_QUIT => Some(TrayEvent::Quit),
        _ => None,
    }
}

/// Transient notices (balloons) next to the tray icon.
#[derive(Clone, Copy)]
pub struct TrayNotifier {
    hwnd_raw: isize,
}

impl TrayNotifier {
    /// Info balloon ("checking…", "up to date", "ready", errors).
    /// Without an HWND (non-Windows or icon not created) it does nothing.
    pub fn balloon(&self, title: &str, body: &str) {
        #[cfg(windows)]
        imp::balloon(self.hwnd_raw, title, body);
        #[cfg(not(windows))]
        let _ = (title, body);
    }
}

/// Control to shut down the tray thread cleanly.
pub struct TrayCtl {
    hwnd_raw: isize,
    thread: Option<std::thread::JoinHandle<()>>,
    shutdown_msg: u32,
    /// macOS menu-bar icon (dropping it removes it).
    #[cfg(target_os = "macos")]
    tray: Option<tray_icon::TrayIcon>,
}

impl TrayCtl {
    /// Balloon notifier (transient notices next to the icon).
    /// `Copy + Send`: can be shared with the background thread. Without
    /// an HWND (non-Windows or icon not created) balloons are no-ops.
    pub fn notifier(&self) -> TrayNotifier {
        TrayNotifier {
            hwnd_raw: self.hwnd_raw,
        }
    }
}

impl TrayCtl {
    /// Removes the icon and ends the tray thread (blocks until it exits).
    pub fn shutdown(mut self) {
        #[cfg(target_os = "macos")]
        {
            // Dropping the TrayIcon removes the menu-bar icon.
            // Runs on the main thread (called by the tao loop).
            self.tray.take();
        }
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::PostMessageW;
            if self.hwnd_raw != 0 {
                unsafe {
                    let _ = PostMessageW(
                        Some(HWND(self.hwnd_raw as *mut _)),
                        self.shutdown_msg,
                        WPARAM(0),
                        LPARAM(0),
                    );
                }
            }
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::TrayEvent;
    use crate::strings;
    use std::ptr::null_mut;
    use std::sync::mpsc::Sender;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Shell::{
        Shell_NotifyIconW, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_INFO,
        NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
    };
    use windows::Win32::UI::WindowsAndMessaging::*;

    pub(super) const WM_TRAYICON: u32 = WM_APP + 41;
    pub(super) const WM_TRAY_SHUTDOWN: u32 = WM_APP + 42;
    struct TrayThread {
        tx: Sender<TrayEvent>,
        hicon: HICON,
        taskbar_created: u32,
    }

    fn wide_tip(text: &str) -> [u16; 128] {
        let mut buf = [0u16; 128];
        for (i, c) in text.encode_utf16().take(127).enumerate() {
            buf[i] = c;
        }
        buf
    }

    /// Fixed-size UTF-16 buffer for `NOTIFYICONDATAW` (title 64, text 256).
    fn wide_n<const N: usize>(text: &str) -> [u16; N] {
        let mut buf = [0u16; N];
        for (i, c) in text.encode_utf16().take(N.saturating_sub(1)).enumerate() {
            buf[i] = c;
        }
        buf
    }

    /// Info balloon next to the icon (NIF_INFO). Transient and
    /// non-interactive: fits "checking…", "up to date", "ready to restart"
    /// or one-off errors. Best-effort: never fails the caller.
    pub(super) fn balloon(hwnd_raw: isize, title: &str, body: &str) {
        if hwnd_raw == 0 {
            return;
        }
        unsafe {
            let nid = NOTIFYICONDATAW {
                cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
                hWnd: HWND(hwnd_raw as *mut _),
                uID: 1,
                uFlags: NIF_INFO,
                szInfo: wide_n(body),
                szInfoTitle: wide_n(title),
                dwInfoFlags: NIIF_INFO,
                ..Default::default()
            };
            let _ = Shell_NotifyIconW(NIM_MODIFY, &nid);
        }
    }

    fn load_icon() -> HICON {
        unsafe {
            // 1) icon.ico next to the exe (installed layout), 2) repo root
            // (dev: the exe lives in launcher/target/...), 3) default icon.
            let mut candidates: Vec<std::path::PathBuf> = Vec::new();
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    candidates.push(dir.join("icon.ico"));
                    // dev: <root>/launcher/target/<profile>/exe -> <root>/icon.ico
                    let mut d = dir.to_path_buf();
                    for _ in 0..3 {
                        if !d.pop() {
                            break;
                        }
                    }
                    candidates.push(d.join("icon.ico"));
                }
            }
            for c in candidates {
                if c.is_file() {
                    let wide: Vec<u16> =
                        c.to_string_lossy().encode_utf16().chain([0]).collect();
                    if let Ok(h) = LoadImageW(
                        None,
                        PCWSTR(wide.as_ptr()),
                        IMAGE_ICON,
                        16,
                        16,
                        LR_LOADFROMFILE,
                    ) {
                        if !h.0.is_null() {
                            return HICON(h.0);
                        }
                    }
                }
            }
            LoadIconW(None, IDI_APPLICATION).unwrap_or(HICON(null_mut()))
        }
    }

    fn add_icon(hwnd: HWND, hicon: HICON) {
        unsafe {
            let nid = NOTIFYICONDATAW {
                cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
                hWnd: hwnd,
                uID: 1,
                uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
                uCallbackMessage: WM_TRAYICON,
                hIcon: hicon,
                szTip: wide_tip(strings::get("tray.tip")),
                ..Default::default()
            };
            let _ = Shell_NotifyIconW(NIM_ADD, &nid);
        }
    }

    fn remove_icon(hwnd: HWND) {
        unsafe {
            let nid = NOTIFYICONDATAW {
                cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
                hWnd: hwnd,
                uID: 1,
                ..Default::default()
            };
            let _ = Shell_NotifyIconW(NIM_DELETE, &nid);
        }
    }

    fn show_menu(hwnd: HWND, tx: &Sender<TrayEvent>) {
        unsafe {
            let menu = match CreatePopupMenu() {
                Ok(m) => m,
                Err(_) => return,
            };
            // Localized texts: static `w!` does not work for dynamic
            // tables; the Vec lives until the call ends.
            let open_label = strings::wide("tray.open_web");
            let _ = AppendMenuW(menu, MF_STRING, super::MENU_OPEN, PCWSTR(open_label.as_ptr()));
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
            let start_label = strings::wide("tray.start");
            let _ = AppendMenuW(menu, MF_STRING, super::MENU_START, PCWSTR(start_label.as_ptr()));
            let stop_label = strings::wide("tray.stop");
            let _ = AppendMenuW(menu, MF_STRING, super::MENU_STOP, PCWSTR(stop_label.as_ptr()));
            let restart_label = strings::wide("tray.restart_daemon");
            let _ = AppendMenuW(menu, MF_STRING, super::MENU_RESTART, PCWSTR(restart_label.as_ptr()));
            let update_label = strings::wide("tray.check_updates");
            let _ = AppendMenuW(menu, MF_STRING, super::MENU_UPDATE, PCWSTR(update_label.as_ptr()));
            // Virtual Deck submenu (item 241): rebuilt on every popup
            // from the supervisor snapshot, so Show/Hide always reflect
            // the live processes. Command ids are local to this showing.
            let mut vd_cmds: Vec<(usize, TrayEvent)> = Vec::new();
            let mut vd_labels: Vec<Vec<u16>> = Vec::new();
            let vd_title = strings::wide("tray.virtual_deck");
            if let Ok(submenu) = CreatePopupMenu() {
                let vd_items = super::vd_tray_items(&crate::virtual_deck_supervisor::tray_snapshot());
                if vd_items.is_empty() {
                    let none_label = strings::wide("tray.vd_none");
                    let _ = AppendMenuW(submenu, MF_STRING | MF_GRAYED, 0, PCWSTR(none_label.as_ptr()));
                    vd_labels.push(none_label);
                } else {
                    let mut cmd_id = 1000usize;
                    for item in vd_items {
                        let mut flags = MF_STRING;
                        if item.checked {
                            flags |= MF_CHECKED;
                        }
                        if !item.enabled {
                            flags |= MF_GRAYED;
                        }
                        let wide_label = strings::wide(&item.label);
                        let _ = AppendMenuW(submenu, flags, cmd_id, PCWSTR(wide_label.as_ptr()));
                        vd_labels.push(wide_label);
                        vd_cmds.push((cmd_id, item.event));
                        cmd_id += 1;
                    }
                }
                let _ = AppendMenuW(menu, MF_POPUP, submenu.0 as usize, PCWSTR(vd_title.as_ptr()));
            }
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
            let quit_label = strings::wide("tray.quit");
            let _ = AppendMenuW(menu, MF_STRING, super::MENU_QUIT, PCWSTR(quit_label.as_ptr()));
            let mut pt = POINT { x: 0, y: 0 };
            if GetCursorPos(&mut pt).is_err() {
                let _ = DestroyMenu(menu);
                return;
            }
            // Required so the menu closes on an outside click.
            let _ = SetForegroundWindow(hwnd);
            let cmd = TrackPopupMenu(
                menu,
                TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN | TPM_LEFTALIGN,
                pt.x,
                pt.y,
                Some(0),
                hwnd,
                None,
            );
            let _ = DestroyMenu(menu);
            let cmd_id = cmd.0 as usize;
            if let Some((_, ev)) = vd_cmds.iter().find(|(id, _)| *id == cmd_id) {
                let _ = tx.send(ev.clone());
            } else if let Some(ev) = super::menu_event(cmd_id) {
                let _ = tx.send(ev);
            }
            drop(vd_labels);
        }
    }

    unsafe extern "system" fn wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        // The pointer to the state travels in GWLP_USERDATA.
        let state = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut TrayThread;
        if msg == WM_TRAYICON {
            if !state.is_null() {
                let low = (lparam.0 & 0xffff) as u32;
                if low == WM_LBUTTONUP || low == WM_LBUTTONDBLCLK {
                    let _ = (*state).tx.send(TrayEvent::OpenPanel);
                } else if low == WM_RBUTTONUP {
                    show_menu(hwnd, &(*state).tx);
                }
            }
            return LRESULT(0);
        }
        if msg == WM_TRAY_SHUTDOWN || msg == WM_DESTROY {
            remove_icon(hwnd);
            PostQuitMessage(0);
            return LRESULT(0);
        }
        // Re-register the icon if Explorer restarts.
        if !state.is_null() && msg == (*state).taskbar_created {
            add_icon(hwnd, (*state).hicon);
            return LRESULT(0);
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    pub(super) fn spawn(
        tx: Sender<TrayEvent>,
    ) -> (
        std::sync::mpsc::Receiver<isize>,
        std::thread::JoinHandle<()>,
    ) {
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<isize>();
        let thread = std::thread::spawn(move || unsafe {
            let hinstance = HINSTANCE(
                GetModuleHandleW(None).map(|h| h.0).unwrap_or(null_mut()),
            );
            let class = w!("BunDeckTray");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wndproc),
                hInstance: hinstance,
                lpszClassName: class,
                ..Default::default()
            };
            RegisterClassW(&wc);
            // Messages-only window: never visible, never on the taskbar.
            let hwnd = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                class,
                w!(""),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                Some(hinstance),
                None,
            )
            .unwrap_or(HWND(null_mut()));
            if hwnd.0.is_null() {
                let _ = ready_tx.send(0);
                return;
            }
            let hicon = load_icon();
            let taskbar_created = RegisterWindowMessageW(w!("TaskbarCreated"));
            let mut state = Box::new(TrayThread {
                tx,
                hicon,
                taskbar_created,
            });
            SetWindowLongPtrW(
                hwnd,
                GWLP_USERDATA,
                &mut *state as *mut TrayThread as isize,
            );
            add_icon(hwnd, hicon);
            let _ = ready_tx.send(hwnd.0 as isize);
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, None, 0, 0).0 != 0 {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            // `state` is freed here (thread end); the icon is already gone.
            let _ = state;
        });
        (ready_rx, thread)
    }
}

/// macOS menu-bar icon (NSStatusItem via `tray-icon`).
/// macOS only: on Windows the `imp` module (Win32) rules and on Linux there is no tray.
/// The icon is created on the main thread and the Cocoa runloop is pumped by
/// the `tao` loop in `main.rs`; this module only bridges events to the channel.
#[cfg(target_os = "macos")]
mod macos_imp {
    use super::TrayEvent;
    use crate::strings;
    use std::sync::mpsc::Sender;

    /// Menu icon candidates (PNG): installed first, then the repo.
    fn icon_candidates() -> Vec<std::path::PathBuf> {
        let mut v = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                // Installed: <app>/Contents/MacOS/web-dist/*.png
                v.push(dir.join("web-dist").join("apple-touch-icon.png"));
                v.push(dir.join("web-dist").join("favicon-32.png"));
                // Dev: <repo>/launcher/target/<profile>/exe → <repo>/assets/…
                v.push(
                    dir.join("..")
                        .join("..")
                        .join("..")
                        .join("assets")
                        .join("bundeck-512.png"),
                );
            }
        }
        v.push(std::path::PathBuf::from("assets/bundeck-512.png"));
        v.push(std::path::PathBuf::from("web/dist/apple-touch-icon.png"));
        v
    }

    /// PNG → RGBA 44×44 (22pt @2x, sharp on Retina) for the menu bar.
    fn load_icon() -> Option<tray_icon::Icon> {
        for path in icon_candidates() {
            if !path.is_file() {
                continue;
            }
            let bytes = std::fs::read(&path).ok()?;
            let img = image::load_from_memory(&bytes).ok()?;
            let small = img.resize(44, 44, image::imageops::FilterType::Lanczos3);
            let rgba = small.to_rgba8();
            let (w, h) = (rgba.width(), rgba.height());
            if let Ok(icon) = tray_icon::Icon::from_rgba_with_scale(rgba.into_raw(), w, h, 2.0) {
                return Some(icon);
            }
        }
        None
    }

    /// Left click (release) on the icon → open the panel.
    fn is_left_click_up(ev: &tray_icon::TrayIconEvent) -> bool {
        match ev {
            tray_icon::TrayIconEvent::Click {
                button,
                button_state,
                ..
            } => {
                *button == tray_icon::MouseButton::Left
                    && *button_state == tray_icon::MouseButtonState::Up
            }
            _ => false,
        }
    }

    pub(super) struct MacosTray {
        pub(super) _tray: tray_icon::TrayIcon,
        open: tray_icon::menu::MenuItem,
        start: tray_icon::menu::MenuItem,
        stop: tray_icon::menu::MenuItem,
        restart: tray_icon::menu::MenuItem,
        update: tray_icon::menu::MenuItem,
        quit: tray_icon::menu::MenuItem,
    }

    /// Only the ids for the bridge thread (`MenuItem` is `!Send` due to its
    /// internal `Rc`s; `MenuId` does cross threads). The `TrayIcon` lives on the main thread.
    struct MacosIds {
        open: tray_icon::menu::MenuId,
        start: tray_icon::menu::MenuId,
        stop: tray_icon::menu::MenuId,
        restart: tray_icon::menu::MenuId,
        update: tray_icon::menu::MenuId,
        quit: tray_icon::menu::MenuId,
        /// Virtual Deck items built at startup (item 241): the macOS
        /// menu is built once, so later-created decks appear on the
        /// next launcher start (Windows rebuilds its popup per show).
        vd: Vec<(tray_icon::menu::MenuId, TrayEvent)>,
    }

    fn dispatch(menu_id: &tray_icon::menu::MenuId, ids: &MacosIds, tx: &Sender<TrayEvent>) {
        for (id, ev) in &ids.vd {
            if menu_id == id {
                let _ = tx.send(ev.clone());
                return;
            }
        }
        let ev = if menu_id == &ids.open {
            TrayEvent::OpenPanel
        } else if menu_id == &ids.start {
            TrayEvent::StartDaemon
        } else if menu_id == &ids.stop {
            TrayEvent::StopDaemon
        } else if menu_id == &ids.restart {
            TrayEvent::RestartDaemon
        } else if menu_id == &ids.update {
            TrayEvent::CheckUpdates
        } else if menu_id == &ids.quit {
            TrayEvent::Quit
        } else {
            return;
        };
        let _ = tx.send(ev);
    }

    /// Creates the icon + menu on the main thread and bridges `tray-icon`/`muda`
    /// events to the channel. `None` = no icon (the caller keeps running
    /// headless with no menu).
    pub(super) fn build(tx: Sender<TrayEvent>) -> Option<MacosTray> {
        use tray_icon::menu::{Menu, MenuItem, PredefinedMenuItem};
        use tray_icon::TrayIconBuilder;

        let icon = load_icon()?;
        let menu = Menu::new();
        let open = MenuItem::new(strings::get("tray.open_web"), true, None);
        let start = MenuItem::new(strings::get("tray.start"), true, None);
        let stop = MenuItem::new(strings::get("tray.stop"), true, None);
        let restart = MenuItem::new(strings::get("tray.restart_daemon"), true, None);
        let update = MenuItem::new(strings::get("tray.check_updates"), true, None);
        let quit = MenuItem::new(strings::get("tray.quit"), true, None);
        // The menu lives inside the TrayIcon (Box); items are kept to
        // compare ids in the event bridge.
        menu.append(&open).ok()?;
        menu.append(&PredefinedMenuItem::separator()).ok()?;
        menu.append(&start).ok()?;
        menu.append(&stop).ok()?;
        menu.append(&restart).ok()?;
        menu.append(&update).ok()?;
        menu.append(&PredefinedMenuItem::separator()).ok()?;
        // Virtual Deck submenu (item 241), snapshot at startup: macOS
        // menus are built once (no per-popup rebuild like Win32).
        let vd_sub = tray_icon::menu::Submenu::new(strings::get("tray.virtual_deck"), true);
        let mut vd_ids: Vec<(tray_icon::menu::MenuId, TrayEvent)> = Vec::new();
        let vd_snapshot: Vec<_> = crate::virtual_deck_supervisor::fetch_definitions()
            .unwrap_or_default()
            .into_iter()
            .map(|d| {
                let running = crate::virtual_deck_supervisor::is_running(&d.id);
                (d, running)
            })
            .collect();
        let vd_items = super::vd_tray_items(&vd_snapshot);
        if vd_items.is_empty() {
            let none = MenuItem::new(strings::get("tray.vd_none"), false, None);
            vd_sub.append(&none).ok()?;
        } else {
            for item in vd_items {
                let ev = item.event.clone();
                if item.checked {
                    let ci = tray_icon::menu::CheckMenuItem::new(&item.label, item.enabled, true, None);
                    vd_ids.push((ci.id().clone(), ev));
                    vd_sub.append(&ci).ok()?;
                } else {
                    let mi = MenuItem::new(&item.label, item.enabled, None);
                    vd_ids.push((mi.id().clone(), ev));
                    vd_sub.append(&mi).ok()?;
                }
            }
        }
        menu.append(&vd_sub).ok()?;
        menu.append(&PredefinedMenuItem::separator()).ok()?;
        menu.append(&quit).ok()?;

        let tray = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip(strings::get("tray.tip"))
            .with_icon(icon)
            // Stable position in the bar across restarts (macOS only).
            .with_autosave_name("bundeck-tray")
            // Left click opens the panel; the menu shows on right click.
            .with_menu_on_left_click(false)
            .build()
            .ok()?;

        let handle = MacosTray {
            _tray: tray,
            open: open.clone(),
            start: start.clone(),
            stop: stop.clone(),
            restart: restart.clone(),
            update: update.clone(),
            quit: quit.clone(),
        };
        // Bridge: polls the global receivers and forwards to the channel of the
        // main thread. Click delivery is done by the Cocoa runloop (pumped
        // by tao on the main thread); this thread only forwards. Carries only
        // the ids (`MenuItem` is not `Send`).
        let ids = MacosIds {
            open: open.id().clone(),
            start: start.id().clone(),
            stop: stop.id().clone(),
            restart: restart.id().clone(),
            update: update.id().clone(),
            quit: quit.id().clone(),
            vd: vd_ids,
        };
        std::thread::spawn(move || {
            let tray_rx = tray_icon::TrayIconEvent::receiver();
            let menu_rx = tray_icon::menu::MenuEvent::receiver();
            loop {
                for ev in tray_rx.try_iter() {
                    if is_left_click_up(&ev) {
                        let _ = tx.send(TrayEvent::OpenPanel);
                    }
                }
                let mut quit_seen = false;
                for ev in menu_rx.try_iter() {
                    if ev.id == ids.quit {
                        quit_seen = true;
                    }
                    dispatch(&ev.id, &ids, &tx);
                }
                if quit_seen {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        });
        Some(handle)
    }
}

#[cfg(test)]
mod tests {
    use super::{menu_event, vd_tray_items, TrayEvent};
    use crate::virtual_deck_supervisor::VirtualDeckDefinition;

    #[test]
    fn tray_menu_commands_map_to_the_expected_events() {
        assert!(matches!(menu_event(1), Some(TrayEvent::OpenPanel)));
        assert!(matches!(menu_event(2), Some(TrayEvent::StartDaemon)));
        assert!(matches!(menu_event(3), Some(TrayEvent::StopDaemon)));
        assert!(matches!(menu_event(4), Some(TrayEvent::RestartDaemon)));
        assert!(matches!(menu_event(5), Some(TrayEvent::CheckUpdates)));
        assert!(matches!(menu_event(6), Some(TrayEvent::Quit)));
        assert!(menu_event(0).is_none());
        assert!(menu_event(99).is_none());
    }

    fn vd_def(id: &str, name: &str, top: bool) -> VirtualDeckDefinition {
        VirtualDeckDefinition {
            id: id.to_string(),
            name: name.to_string(),
            virtual_model: "keys".to_string(),
            cols: 5,
            rows: 3,
            enabled: true,
            autostart: false,
            opacity_rest: 40,
            always_on_top: top,
            scale: "M".to_string(),
            scale_factor: 1.0,
            test_requested_at: None,
            reset_requested_at: None,
            window_shown: None,
        }
    }

    #[test]
    fn vd_tray_items_show_hide_top_quit_per_deck() {
        let snapshot = vec![
            (vd_def("virtual-deck-a", "Deck A", true), true),
            (vd_def("virtual-deck-b", "Deck B", false), false),
        ];
        let items = vd_tray_items(&snapshot);
        assert_eq!(items.len(), 6, "toggle + always-on-top + quit per deck");
        // Running deck: first item hides; quit enabled; top checked.
        assert!(matches!(items[0].event, TrayEvent::VirtualDeckHide(ref id) if id == "virtual-deck-a"));
        assert!(items[1].checked && matches!(items[1].event, TrayEvent::VirtualDeckToggleTop(_)));
        assert!(items[2].enabled && matches!(items[2].event, TrayEvent::VirtualDeckStop(_)));
        // Stopped deck: first item shows; quit disabled; top unchecked.
        assert!(matches!(items[3].event, TrayEvent::VirtualDeckShow(ref id) if id == "virtual-deck-b"));
        assert!(!items[4].checked);
        assert!(!items[5].enabled, "quit is meaningless while stopped");
        assert!(vd_tray_items(&[]).is_empty());
    }
}

/// Starts the tray on its own thread. Returns the event receiver and the
/// shutdown control. On macOS it creates the menu-bar icon (must be
/// called from the main thread); on Linux there is no tray: the receiver
/// never emits.
pub fn start_tray() -> (Receiver<TrayEvent>, TrayCtl) {
    #[cfg(windows)]
    {
        let (tx, rx) = mpsc::channel::<TrayEvent>();
        let (ready_rx, thread) = imp::spawn(tx);
        // The HWND already exists when the thread notifies (or 0 if it failed).
        let hwnd_raw = ready_rx.recv().unwrap_or(0);
        let ctl = TrayCtl {
            hwnd_raw,
            thread: Some(thread),
            shutdown_msg: imp::WM_TRAY_SHUTDOWN,
        };
        return (rx, ctl);
    }
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = mpsc::channel::<TrayEvent>();
        match macos_imp::build(tx) {
            Some(handle) => {
                return (
                    rx,
                    TrayCtl {
                        hwnd_raw: 0,
                        thread: None,
                        shutdown_msg: 0,
                        tray: Some(handle._tray),
                    },
                );
            }
            None => {
                // No icon, no menu: headless mode (the receiver never emits).
                eprintln!("[launcher] menú de macOS no disponible (sin icono); sigo headless.");
                let (stuck_tx, stuck_rx) = mpsc::channel::<TrayEvent>();
                std::mem::forget(stuck_tx);
                return (
                    stuck_rx,
                    TrayCtl {
                        hwnd_raw: 0,
                        thread: None,
                        shutdown_msg: 0,
                        tray: None,
                    },
                );
            }
        }
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let (_tx, rx) = mpsc::channel::<TrayEvent>();
        return (
            rx,
            TrayCtl {
                hwnd_raw: 0,
                thread: None,
                shutdown_msg: 0,
            },
        );
    }
}
