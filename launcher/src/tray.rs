//! Icono de bandeja (system tray) del launcher — SOLO Windows.
//!
//! El tray es propiedad única del launcher (el daemon no tiene tray propio).
//! Al hacer clic se abre el panel web en el navegador. El menú permite
//! gestionar el daemon (iniciar/detener/reiniciar), buscar actualizaciones
//! y salir (apaga el daemon y cierra el launcher).
//!
//! Implementación Win32 directa (`Shell_NotifyIconW`) sobre un HWND oculto
//! con su propio bucle de mensajes en un hilo dedicado. Los eventos viajan
//! al hilo principal por un `mpsc` que este sondea de forma bloqueante.
//!
//! Sin ventana GPUI: este tray es toda la UI del launcher. El panel visual
//! vive en la web (`SettingsDialog` → sección Sistema + `SystemUpdateDialog`).

use std::sync::mpsc::{self, Receiver};

const MENU_OPEN: usize = 1;
const MENU_START: usize = 2;
const MENU_STOP: usize = 3;
const MENU_RESTART: usize = 4;
const MENU_UPDATE: usize = 5;
const MENU_QUIT: usize = 6;

/// Eventos del tray hacia el hilo principal.
#[derive(Debug, Clone, Copy)]
pub enum TrayEvent {
    /// Clic izquierdo o "Abrir en la web": abrir el dashboard en el navegador.
    OpenPanel,
    /// "Iniciar": arrancar el daemon gestionado (reintenta hasta que suba).
    StartDaemon,
    /// "Detener": pedir al daemon que se apague.
    StopDaemon,
    /// "Reiniciar": apagar y volver a arrancar el daemon.
    RestartDaemon,
    /// "Buscar actualizaciones": chequeo + descarga en segundo plano.
    CheckUpdates,
    /// "Salir": apaga el daemon y cierra el launcher.
    Quit,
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

/// Avisos transitorios (globos) junto al icono del tray.
#[derive(Clone, Copy)]
pub struct TrayNotifier {
    hwnd_raw: isize,
}

impl TrayNotifier {
    /// Globo informativo ("buscando…", "al día", "lista", errores).
    /// Sin HWND (no-Windows o icono no creado) no hace nada.
    pub fn balloon(&self, title: &str, body: &str) {
        #[cfg(windows)]
        imp::balloon(self.hwnd_raw, title, body);
        #[cfg(not(windows))]
        let _ = (title, body);
    }
}

/// Control para apagar el hilo del tray de forma limpia.
pub struct TrayCtl {
    hwnd_raw: isize,
    thread: Option<std::thread::JoinHandle<()>>,
    shutdown_msg: u32,
    /// Icono de la barra de menús en macOS (soltralo lo quita).
    #[cfg(target_os = "macos")]
    tray: Option<tray_icon::TrayIcon>,
}

impl TrayCtl {
    /// Notificador de globos (avisos transitorios junto al icono).
    /// `Copy + Send`: se puede compartir con el hilo de fondo. Sin HWND
    /// (no-Windows o icono no creado) los globos son no-op.
    pub fn notifier(&self) -> TrayNotifier {
        TrayNotifier {
            hwnd_raw: self.hwnd_raw,
        }
    }
}

impl TrayCtl {
    /// Quita el icono y termina el hilo del tray (bloquea hasta que salga).
    pub fn shutdown(mut self) {
        #[cfg(target_os = "macos")]
        {
            // Soltar el TrayIcon quita el icono de la barra de menús.
            // Corre en el hilo principal (lo llama el bucle de tao).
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

    /// Búfer UTF-16 de tamaño fijo para `NOTIFYICONDATAW` (título 64, texto 256).
    fn wide_n<const N: usize>(text: &str) -> [u16; N] {
        let mut buf = [0u16; N];
        for (i, c) in text.encode_utf16().take(N.saturating_sub(1)).enumerate() {
            buf[i] = c;
        }
        buf
    }

    /// Globo informativo junto al icono (NIF_INFO). Transitorio y sin
    /// interacción: vale para "buscando…", "al día", "lista para reiniciar"
    /// o errores puntuales. Best-effort: nunca falla el llamador.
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
            // 1) icon.ico junto al exe (layout instalado), 2) raíz del repo
            // (dev: el exe vive en launcher/target/...), 3) icono por defecto.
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
            // Textos localizados: el `w!` estático no sirve para tablas
            // dinámicas; el Vec vive hasta el fin de la llamada.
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
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
            let quit_label = strings::wide("tray.quit");
            let _ = AppendMenuW(menu, MF_STRING, super::MENU_QUIT, PCWSTR(quit_label.as_ptr()));
            let mut pt = POINT { x: 0, y: 0 };
            if GetCursorPos(&mut pt).is_err() {
                let _ = DestroyMenu(menu);
                return;
            }
            // Requerido para que el menú se cierre al hacer clic fuera.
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
            if let Some(ev) = super::menu_event(cmd.0 as usize) {
                let _ = tx.send(ev);
            }
        }
    }

    unsafe extern "system" fn wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        // El puntero al estado viaja en GWLP_USERDATA.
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
        // Re-registrar el icono si Explorer se reinicia.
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
            // Ventana solo-mensajes: nunca visible, nunca en la barra de tareas.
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
            // `state` se libera aquí (fin del hilo); el icono ya se quitó.
            let _ = state;
        });
        (ready_rx, thread)
    }
}

/// Icono de la barra de menús en macOS (NSStatusItem vía `tray-icon`).
/// Solo macOS: en Windows manda el módulo `imp` (Win32) y en Linux no hay tray.
/// El icono se crea en el hilo principal y el runloop de Cocoa lo bombea el
/// bucle `tao` de `main.rs`; este módulo solo puentea eventos al canal.
#[cfg(target_os = "macos")]
mod macos_imp {
    use super::TrayEvent;
    use crate::strings;
    use std::sync::mpsc::Sender;

    /// Candidatos del icono del menú (PNG): instalado primero, repo después.
    fn icon_candidates() -> Vec<std::path::PathBuf> {
        let mut v = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                // Instalado: <app>/Contents/MacOS/web-dist/*.png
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

    /// PNG → RGBA 44×44 (22pt @2x, nítido en Retina) para la barra de menús.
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

    /// Clic izquierdo (soltar) sobre el icono → abrir el panel.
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

    /// Solo los ids para el hilo puente (`MenuItem` es `!Send` por sus
    /// `Rc` internos; `MenuId` sí cruza hilos). El `TrayIcon` vive en el principal.
    struct MacosIds {
        open: tray_icon::menu::MenuId,
        start: tray_icon::menu::MenuId,
        stop: tray_icon::menu::MenuId,
        restart: tray_icon::menu::MenuId,
        update: tray_icon::menu::MenuId,
        quit: tray_icon::menu::MenuId,
    }

    fn dispatch(menu_id: &tray_icon::menu::MenuId, ids: &MacosIds, tx: &Sender<TrayEvent>) {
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

    /// Crea el icono + menú en el hilo principal y puentea los eventos de
    /// `tray-icon`/`muda` al canal. `None` = sin icono (el llamador sigue en
    /// modo headless sin menú).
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
        // El menú vive dentro del TrayIcon (Box); los items se conservan para
        // comparar ids en el puente de eventos.
        menu.append(&open).ok()?;
        menu.append(&PredefinedMenuItem::separator()).ok()?;
        menu.append(&start).ok()?;
        menu.append(&stop).ok()?;
        menu.append(&restart).ok()?;
        menu.append(&update).ok()?;
        menu.append(&PredefinedMenuItem::separator()).ok()?;
        menu.append(&quit).ok()?;

        let tray = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip(strings::get("tray.tip"))
            .with_icon(icon)
            // Posición estable en la barra entre reinicios (solo macOS).
            .with_autosave_name("bundeck-tray")
            // El clic izquierdo abre el panel; el menú sale con clic derecho.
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
        // Puente: sondea los receptores globales y reenvía al canal del hilo
        // principal. La entrega de clics la hace el runloop de Cocoa (bombeado
        // por tao en el hilo principal); este hilo solo reenvía. Lleva solo
        // los ids (`MenuItem` no es `Send`).
        let ids = MacosIds {
            open: open.id().clone(),
            start: start.id().clone(),
            stop: stop.id().clone(),
            restart: restart.id().clone(),
            update: update.id().clone(),
            quit: quit.id().clone(),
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
    use super::{menu_event, TrayEvent};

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
}

/// Arranca el tray en su propio hilo. Devuelve el receptor de eventos y el
/// control de apagado. En macOS crea el icono de la barra de menús (debe
/// llamarse desde el hilo principal); en Linux no hay tray: el receptor
/// nunca emite.
pub fn start_tray() -> (Receiver<TrayEvent>, TrayCtl) {
    #[cfg(windows)]
    {
        let (tx, rx) = mpsc::channel::<TrayEvent>();
        let (ready_rx, thread) = imp::spawn(tx);
        // El HWND ya existe cuando el hilo avisa (o 0 si falló).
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
                // Sin icono no hay menú: modo headless (el receptor nunca emite).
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
