// SPIKE item 238 / Fase 0 (DESECHABLE, no mergear): viabilidad de ventana GPUI
// 0.3.0 para el Virtual Deck flotante. Mide en Windows: PopUp vs Floating,
// transparencia, hover sin foco, arrastre (start_window_move vs propio) y el
// escape-hatch click-through WS_EX_TRANSPARENT|WS_EX_LAYERED con sondeo de
// cursor. Ver informe bundeck238-f0-informe.md en %TEMP%\opencode.
//
// Flags: --kind popup|floating (def popup) | --clickthrough-escape |
// --ct-transparent-only | --drag-mode os|own (def os) | --persist-pos |
// --poll-ms N (def 40). Salir: Esc (si tiene foco) o Ctrl+C.

use std::sync::OnceLock;
use std::time::{Duration, Instant};

use gpui::{
    App, BackgroundExecutor, Bounds, Context, FocusHandle, KeyDownEvent, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, Render, SharedString, Task,
    Window, WindowBackgroundAppearance, WindowBounds, WindowKind, WindowOptions, div, point,
    prelude::*, px, rgb, size,
};
use gpui_platform::application;

static T0: OnceLock<Instant> = OnceLock::new();

fn log(msg: &str) {
    use std::io::Write;
    let t = T0.get().map(|t| t.elapsed().as_millis()).unwrap_or(0);
    let mut err = std::io::stderr().lock();
    let _ = writeln!(err, "T+{t:>6}ms {msg}");
    let _ = err.flush();
}

const KEY: f32 = 72.0;
const GAP: f32 = 8.0;
const PAD: f32 = 8.0;
const GRAB_H: f32 = 30.0;
const WIN_W: f32 = PAD * 2.0 + 5.0 * KEY + 4.0 * GAP; // 408
const WIN_H: f32 = GRAB_H + PAD + 3.0 * KEY + 2.0 * GAP + PAD; // 278
const REST_OPACITY: f32 = 0.35;

const COLORS: [u32; 15] = [
    0xe74c3c, 0xe67e22, 0xf1c40f, 0x2ecc71, 0x1abc9c, 0x3498db, 0x9b59b6, 0xe91e63, 0xff5722,
    0x8bc34a, 0x00bcd4, 0x3f51b5, 0xff9800, 0x009688, 0x795548,
];

#[derive(Clone, Copy, PartialEq)]
enum DragMode {
    Os,
    Own,
}

#[derive(Clone)]
struct Flags {
    popup: bool,
    escape: bool,
    ct_transparent_only: bool,
    drag_mode: DragMode,
    persist_pos: bool,
    poll_ms: u64,
}

fn parse_flags() -> Flags {
    let mut f = Flags {
        popup: true,
        escape: false,
        ct_transparent_only: false,
        drag_mode: DragMode::Os,
        persist_pos: false,
        poll_ms: 40,
    };
    let args: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--kind" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    f.popup = v != "floating";
                }
            }
            "--clickthrough-escape" => f.escape = true,
            "--ct-transparent-only" => f.ct_transparent_only = true,
            "--drag-mode" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    f.drag_mode = if v == "own" { DragMode::Own } else { DragMode::Os };
                }
            }
            "--persist-pos" => f.persist_pos = true,
            "--poll-ms" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    f.poll_ms = v.parse().unwrap_or(40).max(5);
                }
            }
            other => log(&format!("WARN unknown arg {other}")),
        }
        i += 1;
    }
    f
}

fn persist_path() -> std::path::PathBuf {
    std::env::temp_dir().join("bundeck238-spike-bounds.json")
}

fn load_persisted() -> Option<Bounds<Pixels>> {
    let data = std::fs::read_to_string(persist_path()).ok()?;
    let v: serde_json::Value = serde_json::from_str(&data).ok()?;
    Some(Bounds {
        origin: point(
            px(v["x"].as_f64()? as f32),
            px(v["y"].as_f64()? as f32),
        ),
        size: size(px(v["w"].as_f64()? as f32), px(v["h"].as_f64()? as f32)),
    })
}

fn save_persisted(b: Bounds<Pixels>) {
    let s = format!(
        "{{\"x\":{},\"y\":{},\"w\":{},\"h\":{}}}",
        b.origin.x.as_f32(), b.origin.y.as_f32(), b.size.width.as_f32(), b.size.height.as_f32()
    );
    let _ = std::fs::write(persist_path(), s);
}

// ---------- Windows helpers (escape hatch + arrastre propio) ----------

#[cfg(windows)]
mod win {
    use windows::Win32::Foundation::{HWND, POINT, RECT};
        use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, GetCursorPos, GetWindowRect, GWL_EXSTYLE, LWA_ALPHA, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SetLayeredWindowAttributes,
        SetWindowLongPtrW, SetWindowPos, WINDOW_EX_STYLE, WS_EX_LAYERED, WS_EX_TRANSPARENT,
    };

    pub fn hwnd_from(state: *mut std::ffi::c_void) -> HWND {
        HWND(state)
    }

    pub fn exstyle(hwnd: HWND) -> i32 {
        unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as i32 }
    }

    pub fn rect(hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
        let mut r = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut r) }.ok()?;
        Some((r.left, r.top, r.right, r.bottom))
    }

    pub fn cursor_inside(hwnd: HWND) -> bool {
        let mut p = POINT::default();
        if unsafe { GetCursorPos(&mut p) }.is_err() {
            return false;
        }
        match rect(hwnd) {
            Some((l, t, r, b)) => p.x >= l && p.x < r && p.y >= t && p.y < b,
            None => false,
        }
    }

    fn apply(hwnd: HWND, ex: WINDOW_EX_STYLE) {
        unsafe {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex.0 as isize);
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED
                    | SWP_SHOWWINDOW,
            );
        }
    }

    /// transparent_only=false: WS_EX_TRANSPARENT|WS_EX_LAYERED (+alpha 255).
    /// transparent_only=true: solo WS_EX_TRANSPARENT (sin LAYERED).
    pub fn set_clickthrough(hwnd: HWND, on: bool, transparent_only: bool) {
        let cur = WINDOW_EX_STYLE(exstyle(hwnd) as u32);
        let mut ex = cur;
        if on {
            ex |= WS_EX_TRANSPARENT;
            if !transparent_only {
                ex |= WS_EX_LAYERED;
                unsafe {
                    let _ = SetLayeredWindowAttributes(
                        hwnd,
                        windows::Win32::Foundation::COLORREF(0),
                        255,
                        LWA_ALPHA,
                    );
                }
            }
        } else {
            ex &= !WS_EX_TRANSPARENT;
            if !transparent_only {
                ex &= !WS_EX_LAYERED;
            }
        }
        if ex != cur {
            apply(hwnd, ex);
        }
    }

    pub fn move_to(hwnd: HWND, x: i32, y: i32) {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                None,
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }
}

#[cfg(windows)]
fn window_hwnd(window: &Window) -> Option<usize> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    let handle = <Window as HasWindowHandle>::window_handle(window).ok()?;
    match handle.as_raw() {
        RawWindowHandle::Win32(h) => Some(h.hwnd.get() as usize),
        _ => None,
    }
}

// ---------- App ----------

struct Spike {
    flags: Flags,
    focus_handle: FocusHandle,
    counts: [u32; 15],
    hovered: bool,
    opacity: f32,
    target: f32,
    animating: bool,
    first_render: bool,
    #[cfg(windows)]
    hwnd: Option<usize>,
    ct_applied: bool,
    ct_transitions: u32,
    move_events: u64,
    drag_os_active: bool,
    drag_os_start_count: u64,
    drag_os_samples: u64,
    own_offset: Option<Point<Pixels>>,
    last_bounds: Option<Bounds<Pixels>>,
    _poll: Option<Task<()>>,
}

impl Spike {
    fn new(flags: Flags, window: &mut Window, cx: &mut Context<Self>) -> Self {
        log("entity created (open_window closure ran)");
        #[cfg(windows)]
        let hwnd = window_hwnd(window);
        #[cfg(windows)]
        if let Some(h) = hwnd {
            let ex = win::exstyle(win::hwnd_from(h as *mut _));
            log(&format!(
                "HWND={h:#x} initial exstyle={ex:#010x} topmost={} layered={} transparent={}",
                ex & 0x8 != 0,
                ex & 0x80000 != 0,
                ex & 0x20 != 0
            ));
        }
        let mut this = Self {
            flags: flags.clone(),
            focus_handle: cx.focus_handle(),
            counts: [0; 15],
            hovered: false,
            opacity: REST_OPACITY,
            target: REST_OPACITY,
            animating: false,
            first_render: true,
            #[cfg(windows)]
            hwnd,
            ct_applied: false,
            ct_transitions: 0,
            move_events: 0,
            drag_os_active: false,
            drag_os_start_count: 0,
            drag_os_samples: 0,
            own_offset: None,
            last_bounds: None,
            _poll: None,
        };
        #[cfg(windows)]
        if flags.escape {
            if let Some(h) = hwnd {
                win::set_clickthrough(
                    win::hwnd_from(h as *mut _),
                    true,
                    flags.ct_transparent_only,
                );
                this.ct_applied = true;
                this.ct_transitions += 1;
                let ex = win::exstyle(win::hwnd_from(h as *mut _));
                log(&format!(
                    "CT applied at start (transparent_only={}) exstyle={ex:#010x}",
                    flags.ct_transparent_only
                ));
            }
            let poll_ms = flags.poll_ms;
            this._poll = Some(cx.spawn(async move |this, cx| {
                poll_loop(this, cx, poll_ms).await;
            }));
        }
        #[cfg(not(windows))]
        if flags.escape {
            log("WARN --clickthrough-escape solo implementado en Windows en este spike");
        }
        this
    }

    fn set_hover(&mut self, hovered: bool, cx: &mut Context<Self>) {
        if self.hovered != hovered {
            self.hovered = hovered;
            self.target = if hovered { 1.0 } else { REST_OPACITY };
            self.animating = true;
            log(&format!(
                "hover={hovered} target_opacity={} active={}",
                self.target,
                self.ct_applied
            ));
            cx.notify();
        }
    }
}

#[cfg(windows)]
async fn poll_loop(
    this: gpui::WeakEntity<Spike>,
    cx: &mut gpui::AsyncApp,
    poll_ms: u64,
) {
    let bg: BackgroundExecutor = cx.background_executor().clone();
    loop {
        bg.timer(Duration::from_millis(poll_ms)).await;
        let alive = this
            .update(cx, |this, cx| {
                let Some(h) = this.hwnd else { return true };
                let inside = win::cursor_inside(win::hwnd_from(h as *mut _));
                if inside && this.ct_applied {
                    win::set_clickthrough(
                        win::hwnd_from(h as *mut _),
                        false,
                        this.flags.ct_transparent_only,
                    );
                    this.ct_applied = false;
                    this.ct_transitions += 1;
                    log(&format!(
                        "CT OFF (cursor entered rect) transitions={}",
                        this.ct_transitions
                    ));
                    this.set_hover(true, cx);
                } else if !inside && !this.ct_applied {
                    win::set_clickthrough(
                        win::hwnd_from(h as *mut _),
                        true,
                        this.flags.ct_transparent_only,
                    );
                    this.ct_applied = true;
                    this.ct_transitions += 1;
                    log(&format!(
                        "CT ON (cursor left rect) transitions={}",
                        this.ct_transitions
                    ));
                    this.set_hover(false, cx);
                }
                true
            })
            .is_ok();
        if !alive {
            break;
        }
    }
}

impl Render for Spike {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.first_render {
            self.first_render = false;
            log(&format!(
                "FIRST RENDER opacity={} active={}",
                self.opacity,
                window.is_window_active()
            ));
        }
        if self.animating {
            let step = 0.07f32;
            if (self.target - self.opacity).abs() <= step {
                self.opacity = self.target;
                self.animating = false;
            } else {
                self.opacity += if self.target > self.opacity {
                    step
                } else {
                    -step
                };
                window.request_animation_frame();
            }
        }
        // Persistencia "gratis": si los bounds cambian, se guardan en render.
        // (Render se invoca tras mover la ventana; si no, el mouse_up lo fuerza.)
        let b = window.bounds();
        let changed = self.last_bounds.map(|lb| {
            (lb.origin.x - b.origin.x).abs() > px(0.5)
                || (lb.origin.y - b.origin.y).abs() > px(0.5)
                || (lb.size.width - b.size.width).abs() > px(0.5)
        }) == Some(true);
        if self.flags.persist_pos && changed {
            save_persisted(b);
        }
        self.last_bounds = Some(b);

        let popup = self.flags.popup;
        let mut rows = Vec::new();
        for r in 0..3 {
            let mut row = div().flex().flex_row().gap(px(GAP));
            for c in 0..5 {
                let idx = r * 5 + c;
                let n = self.counts[idx];
                let key = div()
                    .id(("key", idx))
                    .w(px(KEY))
                    .h(px(KEY))
                    .rounded_md()
                    .bg(rgb(COLORS[idx]))
                    .flex()
                    .flex_col()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _ev: &gpui::ClickEvent, window, cx| {
                        this.counts[idx] += 1;
                        log(&format!(
                            "KEY {} click count={} active={}",
                            idx + 1,
                            this.counts[idx],
                            window.is_window_active()
                        ));
                        cx.notify();
                    }))
                    .child(div().text_xl().child(format!("{}", idx + 1)))
                    .child(div().text_xs().text_color(rgb(0xffffff)).child(format!("x{n}")));
                row = row.child(key);
            }
            rows.push(row);
        }

        let grab_label: SharedString = format!(
            "SPIKE238 drag | {} | CT:{} | hover:{} | op:{:.2}",
            if popup { "PopUp" } else { "Floating" },
            if self.ct_applied { "ON" } else { "off" },
            self.hovered,
            self.opacity
        )
        .into();

        div()
            .id("root")
            .track_focus(&self.focus_handle)
            .size_full()
            .on_key_down(cx.listener(|_this, ev: &KeyDownEvent, _w, cx| {
                log(&format!("KEYDOWN {}", ev.keystroke.key));
                if ev.keystroke.key == "escape" {
                    log("escape pressed -> quit");
                    cx.quit();
                }
            }))
            .on_hover(cx.listener(|this, hovered: &bool, _w, cx| {
                this.set_hover(*hovered, cx);
            }))
            .on_mouse_move(cx.listener(|this, ev: &MouseMoveEvent, window, cx| {
                let _ = ev;
                this.move_events += 1;
                if this.drag_os_active {
                    this.drag_os_samples += 1;
                }
                if let Some(off) = this.own_offset {
                    #[cfg(windows)]
                    if let Some(h) = this.hwnd {
                        let m = window.mouse_position();
                        let nx = m.x.as_f32() - off.x.as_f32();
                        let ny = m.y.as_f32() - off.y.as_f32();
                        win::move_to(win::hwnd_from(h as *mut _), nx as i32, ny as i32);
                    }
                    #[cfg(not(windows))]
                    let _ = (off, ev);
                    cx.notify();
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, ev: &MouseUpEvent, window, _cx| {
                    if this.drag_os_active {
                        let during = this.move_events - this.drag_os_start_count;
                        log(&format!(
                            "OS-DRAG mouse_up received after {} move events (samples={}), bounds={:?}",
                            during,
                            this.drag_os_samples,
                            window.bounds()
                        ));
                        this.drag_os_active = false;
                        this.drag_os_samples = 0;
                    }
                    if this.own_offset.take().is_some() {
                        log(&format!(
                            "OWN-DRAG end mouse_up at {:?} bounds={:?}",
                            ev.position,
                            window.bounds()
                        ));
                        if this.flags.persist_pos {
                            save_persisted(window.bounds());
                        }
                    }
                }),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .size_full()
                    .opacity(self.opacity)
                    .child(
                        div()
                            .id("grab")
                            .h(px(GRAB_H))
                            .w_full()
                            .bg(rgb(0x222222))
                            .text_color(rgb(0xffffff))
                            .text_xs()
                            .flex()
                            .items_center()
                            .justify_center()
                            .cursor_grab()
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(|this, ev: &MouseDownEvent, window, cx| {
                                    let b = window.bounds();
                                    log(&format!(
                                        "GRAB down pos={:?} bounds={:?} mode={} active={}",
                                        ev.position,
                                        b,
                                        if this.flags.drag_mode == DragMode::Own {
                                            "own"
                                        } else {
                                            "os"
                                        },
                                        window.is_window_active()
                                    ));
                                    if this.flags.drag_mode == DragMode::Own {
                                        let m = window.mouse_position();
                                        this.own_offset =
                                            Some(point(m.x - b.origin.x, m.y - b.origin.y));
                                        log(&format!(
                                            "OWN-DRAG start offset={:?} mouse_screen={:?}",
                                            this.own_offset.unwrap(),
                                            m
                                        ));
                                    } else {
                                        this.drag_os_active = true;
                                        this.drag_os_start_count = this.move_events;
                                        window.start_window_move();
                                        log(&format!(
                                            "OS-DRAG start_window_move called at move_events={}",
                                            this.move_events
                                        ));
                                    }
                                    cx.notify();
                                }),
                            )
                            .child(grab_label),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(GAP))
                            .p(px(PAD))
                            .children(rows),
                    ),
            )
    }
}

fn main() {
    let _ = T0.set(Instant::now());
    let flags = parse_flags();
    log(&format!(
        "main start kind={} escape={} ct_transparent_only={} drag={} persist={} poll_ms={}",
        if flags.popup { "popup" } else { "floating" },
        flags.escape,
        flags.ct_transparent_only,
        if flags.drag_mode == DragMode::Own { "own" } else { "os" },
        flags.persist_pos,
        flags.poll_ms
    ));
    let flags_app = flags.clone();
    application().run(move |cx: &mut App| {
        log("gpui application run callback");
        let bounds = if flags_app.persist_pos {
            match load_persisted() {
                Some(b) => {
                    log(&format!("persisted bounds loaded {b:?}"));
                    b
                }
                None => Bounds::centered(None, size(px(WIN_W), px(WIN_H)), cx),
            }
        } else {
            Bounds::centered(None, size(px(WIN_W), px(WIN_H)), cx)
        };
        let kind = if flags_app.popup {
            WindowKind::PopUp
        } else {
            WindowKind::Floating
        };
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_background: WindowBackgroundAppearance::Transparent,
                kind,
                focus: false,
                show: true,
                is_movable: true,
                is_resizable: false,
                is_minimizable: false,
                ..Default::default()
            },
            move |window, cx| cx.new(|cx| Spike::new(flags_app.clone(), window, cx)),
        )
        .detach_and_log_err(cx);
        log("open_window queued");
    });
    log("gpui run returned (app exited)");
}
