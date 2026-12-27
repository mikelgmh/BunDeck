//! `bundeck-virtual-deck` — floating GPUI Virtual Deck (items 239/240).
//!
//! Always-visible window that behaves as one more assignable daemon
//! device: own WS client (`hello{kind:'virtual-deck'}`), key images via
//! `virtualdeck.keys`, presses over REST `POST /api/v1/buttons/press`
//! with a local tracker faithful to `PressTracker`/`useKeyEngine`
//! (short/long/double/triple + touch-start/touch-end per key triggers).
//!
//! Two local models (config `model`): keys-only (item 239 default: the
//! configurable `cols`x`rows` grid) and `plus` (item 240: 4x2 keys at
//! 120 px + 4 dials + 800x100 touch strip in 200 px segments, matching
//! `DECK_MODELS.plus`). The model is declared in the `hello` capabilities
//! (`model`, `numEncoders`, `numLcdSegments`); changing it requires
//! editing `config.json` and RESTARTING the binary (no live switching in
//! this phase; the creation UI arrives in item 241).
//!
//! Plus gestures (one encoder execution per gesture-report, over the
//! existing `POST /api/v1/encoders/press`): mouse wheel over a dial =
//! signed ticks (1 line = 1 tick, pixels accumulate at 100 px/tick);
//! circular drag around the dial centre = 1 tick per ~30 degrees;
//! -/+ step buttons on hover = exactly +/-1 tick; centre click = push
//! through the same local tracker (long fixed at 500 ms); strip tap /
//! long-tap (>=500 ms) / horizontal swipe each fire once. Without a
//! daemon every gesture is discarded, never queued.
//!
//! Usage: `bundeck-virtual-deck [--version] [--data-dir <path>]
//!        [--device-id <virtual-deck-...>]`
//! Local config: `<data-dir>/virtual-deck/config.json` (stable deviceId,
//! model, cols/rows, last logical bounds). With `--device-id` (the
//! launcher supervisor's per-deck spawn, item 241) the config and the
//! single-instance pidfile move to `<data-dir>/virtual-deck/<deviceId>/`
//! and the definition fields (name, opacityRest, alwaysOnTop, scale,
//! enabled) are read from that file. Single instance via pidfile.
//! Exit codes: 2 = another live instance owns this deviceId, 3 = the
//! definition is paused (`enabled:false`). Without a daemon: the window
//! stays visible dimmed with the last images and discards clicks
//! (never queues stale presses).
//!
//! Supervised by the launcher (`virtual_deck_supervisor.rs`): one
//! process per definition, Hide == stop (no hidden mode), Show ==
//! spawn. A targeted `virtualdeck.test` message flashes the keys in
//! sequence (web "Probar" while online).
//!
//! The window is borderless on every OS (`titlebar: None` + client
//! decorations): no title bar, no close/minimize buttons, no grab
//! band. Its client rect is exactly the deck (grid for keys; strip +
//! dial cards + grid for Plus). Moving it uses a 3 px perimeter drag
//! border; closing/hiding is the tray/supervisor or Esc.

// No console window on Windows in release builds (same pattern as
// the launcher's main.rs): without this the console-subsystem
// binary leaves a visible cmd window open (item 245). Debug builds
// keep the console for stderr diagnostics.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use gpui::{
    App, Bounds, Context, FocusHandle, KeyDownEvent, MouseButton, MouseDownEvent, MouseMoveEvent,
    MouseUpEvent, Pixels, Render, ScrollDelta, ScrollEvent, SharedString, Task, Window,
    WindowBackgroundAppearance, WindowBounds, WindowDecorations, WindowKind, WindowOptions, div,
    img, linear_color_stop, linear_gradient, point, prelude::*, px, rgb, rgba, size, ImageSource,
    RenderImage, Role,
};
use gpui_platform::application;

const VERSION: &str = match option_env!("BUNDECK_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};
/// Source of the presses this binary executes (REST context).
const PRESS_SOURCE: &str = "bundeck-virtual-deck";
/// Key cell size (keys model) and inter-cell gap. The gap mirrors the
/// web plate (`.bd-plate { gap: 12px }` in `bundeck.css`); the window
/// has NO outer padding: its client rect is exactly the deck grid
/// (plus, for Plus, the strip and dial rows above it).
const KEY_PX: f32 = 72.0;
const GAP_PX: f32 = 12.0;
/// Thin drag border around the content (window-move hit area). It
/// overlays only the outermost 3 px of the edge cells, so key/dial/
/// strip clicks are never stolen beyond that sliver.
pub const DRAG_BORDER_PX: f32 = 3.0;
/// Web plate palette (default BunDeck theme, `bundeck.css` tokens):
/// plate gradient `--bd-p1 -> --bd-p2`, key face `--bd-k1 -> --bd-k2`.
const PLATE_TOP: u32 = 0x212328;
const PLATE_BOTTOM: u32 = 0x17181b;
/// Empty key border: white at 14% (`.bd-key.bd-empty` dashed border).
const EMPTY_BORDER: u32 = 0xffffff24;
/// Strip segment standby background (the daemon strip composition's
/// own background, `strip-image.ts`).
const STRIP_EMPTY_BG: u32 = 0x10131a;
/// Plus model (item 240): fixed geometry matching `DECK_MODELS.plus`
/// (4x2 keys of 120 px, 4 dials, 800x100 strip in 200x100 segments).
pub const PLUS_COLS: u32 = 4;
pub const PLUS_ROWS: u32 = 2;
pub const PLUS_NUM_ENCODERS: u32 = 4;
pub const PLUS_NUM_LCD_SEGMENTS: u32 = 1;
/// Model key display size (1:1 with the physical 120 px key).
const PLUS_KEY_PX: f32 = 120.0;
/// Strip segment display size: 200x100 model px shown at 120x60 so the
/// strip aligns with the 4 key columns (same total width).
const PLUS_SEG_W_PX: f32 = 120.0;
const PLUS_SEG_H_PX: f32 = 60.0;
/// Dial card height (display px): 42 px from the owner's dial
/// example (`deck-con-dials.html`: `.bd-dial { height: 42px }`),
/// rendered at this window's scale. The card is a dark well holding
/// a knurled wheel (see `WHEEL_RIDGE_*`): push = press on the card
/// centre, wheel/drag = rotation, and the ridge texture shifts by
/// 6 px per tick so rotation is visible.
const DIAL_CARD_H_PX: f32 = 42.0;
/// Wheel tokens from the example: card background `#08080b`, ridge
/// repeating gradient `#4a4a58 0-4px, #1d1d25 4-7px, #30303b 7-9px`.
const DIAL_CARD_BG: u32 = 0x08080b;
const WHEEL_RIDGE_COLORS: [u32; 3] = [0x4a4a58, 0x1d1d25, 0x30303b];
const WHEEL_RIDGE_WIDTHS: [f32; 3] = [4.0, 3.0, 2.0];
/// Ridge texture period (sum of the ridge widths; pure helpers below).
pub const WHEEL_RIDGE_PERIOD_PX: f32 = 9.0;
/// Texture travel per encoder tick (example: `set(..., n*6)` / default
/// `sign*6` on wheel and keys).
pub const WHEEL_TURN_PER_TICK_PX: f32 = 6.0;

/// Sets an exact corner radius in px (the named `rounded_*` steps
/// are rem-based and ignore the UI scale; the plate tokens are px
/// values that must scale with the cell — item 246).
fn with_radius<T: Styled>(mut el: T, radius_px: f32) -> T {
    let r: gpui::AbsoluteLength = px(radius_px).into();
    let radii = &mut el.style().corner_radii;
    radii.top_left = Some(r);
    radii.top_right = Some(r);
    radii.bottom_right = Some(r);
    radii.bottom_left = Some(r);
    el
}

/// One wheel-texture pixel (pure): ridge colour by the repeating
/// 9px pattern shifted by `offset_px`, darkened toward both edges
/// (the example's horizontal shading gradient, baked in because a
/// GPUI gradient cannot ride over the ridge bars).
pub fn wheel_texture_pixel(x: u32, width: u32, offset_px: i32) -> (u8, u8, u8) {
    let period = WHEEL_RIDGE_PERIOD_PX as i32;
    let mut p = (x as i32 + offset_px) % period;
    if p < 0 {
        p += period;
    }
    let w0 = WHEEL_RIDGE_WIDTHS[0] as i32;
    let w1 = WHEEL_RIDGE_WIDTHS[1] as i32;
    let base = if p < w0 {
        WHEEL_RIDGE_COLORS[0]
    } else if p < w0 + w1 {
        WHEEL_RIDGE_COLORS[1]
    } else {
        WHEEL_RIDGE_COLORS[2]
    };
    let w = width.max(1) as f32;
    // Distance to the NEAREST edge (both sides shade symmetrically;
    // item 248: the right term must be width-1-x, not width-1).
    let edge_dist = (x as f32).min((width.saturating_sub(1).saturating_sub(x)) as f32);
    let ramp = (edge_dist / (w * 0.28)).clamp(0.0, 1.0);
    let factor = 0.2 + 0.8 * ramp;
    let chan = |v: u32| -> u8 { ((v as f32 * factor).round().clamp(0.0, 255.0)) as u8 };
    (
        chan((base >> 16) & 0xff),
        chan((base >> 8) & 0xff),
        chan(base & 0xff),
    )
}

/// Builds the wheel ridge texture image for a dial (offset baked
/// in; cached by the entity per quantized offset/size).
pub fn build_wheel_texture(
    width: u32,
    height: u32,
    offset_px: i32,
) -> Option<std::sync::Arc<RenderImage>> {
    if width == 0 || height == 0 {
        return None;
    }
    let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
    for _y in 0..height {
        for x in 0..width {
            let (r, g, b) = wheel_texture_pixel(x, width, offset_px);
            rgba.extend_from_slice(&[r, g, b, 255]);
        }
    }
    make_render_image(width, height, rgba)
}

/// Ridge-row offset (0..period) for an accumulated turn in px:
/// the texture shifts left as the wheel turns (pure).
pub fn ridge_offset_px(turn_px: f32) -> f32 {
    if !turn_px.is_finite() {
        return 0.0;
    }
    let m = turn_px % WHEEL_RIDGE_PERIOD_PX;
    if m < 0.0 { m + WHEEL_RIDGE_PERIOD_PX } else { m }
}
/// Push centre radius: inside it a press is the dial push, not a drag.
const DIAL_CENTER_R_PX: f32 = 19.0;
/// Model-space strip segment size (what the daemon paints and what the
/// gesture coordinates use: window 800x100, segments of 200x100).
pub const STRIP_SEG_W: f32 = 200.0;
pub const STRIP_SEG_H: f32 = 100.0;
/// Tracker key namespace for dial pushes (disjoint from key positions,
/// same shared `PressTracker` semantics as the keys).
pub const DIAL_TRACKER_BASE: u32 = 10000;
/// Minimum frame interval while inactive (chase the spike's idle CPU:
/// 1.9% of one core; the fade uses time-based steps).
const INACTIVE_FRAME_INTERVAL_MS: u64 = 500;
/// Windows click-through escape-hatch poll near the window (ms, as in
/// the spike). Far from the window the poll backs off (see below):
/// while click-through is applied GPUI delivers no mouse events, so
/// the poll is the only entry detector — but at 40 ms it wakes the
/// executor 25x/s forever, which dominated idle CPU in Phase 1/2.
const ESCAPE_POLL_MS: u64 = 40;
/// Escape-hatch poll while the cursor is far from the window (ms).
const ESCAPE_POLL_FAR_MS: u64 = 160;
/// Cursor margin (px) around the window rect that still counts as
/// "near" for the fast escape poll. A flick from beyond the margin
/// can delay hover-in by up to one far poll (160 ms) — the same
/// dead-zone class the spike measured at 40 ms, accepted for idle CPU.
const ESCAPE_NEAR_MARGIN_PX: i32 = 96;
/// Adaptive poll delay for the escape hatch (pure; item 241).
pub fn escape_poll_delay_ms(near: bool) -> u64 {
    if near { ESCAPE_POLL_MS } else { ESCAPE_POLL_FAR_MS }
}

/// Is a point inside a rect expanded by `margin` px on every side?
/// (pure; used by the Windows escape hatch, testable headless)
pub fn point_within_expanded(x: i32, y: i32, left: i32, top: i32, right: i32, bottom: i32, margin: i32) -> bool {
    x >= left - margin && x < right + margin && y >= top - margin && y < bottom + margin
}

/// Main tick cadence while a press/gesture/test is in flight (ms):
/// tracker timers (long 500 ms, deferred short) need this granularity.
pub const TICK_ACTIVE_MS: u64 = 50;
/// Main tick cadence at rest (ms): with nothing pending, the 100 ms
/// fixed tick only woke the executor 10x/s to find an empty WS queue.
/// 250 ms caps the added key-image/navigate latency at rest while
/// cutting idle wakes ~2.5x (item 241 idle lever; fade/coalescing in
/// the daemon are untouched).
pub const TICK_IDLE_MS: u64 = 250;

/// Tick delay for the next loop iteration (pure; item 241).
pub fn tick_delay_ms(has_pending: bool, gesture_active: bool, test_active: bool) -> u64 {
    if has_pending || gesture_active || test_active {
        TICK_ACTIVE_MS
    } else {
        TICK_IDLE_MS
    }
}

static T0: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

fn log(msg: &str) {
    use std::io::Write;
    let t = T0.get().map(|t| t.elapsed().as_millis()).unwrap_or(0);
    let mut err = std::io::stderr().lock();
    let _ = writeln!(err, "T+{t:>6}ms [virtual-deck] {msg}");
    let _ = err.flush();
}

// ---------------------------------------------------------------------------
// Local press tracker (pure function, injected times).
// Faithful port of `daemon/src/flow/press-tracker.ts` (+ HW-driver
// touch-start/end): down arms the long press and cancels a pending short;
// up resolves short/double/triple by triggers and times; poll() expires timers.
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PressType {
    Short,
    Long,
    Double,
    Triple,
    TouchStart,
    TouchEnd,
}

impl PressType {
    pub fn as_str(&self) -> &'static str {
        match self {
            PressType::Short => "short",
            PressType::Long => "long",
            PressType::Double => "double",
            PressType::Triple => "triple",
            PressType::TouchStart => "touch-start",
            PressType::TouchEnd => "touch-end",
        }
    }
}

/// Relevant triggers of a key (emitted by the daemon in `virtualdeck.keys`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct KeyTriggers {
    pub double: bool,
    pub triple: bool,
    pub touch_start: bool,
    pub touch_end: bool,
}

impl KeyTriggers {
    pub fn from_list(list: &[String]) -> Self {
        Self {
            double: list.iter().any(|t| t == "double"),
            triple: list.iter().any(|t| t == "triple"),
            touch_start: list.iter().any(|t| t == "touch-start"),
            touch_end: list.iter().any(|t| t == "touch-end"),
        }
    }
}

#[derive(Clone, Copy, Default)]
struct KeyTrack {
    down_at: Option<u64>,
    long_fired: bool,
    pending_fire_at: Option<u64>,
    tap_count: u32,
    last_up_at: Option<u64>,
}

pub struct PressTracker {
    long_ms: u64,
    double_gap_ms: u64,
    keys: HashMap<u32, KeyTrack>,
    triggers: HashMap<u32, KeyTriggers>,
}

impl PressTracker {
    pub fn new(long_ms: u64, double_gap_ms: u64) -> Self {
        Self { long_ms, double_gap_ms, keys: HashMap::new(), triggers: HashMap::new() }
    }

    pub fn set_triggers(&mut self, key: u32, triggers: KeyTriggers) {
        self.triggers.insert(key, triggers);
    }

    pub fn forget(&mut self, key: u32) {
        self.keys.remove(&key);
        self.triggers.remove(&key);
    }

    fn triggers(&self, key: u32) -> KeyTriggers {
        self.triggers.get(&key).copied().unwrap_or_default()
    }

    /// Any armed timer (held key or deferred short) still pending?
    /// Drives the adaptive tick cadence (item 241 idle lever).
    pub fn has_pending(&self) -> bool {
        self.keys
            .values()
            .any(|t| t.down_at.is_some() || t.pending_fire_at.is_some())
    }

    /// Press down: immediate touch-start (if the key emits it) and armed
    /// long-press timer. Cancels a pending short (accumulated short taps
    /// are kept, as in the TS tracker).
    pub fn down(&mut self, key: u32, now: u64) -> Vec<(u32, PressType)> {
        let mut out = Vec::new();
        if self.triggers(key).touch_start {
            out.push((key, PressType::TouchStart));
        }
        let t = self.keys.entry(key).or_default();
        t.down_at = Some(now);
        t.long_fired = false;
        t.pending_fire_at = None;
        out
    }

    /// Release: touch-end (if applicable, also after a long) and resolution.
    pub fn up(&mut self, key: u32, now: u64) -> Vec<(u32, PressType)> {
        let mut out = Vec::new();
        let trig = self.triggers(key);
        if trig.touch_end {
            out.push((key, PressType::TouchEnd));
        }
        let t = self.keys.entry(key).or_default();
        t.down_at = None;
        if t.long_fired {
            t.long_fired = false;
            t.tap_count = 0; // the long press consumes accumulated short taps
            return out;
        }
        let prev_last_up = t.last_up_at;
        t.last_up_at = Some(now);
        if trig.triple {
            let chained = t.pending_fire_at.is_some() || t.tap_count > 0;
            let within = prev_last_up.map(|l| now.saturating_sub(l) <= self.double_gap_ms).unwrap_or(false);
            let count = if chained && within { (t.tap_count + 1).min(3) } else { 1 };
            t.tap_count = count;
            t.pending_fire_at = None;
            if count >= 3 {
                t.tap_count = 0;
                out.push((key, PressType::Triple));
            } else {
                t.pending_fire_at = Some(now + self.double_gap_ms);
            }
            return out;
        }
        if trig.double {
            let within = prev_last_up.map(|l| now.saturating_sub(l) <= self.double_gap_ms).unwrap_or(false);
            if within {
                t.pending_fire_at = None;
                t.tap_count = 0;
                out.push((key, PressType::Double));
            } else {
                t.pending_fire_at = Some(now + self.double_gap_ms);
                t.tap_count = 1;
            }
            return out;
        }
        out.push((key, PressType::Short));
        out
    }

    /// Expires timers (armed long and deferred shorts) at the injected time.
    pub fn poll(&mut self, now: u64) -> Vec<(u32, PressType)> {
        let mut out = Vec::new();
        let mut keys: Vec<u32> = self.keys.keys().copied().collect();
        keys.sort_unstable();
        for key in keys {
            let t = match self.keys.get_mut(&key) {
                Some(t) => t,
                None => continue,
            };
            if let Some(down_at) = t.down_at {
                if !t.long_fired && now >= down_at + self.long_ms {
                    t.long_fired = true;
                    out.push((key, PressType::Long));
                }
            }
            if let Some(fire_at) = t.pending_fire_at {
                if now >= fire_at {
                    t.pending_fire_at = None;
                    let n = t.tap_count;
                    t.tap_count = 0;
                    out.push((key, if n >= 2 { PressType::Double } else { PressType::Short }));
                }
            }
        }
        out
    }
}

// ---------------------------------------------------------------------------
// Local config (stable deviceId + geometry + last logical bounds).
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct LocalConfig {
    pub device_id: String,
    /// Local model: `None` = keys-only (item 239), `Some("plus")` = Plus
    /// with dials + touch strip (item 240). Changing it takes effect on
    /// the next binary start (documented restart requirement).
    pub model: Option<String>,
    pub cols: u32,
    pub rows: u32,
    pub bounds: Option<(f32, f32, f32, f32)>, // x, y, w, h (logical pixels)
    pub display_uuid: Option<String>,
    pub clickthrough_escape: bool,
    // ---- User definition fields (item 241; written by the launcher
    // supervisor from the daemon definition before each spawn) ----
    /// Display name sent in the WS `hello` (defaults to "Virtual Deck").
    pub name: Option<String>,
    /// Rest opacity in percent (15..90, default 40).
    pub opacity_rest: u32,
    /// Always-on-top while visible (default true). False -> plain
    /// window kind on every OS (applied at window creation).
    pub always_on_top: bool,
    /// Scale step S/M/L and its multiplier (0.75 / 1.0 / 1.25).
    pub scale: String,
    pub scale_factor: f32,
    /// False = paused definition: the binary exits with code 3.
    pub enabled: bool,
}

/// Scale step -> multiplier (mirror of the daemon's table).
pub fn scale_factor_for_step(scale: &str) -> f32 {
    match scale.trim().to_uppercase().as_str() {
        "S" => 0.75,
        "L" => 1.25,
        _ => 1.0,
    }
}

impl Default for LocalConfig {
    fn default() -> Self {
        Self {
            device_id: new_device_id(),
            model: None,
            cols: 5,
            rows: 3,
            bounds: None,
            display_uuid: None,
            clickthrough_escape: true,
            name: None,
            opacity_rest: 40,
            always_on_top: true,
            scale: "M".to_string(),
            scale_factor: 1.0,
            enabled: true,
        }
    }
}

impl LocalConfig {
    pub fn is_plus(&self) -> bool {
        self.model.as_deref() == Some("plus")
    }

    /// Rest opacity as a 0..1 factor (definition percent 15..90).
    pub fn rest_opacity(&self) -> f32 {
        (self.opacity_rest.clamp(15, 90) as f32) / 100.0
    }

    /// Display px -> unscaled logical px (all hit-testing happens in
    /// unscaled space; the render multiplies every size by the factor).
    pub fn unscale(&self, x: f32, y: f32) -> (f32, f32) {
        let s = if self.scale_factor.is_finite() && self.scale_factor > 0.01 {
            self.scale_factor
        } else {
            1.0
        };
        (x / s, y / s)
    }
}

/// Effective key geometry: the Plus model fixes 4x2 (its config cols/rows
/// are ignored); keys-only keeps the configurable geometry of item 239.
pub fn effective_cols_rows(model: Option<&str>, cols: u32, rows: u32) -> (u32, u32) {
    if model == Some("plus") {
        (PLUS_COLS, PLUS_ROWS)
    } else {
        (cols, rows)
    }
}

fn new_device_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let pid = std::process::id() as u64;
    let c = COUNTER.fetch_add(1, Ordering::Relaxed);
    let a = nanos ^ (pid << 32) ^ c.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let b = a.rotate_left(32) ^ nanos.wrapping_mul(0xbf58_476d_1ce4_e5b9) ^ (c << 17);
    format!(
        "virtual-deck-{:08x}-{:04x}-{:04x}-{:04x}-{:012x}",
        a & 0xffff_ffff,
        (a >> 32) & 0xffff,
        (b >> 16) & 0xffff,
        b & 0xffff,
        b & 0xffff_ffff_ffff
    )
}

pub fn valid_device_id(id: &str) -> bool {
    id.starts_with("virtual-deck-") && id.len() > "virtual-deck-".len() && id.len() <= 80
}

pub fn load_config(path: &Path) -> LocalConfig {
    let mut cfg = LocalConfig::default();
    let data = match std::fs::read_to_string(path) {
        Ok(d) => d,
        Err(_) => return cfg,
    };
    let v: serde_json::Value = match serde_json::from_str(&data) {
        Ok(v) => v,
        Err(_) => return cfg,
    };
    if let Some(id) = v.get("deviceId").and_then(|x| x.as_str()) {
        if valid_device_id(id) {
            cfg.device_id = id.to_string();
        }
    }
    if let Some(m) = v.get("model").and_then(|x| x.as_str()) {
        if m == "plus" {
            cfg.model = Some("plus".to_string());
        }
    }
    if let Some(c) = v.get("cols").and_then(|x| x.as_u64()) {
        if (1..=16).contains(&c) {
            cfg.cols = c as u32;
        }
    }
    if let Some(r) = v.get("rows").and_then(|x| x.as_u64()) {
        if (1..=16).contains(&r) {
            cfg.rows = r as u32;
        }
    }
    if let Some(b) = v.get("bounds") {
        let f = |k: &str| b.get(k).and_then(|x| x.as_f64()).filter(|n| n.is_finite()).map(|n| n as f32);
        if let (Some(x), Some(y), Some(w), Some(h)) = (f("x"), f("y"), f("w"), f("h")) {
            if w > 0.0 && h > 0.0 {
                cfg.bounds = Some((x, y, w, h));
            }
        }
    }
    if let Some(u) = v.get("displayUuid").and_then(|x| x.as_str()) {
        if !u.is_empty() {
            cfg.display_uuid = Some(u.to_string());
        }
    }
    if let Some(e) = v.get("clickthroughEscape").and_then(|x| x.as_bool()) {
        cfg.clickthrough_escape = e;
    }
    // ---- Item 241 definition fields (tolerant reads, daemon clamps) ----
    if let Some(n) = v.get("name").and_then(|x| x.as_str()) {
        let n = n.trim();
        if !n.is_empty() {
            cfg.name = Some(n.to_string());
        }
    }
    if let Some(o) = v.get("opacityRest").and_then(|x| x.as_f64()) {
        if o.is_finite() {
            cfg.opacity_rest = o.round().clamp(15.0, 90.0) as u32;
        }
    }
    if let Some(t) = v.get("alwaysOnTop").and_then(|x| x.as_bool()) {
        cfg.always_on_top = t;
    }
    if let Some(s) = v.get("scale").and_then(|x| x.as_str()) {
        let up = s.trim().to_uppercase();
        if up == "S" || up == "M" || up == "L" {
            cfg.scale = up.clone();
            cfg.scale_factor = scale_factor_for_step(&up);
        }
    }
    if let Some(f) = v.get("scaleFactor").and_then(|x| x.as_f64()) {
        // Explicit factor wins only when no valid step was present.
        if cfg.scale == "M" && f.is_finite() && (0.5..=2.0).contains(&f) {
            cfg.scale_factor = f as f32;
        }
    }
    if let Some(e) = v.get("enabled").and_then(|x| x.as_bool()) {
        cfg.enabled = e;
    } else if let Some(p) = v.get("paused").and_then(|x| x.as_bool()) {
        cfg.enabled = !p;
    }
    cfg
}

pub fn save_config(path: &Path, cfg: &LocalConfig) {
    let bounds = cfg.bounds.map(|(x, y, w, h)| {
        serde_json::json!({ "x": x, "y": y, "w": w, "h": h })
    });
    let v = serde_json::json!({
        "deviceId": cfg.device_id,
        "model": cfg.model,
        "cols": cfg.cols,
        "rows": cfg.rows,
        "bounds": bounds,
        "displayUuid": cfg.display_uuid,
        "clickthroughEscape": cfg.clickthrough_escape,
        "name": cfg.name,
        "opacityRest": cfg.opacity_rest,
        "alwaysOnTop": cfg.always_on_top,
        "scale": cfg.scale,
        "enabled": cfg.enabled,
    });
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, v.to_string()).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

/// Data-dir resolution (minimal replica of `updater::user_data_dir`:
/// `--data-dir` > `BUNDECK_DATA_DIR` > `%APPDATA%/BunDeck/data` (Win) >
/// `~/.local/share/BunDeck/data` (elsewhere); no legacy/repo heuristics).
pub fn resolve_data_dir(cli: Option<&str>) -> PathBuf {
    if let Some(d) = cli {
        if !d.trim().is_empty() {
            return PathBuf::from(d);
        }
    }
    if let Ok(d) = std::env::var("BUNDECK_DATA_DIR") {
        if !d.trim().is_empty() {
            return PathBuf::from(d);
        }
    }
    #[cfg(windows)]
    {
        let base = std::env::var("APPDATA")
            .or_else(|_| std::env::var("LOCALAPPDATA"))
            .unwrap_or_else(|_| ".".to_string());
        return PathBuf::from(base).join("BunDeck").join("data");
    }
    #[cfg(not(windows))]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(".local").join("share").join("BunDeck").join("data");
        }
        return PathBuf::from(".bundeck-data");
    }
}

// ---------------------------------------------------------------------------
// Position clamp against present displays (pure; fake displays in tests).
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    fn contains_point(&self, px: f32, py: f32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }
}

/// Initial window origin: saved bounds if its corner is still inside a
/// present display (with at least 40 px visible); otherwise the primary
/// display's bottom-right corner (`displays[0]`).
pub fn clamp_origin(
    saved: Option<(f32, f32)>,
    win_w: f32,
    win_h: f32,
    displays: &[Rect],
) -> (f32, f32) {
    let primary = displays.first().copied().unwrap_or(Rect { x: 0.0, y: 0.0, w: 1280.0, h: 800.0 });
    let fallback = (primary.x + primary.w - win_w - 16.0, primary.y + primary.h - win_h - 16.0);
    let Some((sx, sy)) = saved else { return fallback };
    for d in displays {
        if d.contains_point(sx, sy) {
            let min_x = d.x - (win_w - 40.0).max(0.0);
            let max_x = d.x + d.w - 40.0;
            let min_y = d.y;
            let max_y = d.y + d.h - 40.0;
            return (sx.clamp(min_x, max_x.max(min_x)), sy.clamp(min_y, max_y.max(min_y)));
        }
    }
    fallback
}

/// Window size for the keys model: exactly the grid — `cols`×`rows`
/// cells of `KEY_PX` separated by the web plate gap, with NO outer
/// padding and NO grab band. GPUI window bounds are client-rect
/// bounds, so the visible content area is exactly this size (on
/// Windows the platform compensates the frame via its measured
/// border offset; for the PopUp kind the offset is zero).
pub fn window_size(cols: u32, rows: u32) -> (f32, f32) {
    let cols = cols.max(1);
    let rows = rows.max(1);
    let w = cols as f32 * KEY_PX + (cols - 1) as f32 * GAP_PX;
    let h = rows as f32 * KEY_PX + (rows - 1) as f32 * GAP_PX;
    (w, h)
}

/// Linux input-region cells (UNVERIFIED without Linux HW): rects
/// (x, y, w, h) of each key cell, in window-local logical pixels.
/// Inter-cell gaps stay outside the region.
pub fn linux_input_cells(cols: u32, rows: u32) -> Vec<(f32, f32, f32, f32)> {
    let mut out = Vec::new();
    for r in 0..rows {
        for c in 0..cols {
            out.push((
                c as f32 * (KEY_PX + GAP_PX),
                r as f32 * (KEY_PX + GAP_PX),
                KEY_PX,
                KEY_PX,
            ));
        }
    }
    out
}

/// Window size for the effective model (Plus: 4x2 keys at 120 px,
/// then strip row, then dial card row — the web plate order — zones
/// separated by the plate gap and nothing else; keys-only: the exact
/// grid of `window_size`). Total height is order-independent.
pub fn window_size_for(model: Option<&str>, cols: u32, rows: u32) -> (f32, f32) {
    if model == Some("plus") {
        let w = PLUS_COLS as f32 * PLUS_KEY_PX + (PLUS_COLS - 1) as f32 * GAP_PX;
        let keys_h = PLUS_ROWS as f32 * PLUS_KEY_PX + (PLUS_ROWS - 1) as f32 * GAP_PX;
        let h = PLUS_SEG_H_PX + GAP_PX + DIAL_CARD_H_PX + GAP_PX + keys_h;
        (w, h)
    } else {
        window_size(cols, rows)
    }
}

/// Drag edge under a window-local point (unscaled logical px), if the
/// point lies on the thin perimeter border used to move the window.
/// Key/dial/strip centres are never on an edge (pure; testable).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DragEdge {
    Top,
    Bottom,
    Left,
    Right,
}

/// Minimized square edge (logical px, unscaled): a small always-
/// visible tile; clicking it restores the full deck (item 245).
pub const MINI_PX: f32 = 56.0;
/// Close/minimize button target size and inset from the window's
/// top-right corner (logical px, unscaled; item 245).
pub const CHROME_BTN_PX: f32 = 28.0;
pub const CHROME_BTN_INSET_PX: f32 = 6.0;
pub const CHROME_BTN_GAP_PX: f32 = 6.0;

/// Minimized tile edge at a UI scale factor (pure).
pub fn mini_size_scaled(factor: f32) -> f32 {
    let f = if factor.is_finite() && factor > 0.01 { factor } else { 1.0 };
    MINI_PX * f
}

/// (close, minimize) button rects (x, y, w, h) in unscaled logical
/// px for a window of width `win_w`: top-right corner, close at the
/// extreme corner (pure).
pub fn chrome_button_rects(win_w: f32) -> ((f32, f32, f32, f32), (f32, f32, f32, f32)) {
    let y = CHROME_BTN_INSET_PX;
    let close_x = win_w - CHROME_BTN_INSET_PX - CHROME_BTN_PX;
    let min_x = close_x - CHROME_BTN_GAP_PX - CHROME_BTN_PX;
    (
        (close_x, y, CHROME_BTN_PX, CHROME_BTN_PX),
        (min_x, y, CHROME_BTN_PX, CHROME_BTN_PX),
    )
}

fn point_in_rect(x: f32, y: f32, r: (f32, f32, f32, f32)) -> bool {
    x >= r.0 && x < r.0 + r.2 && y >= r.1 && y < r.1 + r.3
}

/// Interactive rects (keys/strip/dial cards + chrome buttons) in
/// unscaled logical px: points inside these never start a window
/// drag (pure; the render layers mirror this hit classification).
pub fn interactive_rects(
    model: Option<&str>,
    cols: u32,
    rows: u32,
    win_w: f32,
) -> Vec<(f32, f32, f32, f32)> {
    let mut out = if model == Some("plus") {
        linux_input_cells_plus()
    } else {
        linux_input_cells(cols, rows)
    };
    let (close, minimize) = chrome_button_rects(win_w);
    out.push(close);
    out.push(minimize);
    out
}

/// Centre-press candidate while a dial press may still convert
/// into a rotation drag (item 248).
pub struct DialGrab {
    pub idx: u32,
    /// Unscaled window-local press position.
    pub down_pos: (f32, f32),
    /// Unscaled window-local angle at press time.
    pub down_angle: f64,
    /// True once the press converted into an active rotation drag.
    pub rotating: bool,
}

/// Movement (unscaled px) from the press point that converts a
/// centre press into a rotation drag (pure).
pub const DIAL_GRAB_CONVERT_PX: f32 = 6.0;

pub fn grab_should_rotate(down: (f32, f32), pos: (f32, f32)) -> bool {
    let dx = pos.0 - down.0;
    let dy = pos.1 - down.1;
    (dx * dx + dy * dy).sqrt() > DIAL_GRAB_CONVERT_PX
}

/// Minimized-tile click vs drag discrimination (pure; item 245):
/// a press released within 4 scaled px of where it started counts
/// as a click (restore); anything further was a window drag.
pub fn mini_click_is_restore(down: (f32, f32), up: (f32, f32), factor: f32) -> bool {
    let f = if factor.is_finite() && factor > 0.01 { factor } else { 1.0 };
    let dx = up.0 - down.0;
    let dy = up.1 - down.1;
    (dx * dx + dy * dy).sqrt() <= 4.0 * f
}

/// Is a window-local point (unscaled logical px) a drag-from-background
/// point: inside the window but outside every interactive rect
/// (gaps between cells/zones)? A simple click there is a no-op (the
/// OS move session ends without displacement); dragging moves the
/// window. Perimeter-edge dragging is `drag_edge_at` (pure).
pub fn is_drag_point(
    x: f32,
    y: f32,
    model: Option<&str>,
    cols: u32,
    rows: u32,
    win_w: f32,
    win_h: f32,
) -> bool {
    if !x.is_finite() || !y.is_finite() || win_w <= 0.0 || win_h <= 0.0 {
        return false;
    }
    if x < 0.0 || y < 0.0 || x >= win_w || y >= win_h {
        return false;
    }
    !interactive_rects(model, cols, rows, win_w)
        .iter()
        .any(|r| point_in_rect(x, y, *r))
}

pub fn drag_edge_at(x: f32, y: f32, win_w: f32, win_h: f32) -> Option<DragEdge> {
    if !x.is_finite() || !y.is_finite() || win_w <= 0.0 || win_h <= 0.0 {
        return None;
    }
    if x < 0.0 || y < 0.0 || x >= win_w || y >= win_h {
        return None;
    }
    if y < DRAG_BORDER_PX {
        return Some(DragEdge::Top);
    }
    if y >= win_h - DRAG_BORDER_PX {
        return Some(DragEdge::Bottom);
    }
    if x < DRAG_BORDER_PX {
        return Some(DragEdge::Left);
    }
    if x >= win_w - DRAG_BORDER_PX {
        return Some(DragEdge::Right);
    }
    None
}

/// Window size at a UI scale factor (item 241: S/M/L multiply the
/// whole unscaled geometry; hit-testing unscales pointer coords).
pub fn window_size_for_scaled(model: Option<&str>, cols: u32, rows: u32, factor: f32) -> (f32, f32) {
    let f = if factor.is_finite() && factor > 0.01 { factor } else { 1.0 };
    let (w, h) = window_size_for(model, cols, rows);
    (w * f, h * f)
}

/// Height of the Plus key grid (logical px): zones stack in the web
/// plate's order — **keys, then strip, then dials** (`StageBoard`:
/// `.bd-plate` first, then `.bd-dials` with the strip on top of the
/// dial row). The strip therefore sits directly under the grid.
pub fn plus_keys_height() -> f32 {
    PLUS_ROWS as f32 * PLUS_KEY_PX + (PLUS_ROWS - 1) as f32 * GAP_PX
}

/// Top-left corner (window-local logical px) of the Plus strip row:
/// directly under the key grid (plate order: keys → strip → dials).
pub fn plus_strip_origin() -> (f32, f32) {
    (0.0, plus_keys_height() + GAP_PX)
}

/// Top-left corner of dial card `idx` and its centre (window-local px).
pub fn plus_dial_center(idx: u32) -> (f32, f32) {
    let (ox, oy) = plus_strip_origin();
    let x = ox + idx as f32 * (PLUS_KEY_PX + GAP_PX) + PLUS_KEY_PX / 2.0;
    let y = oy + PLUS_SEG_H_PX + GAP_PX + DIAL_CARD_H_PX / 2.0;
    (x, y)
}

/// Hit zone of a point over a dial card (window-local px), if any.
/// The card is the whole dial surface (web plate `.bd-dial`): inside
/// the push-centre radius a press is the dial push; anywhere else on
/// the card a drag rotates (circular drag around the card centre).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum DialZone {
    Center(u32),
    Ring(u32),
}

impl DialZone {
    pub fn encoder_index(&self) -> u32 {
        match self {
            DialZone::Center(i) | DialZone::Ring(i) => *i,
        }
    }
}

pub fn dial_zone_at(x: f32, y: f32) -> Option<DialZone> {
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    let (ox, oy) = plus_strip_origin();
    let row_top = oy + PLUS_SEG_H_PX + GAP_PX;
    if y < row_top || y >= row_top + DIAL_CARD_H_PX {
        return None;
    }
    let rel = x - ox;
    if rel < 0.0 {
        return None;
    }
    let cell = PLUS_KEY_PX + GAP_PX;
    let idx = (rel / cell) as u32;
    if idx >= PLUS_NUM_ENCODERS {
        return None;
    }
    let cell_left = ox + idx as f32 * cell;
    if x < cell_left || x >= cell_left + PLUS_KEY_PX {
        return None; // gap between cards
    }
    let (cx, cy) = plus_dial_center(idx);
    let dx = x - cx;
    let dy = y - cy;
    let r = (dx * dx + dy * dy).sqrt();
    if r <= DIAL_CENTER_R_PX {
        return Some(DialZone::Center(idx));
    }
    Some(DialZone::Ring(idx))
}

/// Dial index under a point anywhere in the dial row (for wheel events,
/// which GPUI addresses by position), if any.
pub fn dial_index_at(x: f32, y: f32) -> Option<u32> {
    dial_zone_at(x, y).map(|z| z.encoder_index()).or_else(|| {
        if !x.is_finite() || !y.is_finite() {
            return None;
        }
        let (ox, oy) = plus_strip_origin();
        let row_top = oy + PLUS_SEG_H_PX + GAP_PX;
        if y < row_top || y >= row_top + DIAL_CARD_H_PX || x < ox {
            return None;
        }
        let idx = ((x - ox) / (PLUS_KEY_PX + GAP_PX)) as u32;
        (idx < PLUS_NUM_ENCODERS).then_some(idx)
    })
}

/// Strip segment + model-space position (0..800 x 0..100) under a display
/// point, if inside the strip row.
pub fn strip_segment_at_display(x: f32, y: f32) -> Option<(u32, (f32, f32))> {
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    let (ox, oy) = plus_strip_origin();
    if y < oy || y >= oy + PLUS_SEG_H_PX || x < ox {
        return None;
    }
    let rel = x - ox;
    let cell = PLUS_SEG_W_PX + GAP_PX;
    let idx = (rel / cell) as u32;
    if idx >= PLUS_NUM_ENCODERS {
        return None;
    }
    let seg_left = ox + idx as f32 * cell;
    if x >= seg_left + PLUS_SEG_W_PX {
        return None; // gap between segments
    }
    let local_x = (x - seg_left) * (STRIP_SEG_W / PLUS_SEG_W_PX);
    let model_y = (y - oy) * (STRIP_SEG_H / PLUS_SEG_H_PX);
    Some((idx, (idx as f32 * STRIP_SEG_W + local_x, model_y)))
}

/// Model-space strip position clamped into the 800x100 window (used while
/// a strip gesture is being dragged, even if the pointer leaves the row).
pub fn strip_model_pos_clamped(x: f32, y: f32) -> (f32, f32) {
    let (ox, oy) = plus_strip_origin();
    let disp_x = x.clamp(ox, ox + PLUS_NUM_ENCODERS as f32 * PLUS_SEG_W_PX + (PLUS_NUM_ENCODERS - 1) as f32 * GAP_PX);
    let rel = disp_x - ox;
    let cell = PLUS_SEG_W_PX + GAP_PX;
    let idx = ((rel / cell) as u32).min(PLUS_NUM_ENCODERS - 1);
    let seg_left = ox + idx as f32 * cell;
    let local_x = (disp_x - seg_left).clamp(0.0, PLUS_SEG_W_PX) * (STRIP_SEG_W / PLUS_SEG_W_PX);
    let model_y = ((y - oy) * (STRIP_SEG_H / PLUS_SEG_H_PX)).clamp(0.0, STRIP_SEG_H);
    (idx as f32 * STRIP_SEG_W + local_x, model_y)
}

/// Linux input-region cells for the Plus window (window-local
/// logical px), in plate order: key cells, strip cells, dial cards.
pub fn linux_input_cells_plus() -> Vec<(f32, f32, f32, f32)> {
    let mut out = Vec::new();
    let (ox, oy) = plus_strip_origin();
    for r in 0..PLUS_ROWS {
        for c in 0..PLUS_COLS {
            out.push((
                ox + c as f32 * (PLUS_KEY_PX + GAP_PX),
                r as f32 * (PLUS_KEY_PX + GAP_PX),
                PLUS_KEY_PX,
                PLUS_KEY_PX,
            ));
        }
    }
    for i in 0..PLUS_NUM_ENCODERS {
        out.push((ox + i as f32 * (PLUS_SEG_W_PX + GAP_PX), oy, PLUS_SEG_W_PX, PLUS_SEG_H_PX));
    }
    let dial_top = oy + PLUS_SEG_H_PX + GAP_PX;
    for i in 0..PLUS_NUM_ENCODERS {
        out.push((ox + i as f32 * (PLUS_KEY_PX + GAP_PX), dial_top, PLUS_KEY_PX, DIAL_CARD_H_PX));
    }
    out
}

pub fn is_wayland_display(v: Option<&str>) -> bool {
    matches!(v, Some(s) if !s.trim().is_empty())
}

/// Window kind per OS (item 238 spike decisions). With
/// `always_on_top == false` (item 241 setting) the deck is a plain
/// window on every OS; GPUI fixes the kind at creation, so toggling
/// it requires a process restart (the supervisor does exactly that).
pub fn window_kind_for(always_on_top: bool) -> WindowKind {
    if !always_on_top {
        return WindowKind::Normal;
    }
    #[cfg(windows)]
    {
        WindowKind::PopUp // WS_EX_TOPMOST real (Floating is NOT topmost on Win)
    }
    #[cfg(target_os = "macos")]
    {
        WindowKind::Floating // NSPanel level 3 (item 239)
    }
    #[cfg(target_os = "linux")]
    {
        // X11: PopUp (override-redirect); Wayland: plain toplevel (the
        // compositor decides position/above; LayerShell out of this phase).
        if is_wayland_display(std::env::var("WAYLAND_DISPLAY").ok().as_deref()) {
            WindowKind::Normal
        } else {
            WindowKind::PopUp
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        WindowKind::Normal
    }
}

// ---------------------------------------------------------------------------
// `virtualdeck.keys` protocol (defensive decoding, pure).
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct KeyImageMsg {
    pub position: u32,
    pub width: u32,
    pub height: u32,
    pub button_id: String,
    pub triggers: Vec<String>,
    pub data: Vec<u8>, // raw RGB (empty on tombstones)
}

#[derive(Clone, Debug)]
pub struct KeysUpdate {
    pub page_id: Option<String>,
    pub profile_id: Option<String>,
    pub keys: Vec<KeyImageMsg>,
}

impl KeysUpdate {
    pub fn replace_page(&self, current: Option<&str>) -> bool {
        match (&self.page_id, current) {
            (Some(p), Some(c)) => p != c,
            (Some(_), None) => true,
            _ => false,
        }
    }
}

/// Decodes a `virtualdeck.keys` payload. Never panics: shape errors
/// return Err (the caller ignores the whole message) and individual
/// invalid keys are dropped while valid ones are kept.
pub fn decode_keys_payload(payload: &serde_json::Value) -> Result<KeysUpdate, String> {
    let keys_v = payload
        .get("keys")
        .ok_or_else(|| "virtualdeck.keys without keys field".to_string())?;
    let arr = keys_v
        .as_array()
        .ok_or_else(|| "virtualdeck.keys.keys is not an array".to_string())?;
    let get_str = |k: &str| payload.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
    let mut keys = Vec::new();
    for item in arr {
        if let Some(k) = decode_one_key(item) {
            keys.push(k);
        }
    }
    Ok(KeysUpdate { page_id: get_str("pageId"), profile_id: get_str("profileId"), keys })
}

fn decode_one_key(item: &serde_json::Value) -> Option<KeyImageMsg> {
    let position = item.get("position")?.as_u64()? as u32;
    if position >= 4096 {
        return None;
    }
    let width = item.get("width")?.as_u64()? as u32;
    let height = item.get("height")?.as_u64()? as u32;
    let format = item.get("format")?.as_str()?;
    if format != "rgb" {
        return None; // only format emitted in this phase
    }
    let data_b64 = item.get("data")?.as_str()?;
    if width == 0 || height == 0 {
        // Tombstone: clears the cell (no image).
        return Some(KeyImageMsg { position, width, height, button_id: String::new(), triggers: Vec::new(), data: Vec::new() });
    }
    if width > 1024 || height > 1024 {
        return None;
    }
    let data = base64::engine::general_purpose::STANDARD.decode(data_b64).ok()?;
    if data.len() != width as usize * height as usize * 3 {
        return None; // geometry inconsistent with the buffer
    }
    let button_id = item.get("buttonId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let triggers = item
        .get("triggers")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|t| t.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    Some(KeyImageMsg { position, width, height, button_id, triggers, data })
}

/// RGB (daemon) → opaque RGBA for `image::Frame` (alpha 255).
pub fn rgb_to_rgba(rgb: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    let n = width as usize * height as usize;
    if rgb.len() != n * 3 {
        return None;
    }
    let mut out = Vec::with_capacity(n * 4);
    for px in rgb.chunks_exact(3) {
        out.push(px[0]);
        out.push(px[1]);
        out.push(px[2]);
        out.push(255);
    }
    Some(out)
}

// ---------------------------------------------------------------------------
// `virtualdeck.strip` protocol (defensive decoding, pure; item 240).
// Wire shape: {deviceId, pageId, profileId, segments:[{index, width,
// height, format:'rgb', data:base64, encoderId?, triggers?}]}. Buffers
// arrive already oriented for the logical window: no rotation in Rust.
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct StripSegmentMsg {
    pub index: u32,
    pub width: u32,
    pub height: u32,
    pub encoder_id: String,
    pub triggers: Vec<String>,
    pub data: Vec<u8>, // raw RGB (empty on tombstones)
}

#[derive(Clone, Debug)]
pub struct StripUpdate {
    pub page_id: Option<String>,
    pub profile_id: Option<String>,
    pub segments: Vec<StripSegmentMsg>,
}

impl StripUpdate {
    pub fn replace_page(&self, current: Option<&str>) -> bool {
        match (&self.page_id, current) {
            (Some(p), Some(c)) => p != c,
            (Some(_), None) => true,
            _ => false,
        }
    }
}

/// Decodes a `virtualdeck.strip` payload. Never panics: shape errors
/// return Err (the caller ignores the whole message) and individual
/// invalid segments are dropped while valid ones are kept.
pub fn decode_strip_payload(payload: &serde_json::Value) -> Result<StripUpdate, String> {
    let segs_v = payload
        .get("segments")
        .ok_or_else(|| "virtualdeck.strip without segments field".to_string())?;
    let arr = segs_v
        .as_array()
        .ok_or_else(|| "virtualdeck.strip.segments is not an array".to_string())?;
    let get_str = |k: &str| payload.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
    let mut segments = Vec::new();
    for item in arr {
        if let Some(s) = decode_one_segment(item) {
            segments.push(s);
        }
    }
    Ok(StripUpdate { page_id: get_str("pageId"), profile_id: get_str("profileId"), segments })
}

fn decode_one_segment(item: &serde_json::Value) -> Option<StripSegmentMsg> {
    let index = item.get("index")?.as_u64()? as u32;
    if index >= 64 {
        return None;
    }
    let width = item.get("width")?.as_u64()? as u32;
    let height = item.get("height")?.as_u64()? as u32;
    let format = item.get("format")?.as_str()?;
    if format != "rgb" {
        return None; // only format emitted by the daemon
    }
    let data_b64 = item.get("data")?.as_str()?;
    if width == 0 || height == 0 {
        // Tombstone: clears the segment (no image).
        return Some(StripSegmentMsg { index, width, height, encoder_id: String::new(), triggers: Vec::new(), data: Vec::new() });
    }
    if width > 1024 || height > 1024 {
        return None;
    }
    let data = base64::engine::general_purpose::STANDARD.decode(data_b64).ok()?;
    if data.len() != width as usize * height as usize * 3 {
        return None; // geometry inconsistent with the buffer
    }
    let encoder_id = item.get("encoderId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let triggers = item
        .get("triggers")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|t| t.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    Some(StripSegmentMsg { index, width, height, encoder_id, triggers, data })
}

// ---------------------------------------------------------------------------
// Plus gesture conversions (pure, injected events; item 240).
//
// Wheel -> ticks conversion mirrors the web dial wheel
// (`VirtualDeckDevPane.onDialWheel`, item 247): 100 deltaY units
// accumulate per tick, so one typical notch = one tick in both
// surfaces. Only the vertical component counts; positive =
// wheel forward/up = clockwise (+). GPUI delivers Lines (Windows:
// notches x the system lines-per-notch, default 3) or Pixels
// (precision devices); both normalize to the same 100-units-per-
// tick accumulator with fractional carry (smooth trackpads move
// the texture continuously and emit a tick per 100 units).
// ---------------------------------------------------------------------------

/// Logical pixels of precision scroll that complete one tick
/// (mirrors the web's 100 deltaY units per tick).
pub const PX_PER_TICK: f32 = 100.0;
/// Lines that complete one tick: Windows delivers one notch as the
/// system lines-per-notch (default 3), matching the web's
/// 100-units-per-notch browser delta.
pub const LINES_PER_TICK: f32 = 3.0;
/// Wheel texture travel per GPUI line (3 lines/notch x 2px = 6px
/// per notch, the example's per-event shift).
pub const TURN_PER_LINE_PX: f32 = 2.0;
/// Wheel texture travel per precision pixel (100px/tick x 0.06 =
/// 6px per tick-equivalent, continuous for smooth trackpads).
pub const TURN_PER_PIXEL_PX: f32 = 0.06;

/// Per-dial wheel accumulator (fractional tick carry across events).
#[derive(Clone, Copy, Debug, Default)]
pub struct WheelTicks {
    carry: f32,
}

impl WheelTicks {
    pub fn new() -> Self {
        Self { carry: 0.0 }
    }

    fn add_tick_units(&mut self, units: f32) -> i32 {
        if !units.is_finite() {
            return 0;
        }
        let total = self.carry + units;
        let whole = total.trunc();
        self.carry = total - whole;
        whole as i32
    }

    /// Lines delta (vertical): LINES_PER_TICK lines = 1 tick (one
    /// physical notch = one tick, as in the web simulator).
    pub fn add_lines(&mut self, y: f32) -> i32 {
        self.add_tick_units(y / LINES_PER_TICK)
    }

    /// Pixels delta (vertical): PX_PER_TICK px = 1 tick, remainder carries.
    pub fn add_pixels(&mut self, y: f32) -> i32 {
        self.add_tick_units(y / PX_PER_TICK)
    }

    pub fn reset(&mut self) {
        self.carry = 0.0;
    }
}

/// Degrees of circular drag around the dial centre that complete one tick.
pub const DEGREES_PER_TICK: f64 = 30.0;

/// Angle (degrees) of a point around a centre. Screen coordinates have y
/// pointing down, so a clockwise drag yields increasing angles: positive
/// accumulated degrees = clockwise = cw (+ ticks).
pub fn dial_angle_deg(center: (f32, f32), pos: (f32, f32)) -> f64 {
    (pos.1 as f64 - center.1 as f64).atan2(pos.0 as f64 - center.0 as f64).to_degrees()
}

/// Shortest signed delta from `from_deg` to `to_deg` in (-180, 180]
/// (pure; continuous drag tracking across the ±180 seam).
pub fn angle_delta_deg(from_deg: f64, to_deg: f64) -> f64 {
    let mut d = to_deg - from_deg;
    while d > 180.0 {
        d -= 360.0;
    }
    while d <= -180.0 {
        d += 360.0;
    }
    d
}

/// Texture travel for a continuous drag rotation (pure): the wheel
/// texture follows the pointer angle continuously (6px per 30°
/// sector, the same rate at which ticks are emitted), instead of
/// jumping only when a sector completes.
pub fn turn_delta_for_angle(deg: f64) -> f32 {
    (deg * (WHEEL_TURN_PER_TICK_PX as f64 / DEGREES_PER_TICK)) as f32
}

/// Per-dial circular-drag accumulator (~30 accumulated degrees = 1 tick).
#[derive(Clone, Copy, Debug, Default)]
pub struct DialDragTracker {
    last_angle_deg: Option<f64>,
    accum_deg: f64,
}

impl DialDragTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn begin(&mut self, angle_deg: f64) {
        self.last_angle_deg = Some(angle_deg);
        self.accum_deg = 0.0;
    }

    /// Feeds a new pointer angle; returns the signed ticks completed by
    /// this move (0 when the accumulated rotation has not reached a tick).
    pub fn move_to(&mut self, angle_deg: f64) -> i32 {
        let Some(last) = self.last_angle_deg else { return 0 };
        if !angle_deg.is_finite() {
            return 0;
        }
        // Shortest-path delta in (-180, 180].
        let mut delta = angle_deg - last;
        while delta > 180.0 {
            delta -= 360.0;
        }
        while delta <= -180.0 {
            delta += 360.0;
        }
        self.last_angle_deg = Some(angle_deg);
        self.accum_deg += delta;
        let whole = (self.accum_deg / DEGREES_PER_TICK).trunc();
        self.accum_deg -= whole * DEGREES_PER_TICK;
        whole as i32
    }

    pub fn end(&mut self) {
        self.last_angle_deg = None;
        self.accum_deg = 0.0;
    }
}

/// Strip long-tap threshold: same 500 ms as the key/dial push tracker.
pub const STRIP_LONG_MS: u64 = 500;
/// Minimum horizontal model-px displacement that makes a drag a swipe.
pub const STRIP_SWIPE_MIN_MODEL_PX: f32 = 40.0;

/// Encoder index of a model-space strip x (segments of 200 px).
pub fn strip_encoder_at(x: f32, num_segments: u32) -> Option<u32> {
    if !x.is_finite() || x < 0.0 {
        return None;
    }
    let idx = (x / STRIP_SEG_W).floor() as u32;
    (idx < num_segments).then_some(idx)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StripAction {
    Touch { encoder: u32, position: (f32, f32) },
    LongTouch { encoder: u32, position: (f32, f32) },
    Swipe { encoder: u32, from: (f32, f32), to: (f32, f32) },
}

fn strip_is_swipe(from: (f32, f32), to: (f32, f32)) -> bool {
    (to.0 - from.0).abs() >= STRIP_SWIPE_MIN_MODEL_PX
}

#[derive(Clone, Copy)]
struct StripActive {
    from: (f32, f32),
    cur: (f32, f32),
    start_ms: u64,
    long_fired: bool,
}

/// Strip gesture tracker (item 240): tap = touch on release, hold >= the
/// long threshold = longTouch fired once by poll (release then silent),
/// horizontal drag past the swipe minimum = swipe with from/to, resolved
/// by the segment of `from` (mirrors the physical driver's lcdSwipe).
/// One action per gesture, at most.
#[derive(Clone)]
pub struct StripGestureTracker {
    long_ms: u64,
    num_segments: u32,
    active: Option<StripActive>,
}

impl StripGestureTracker {
    pub fn new(long_ms: u64, num_segments: u32) -> Self {
        Self { long_ms, num_segments, active: None }
    }

    pub fn is_active(&self) -> bool {
        self.active.is_some()
    }

    pub fn down(&mut self, pos: (f32, f32), now: u64) {
        if strip_encoder_at(pos.0, self.num_segments).is_none() {
            self.active = None;
            return;
        }
        self.active = Some(StripActive { from: pos, cur: pos, start_ms: now, long_fired: false });
    }

    pub fn move_to(&mut self, pos: (f32, f32)) {
        if let Some(a) = self.active.as_mut() {
            a.cur = pos;
        }
    }

    fn is_swipe(&self, a: &StripActive, to: (f32, f32)) -> bool {
        strip_is_swipe(a.from, to)
    }

    /// Expires the long tap at the injected time (called from the tick).
    pub fn poll(&mut self, now: u64) -> Vec<StripAction> {
        let mut out = Vec::new();
        if let Some(a) = self.active.as_mut() {
            if !a.long_fired && !strip_is_swipe(a.from, a.cur) && now >= a.start_ms + self.long_ms {
                a.long_fired = true;
                if let Some(enc) = strip_encoder_at(a.cur.0, self.num_segments) {
                    out.push(StripAction::LongTouch { encoder: enc, position: a.cur });
                }
            }
        }
        out
    }

    /// Release: swipe if the drag crossed the horizontal minimum, else
    /// tap — unless the long tap already fired (then silent, consumed).
    pub fn up(&mut self, pos: (f32, f32), _now: u64) -> Vec<StripAction> {
        let Some(a) = self.active.take() else { return Vec::new() };
        if a.long_fired {
            return Vec::new();
        }
        if self.is_swipe(&a, pos) {
            return match strip_encoder_at(a.from.0, self.num_segments) {
                Some(enc) => vec![StripAction::Swipe { encoder: enc, from: a.from, to: pos }],
                None => Vec::new(),
            };
        }
        match strip_encoder_at(pos.0, self.num_segments) {
            Some(enc) => vec![StripAction::Touch { encoder: enc, position: pos }],
            None => Vec::new(),
        }
    }

    pub fn cancel(&mut self) {
        self.active = None;
    }
}

/// Dial push triggers for the shared tracker, from the strip segment's
/// additive `triggers` list (`push:double` / `push:triple` enable the
/// deferred multi-tap resolution; absent = plain short/long).
pub fn dial_triggers_from_list(list: &[String]) -> KeyTriggers {
    KeyTriggers {
        double: list.iter().any(|t| t == "push:double"),
        triple: list.iter().any(|t| t == "push:triple"),
        touch_start: false,
        touch_end: false,
    }
}

fn make_render_image(width: u32, height: u32, rgba: Vec<u8>) -> Option<std::sync::Arc<RenderImage>> {
    let buf = image::RgbaImage::from_raw(width, height, rgba)?;
    Some(std::sync::Arc::new(RenderImage::new(smallvec::smallvec![
        image::Frame::new(buf)
    ])))
}

// ---------------------------------------------------------------------------
// Port discovery + press REST payload (launcher pattern).
// ---------------------------------------------------------------------------

pub fn api_port() -> u16 {
    std::env::var("PORT").ok().and_then(|v| v.parse().ok()).unwrap_or(3001)
}

pub fn parse_ws_port(config_json: &str) -> Option<u16> {
    let v: serde_json::Value = serde_json::from_str(config_json).ok()?;
    let p = v.get("wsPort")?.as_u64()?;
    if p > 0 && p < 65536 {
        Some(p as u16)
    } else {
        None
    }
}

/// WS port via the daemon's `GET /config` (fallback env `WS_PORT` / 3003),
/// exactly like `capture.rs` in the launcher. No new ports.
pub fn discover_ws_port() -> u16 {
    let url = format!("http://127.0.0.1:{}/config", api_port());
    let agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1500)))
            .build(),
    );
    if let Ok(mut res) = agent.get(&url).call() {
        if let Ok(text) = res.body_mut().read_to_string() {
            if let Some(p) = parse_ws_port(&text) {
                return p;
            }
        }
    }
    std::env::var("WS_PORT").ok().and_then(|v| v.parse().ok()).unwrap_or(3003)
}

/// Canonical `POST /api/v1/buttons/press` body (mirror of the HW driver's
/// `postPress`, with our own `source` and deviceId).
pub fn build_press_body(
    button_id: &str,
    press_type: PressType,
    page_id: Option<&str>,
    profile_id: Option<&str>,
    position: u32,
    device_id: &str,
) -> serde_json::Value {
    serde_json::json!({
        "buttonId": button_id,
        "pressType": press_type.as_str(),
        "context": {
            "buttonId": button_id,
            "pageId": page_id,
            "profileId": profile_id,
            "position": position,
            "source": PRESS_SOURCE,
            "deviceId": device_id,
        }
    })
}

/// WS `hello` payload. Keys-only keeps the exact item-239 shape; Plus
/// additionally declares `model`/`numEncoders`/`numLcdSegments` coherent
/// with `DECK_MODELS.plus` (4x2 keys, 4 encoders, 1 LCD segment).
pub fn build_hello_payload(cfg: &LocalConfig) -> serde_json::Value {
    let (cols, rows) = effective_cols_rows(cfg.model.as_deref(), cfg.cols, cfg.rows);
    let mut payload = serde_json::json!({
        "deviceId": cfg.device_id,
        "kind": "virtual-deck",
        "name": cfg.name.as_deref().unwrap_or("Virtual Deck"),
        "cols": cols,
        "rows": rows,
    });
    if cfg.is_plus() {
        payload["model"] = serde_json::json!("plus");
        payload["numEncoders"] = serde_json::json!(PLUS_NUM_ENCODERS);
        payload["numLcdSegments"] = serde_json::json!(PLUS_NUM_LCD_SEGMENTS);
    }
    payload
}

/// Reports window visibility to the daemon definition (`PUT
/// {windowShown}`; item 245). The Close button reports `false`
/// before quitting so the launcher supervisor does not respawn the
/// deck on its next poll; the daemon sets `true` again on hello.
pub fn put_window_shown(api: u16, device_id: &str, shown: bool) -> bool {
    let agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(2000)))
            .timeout_per_read(Some(Duration::from_millis(2000)))
            .timeout_per_write(Some(Duration::from_millis(2000)))
            .build(),
    );
    let url = format!(
        "http://127.0.0.1:{api}/api/v1/virtual-decks/{}",
        device_id
    );
    agent
        .put(&url)
        .send_json(serde_json::json!({ "windowShown": shown }))
        .is_ok()
}

fn post_press(api: u16, body: serde_json::Value) {
    let agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(2000)))
            .timeout_per_read(Some(Duration::from_millis(2000)))
            .timeout_per_write(Some(Duration::from_millis(2000)))
            .build(),
    );
    let url = format!("http://127.0.0.1:{api}/api/v1/buttons/press");
    match agent.post(&url).send_json(body) {
        Ok(_) => {}
        Err(e) => log(&format!("press POST failed: {e}")),
    }
}

/// Canonical `POST /api/v1/encoders/press` body (mirror of the HW
/// driver's `postEncoderTrigger`: pageId+encoderIndex resolution, signed
/// ticks, pressed, strip position/from/to, own source + deviceId).
#[allow(clippy::too_many_arguments)]
pub fn build_encoder_body(
    page_id: &str,
    profile_id: Option<&str>,
    encoder_index: u32,
    trigger: &str,
    ticks: i32,
    pressed: bool,
    press_type: Option<PressType>,
    position: Option<(f32, f32)>,
    from: Option<(f32, f32)>,
    to: Option<(f32, f32)>,
    device_id: &str,
) -> serde_json::Value {
    let mut context = serde_json::json!({
        "encoderIndex": encoder_index,
        "pageId": page_id,
        "ticks": ticks,
        "pressed": pressed,
        "trigger": trigger,
        "source": PRESS_SOURCE,
        "deviceId": device_id,
    });
    if let Some(p) = profile_id {
        context["profileId"] = serde_json::json!(p);
    }
    if let Some(pt) = press_type {
        context["pressType"] = serde_json::json!(pt.as_str());
    }
    if let Some((x, y)) = position {
        context["position"] = serde_json::json!({ "x": x, "y": y });
    }
    if let Some((x, y)) = from {
        context["from"] = serde_json::json!({ "x": x, "y": y });
    }
    if let Some((x, y)) = to {
        context["to"] = serde_json::json!({ "x": x, "y": y });
    }
    let mut body = serde_json::json!({
        "pageId": page_id,
        "encoderIndex": encoder_index,
        "trigger": trigger,
        "context": context,
    });
    if let Some(pt) = press_type {
        body["pressType"] = serde_json::json!(pt.as_str());
    }
    body
}

fn post_encoder_press(api: u16, body: serde_json::Value) {
    let agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(2000)))
            .timeout_per_read(Some(Duration::from_millis(2000)))
            .timeout_per_write(Some(Duration::from_millis(2000)))
            .build(),
    );
    let url = format!("http://127.0.0.1:{api}/api/v1/encoders/press");
    match agent.post(&url).send_json(body) {
        Ok(_) => {}
        Err(e) => log(&format!("encoder POST failed: {e}")),
    }
}

/// Exponential backoff with jitter (pure): 500 ms × 2^n, capped at 30 s, +jitter.
pub fn backoff_delay_ms(attempt: u32, jitter_ms: u64) -> u64 {
    let shift = attempt.min(10);
    let base = (500u64 << shift).min(30_000);
    base + (jitter_ms % 250)
}

fn jitter_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| (d.subsec_nanos() as u64) ^ (d.as_secs() << 7))
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Single instance per deviceId: pidfile in the data dir (simple mechanism).
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InstanceDecision {
    Acquire,
    StaleTakeover,
    Running,
}

pub fn decide_instance(existing_pid: Option<u32>, alive: bool, own_pid: u32) -> InstanceDecision {
    match existing_pid {
        None => InstanceDecision::Acquire,
        Some(pid) if pid == own_pid => InstanceDecision::Acquire,
        Some(_) if alive => InstanceDecision::Running,
        Some(_) => InstanceDecision::StaleTakeover,
    }
}

pub struct InstanceGuard {
    path: PathBuf,
}

impl InstanceGuard {
    /// Acquires the pidfile or returns Err(()) if a live instance exists.
    pub fn acquire(dir: &Path) -> Result<Self, ()> {
        let _ = std::fs::create_dir_all(dir);
        let path = dir.join("instance.pid");
        let own = std::process::id();
        for _attempt in 0..2 {
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut f) => {
                    use std::io::Write as _;
                    let _ = writeln!(f, "{own}");
                    return Ok(Self { path });
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let existing = std::fs::read_to_string(&path)
                        .ok()
                        .and_then(|s| s.trim().parse::<u32>().ok());
                    let alive = existing.map(process_alive).unwrap_or(false);
                    match decide_instance(existing, alive, own) {
                        InstanceDecision::Running => return Err(()),
                        _ => {
                            let _ = std::fs::remove_file(&path);
                        }
                    }
                }
                Err(e) => {
                    log(&format!("pidfile: could not create ({e}); continuing without lock"));
                    return Ok(Self { path: dir.join("instance.pid.unlocked") });
                }
            }
        }
        Err(())
    }
}

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

pub fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        use windows::Win32::System::Threading::GetExitCodeProcess;
        const STILL_ACTIVE: u32 = 259;
        unsafe {
            match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                Ok(handle) => {
                    let mut code: u32 = 0;
                    let ok = GetExitCodeProcess(handle, &mut code).is_ok();
                    let _ = windows::Win32::Foundation::CloseHandle(handle);
                    ok && code == STILL_ACTIVE
                }
                Err(_) => false,
            }
        }
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

// ---------------------------------------------------------------------------
// WS thread: reconnect with backoff; forwards messages as JSON to GPUI.
// ---------------------------------------------------------------------------

enum WsEvent {
    Connected,
    Disconnected,
    Message(serde_json::Value),
}

fn ws_thread(tx: Sender<WsEvent>, cfg: LocalConfig) {
    let mut attempt: u32 = 0;
    loop {
        match ws_session(&tx, &cfg) {
            Ok(()) => log("WS session closed by the daemon"),
            Err(e) => log(&format!("WS session failed: {e}")),
        }
        let _ = tx.send(WsEvent::Disconnected);
        let delay = backoff_delay_ms(attempt, jitter_ms());
        attempt = attempt.saturating_add(1);
        log(&format!("WS reconnect in {} ms (attempt {attempt})", delay));
        std::thread::sleep(Duration::from_millis(delay));
    }
}

fn ws_session(tx: &Sender<WsEvent>, cfg: &LocalConfig) -> Result<(), String> {
    use tungstenite::Message;
    let port = discover_ws_port();
    let url = format!("ws://127.0.0.1:{port}");
    let (mut socket, _resp) = tungstenite::connect(&url).map_err(|e| format!("connect {url}: {e}"))?;
    let hello = serde_json::json!({
        "type": "hello",
        "payload": build_hello_payload(cfg),
    });
    socket.send(Message::Text(hello.to_string().into())).map_err(|e| format!("hello: {e}"))?;
    let subscribe = serde_json::json!({
        "type": "subscribe",
        "payload": { "topics": ["buttons", "devices", "pages", "profiles"] }
    });
    socket.send(Message::Text(subscribe.to_string().into())).map_err(|e| format!("subscribe: {e}"))?;
    let _ = tx.send(WsEvent::Connected);
    loop {
        let msg = socket.read().map_err(|e| format!("read: {e}"))?;
        match msg {
            Message::Text(text) => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                    if tx.send(WsEvent::Message(v)).is_err() {
                        return Err("GPUI channel closed".to_string());
                    }
                }
            }
            Message::Ping(data) => {
                socket.write(Message::Pong(data)).map_err(|e| format!("pong: {e}"))?;
            }
            Message::Close(_) => return Err("daemon close".to_string()),
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Windows click-through escape hatch (full item-238 spike pattern):
// WS_EX_TRANSPARENT|WS_EX_LAYERED at rest + 40 ms cursor poll.
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod win_clickthrough {
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, GetWindowLongPtrW, GetWindowRect, SetLayeredWindowAttributes, SetWindowLongPtrW,
        SetWindowPos, GWL_EXSTYLE, LWA_ALPHA, SWP_FRAMECHANGED, SWP_NOMOVE, SWP_NOSIZE, SWP_NOACTIVATE,
        SWP_NOZORDER, SWP_SHOWWINDOW, WINDOW_EX_STYLE, WS_EX_LAYERED, WS_EX_TRANSPARENT,
    };

    pub fn hwnd_from(state: *mut std::ffi::c_void) -> HWND {
        HWND(state)
    }

    pub fn cursor_inside(hwnd: HWND) -> bool {
        let mut p = POINT::default();
        if unsafe { GetCursorPos(&mut p) }.is_err() {
            return false;
        }
        let mut r = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut r) }.is_err() {
            return false;
        }
        p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom
    }

    /// Cursor inside the window rect expanded by `margin` px (the
    /// fast-poll zone of the adaptive escape hatch, item 241).
    pub fn cursor_within_expanded(hwnd: HWND, margin: i32) -> bool {
        let mut p = POINT::default();
        if unsafe { GetCursorPos(&mut p) }.is_err() {
            return false;
        }
        let mut r = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut r) }.is_err() {
            return false;
        }
        crate::point_within_expanded(p.x, p.y, r.left, r.top, r.right, r.bottom, margin)
    }

    fn apply(hwnd: HWND, ex: WINDOW_EX_STYLE) {
        unsafe {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex.0 as isize);
            let _ = SetWindowPos(
                hwnd, None, 0, 0, 0, 0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
            );
        }
    }

    pub fn set_clickthrough(hwnd: HWND, on: bool) {
        let cur = WINDOW_EX_STYLE(unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32);
        let mut ex = cur;
        if on {
            ex |= WS_EX_TRANSPARENT | WS_EX_LAYERED;
            unsafe {
                let _ = SetLayeredWindowAttributes(hwnd, windows::Win32::Foundation::COLORREF(0), 255, LWA_ALPHA);
            }
        } else {
            ex &= !WS_EX_TRANSPARENT;
            ex &= !WS_EX_LAYERED;
        }
        if ex != cur {
            apply(hwnd, ex);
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

// ---------------------------------------------------------------------------
// GPUI entity
// ---------------------------------------------------------------------------

struct KeyState {
    button_id: String,
    image: Option<std::sync::Arc<RenderImage>>,
}

struct VirtualDeck {
    #[allow(dead_code)]
    focus_handle: FocusHandle,
    cfg: LocalConfig,
    cfg_path: PathBuf,
    api: u16,
    started_at: Instant,
    connected: bool,
    profile_id: Option<String>,
    page_id: Option<String>,
    keys: HashMap<u32, KeyState>,
    strip_images: HashMap<u32, std::sync::Arc<RenderImage>>,
    dial_wheels: [WheelTicks; PLUS_NUM_ENCODERS as usize],
    /// Accumulated wheel texture travel per dial (px, item 245):
    /// wheel deltas and continuous drag angle shift the ridge
    /// texture so turning is visible, like the example's
    /// `backgroundPosition` animation (item 247: continuous, not
    /// per-tick jumps).
    dial_turn: [f32; PLUS_NUM_ENCODERS as usize],
    /// Last drag pointer angle (deg) for continuous texture travel.
    dial_drag_last_angle: Option<f64>,
    /// Centre-press candidate (item 248): a press started on the
    /// dial centre arms the push tracker immediately (touch-start /
    /// long press as before), but moving past the grab threshold
    /// converts it into a rotation drag instead of a push — so
    /// grabbing the dial anywhere, centre included, can rotate it.
    dial_grab: Option<DialGrab>,
    /// Cached wheel textures per dial: (quantized offset, w, h, image).
    dial_wheel_tex: [Option<(i32, u32, u32, std::sync::Arc<RenderImage>)>; PLUS_NUM_ENCODERS as usize],
    dial_drag: Option<(u32, DialDragTracker)>,
    dial_center_down: Option<u32>,
    strip_tracker: StripGestureTracker,
    tracker: PressTracker,
    pressed_key: Option<u32>,
    /// Minimized to the small square tile (item 245): process stays
    /// alive and linked; a click on the tile restores the full deck.
    minimized: bool,
    /// Window-local press position while minimized (click vs drag).
    mini_down_pos: Option<(f32, f32)>,
    hovered: bool,
    opacity: f32,
    target_opacity: f32,
    animating: bool,
    last_frame_at: Instant,
    first_render: bool,
    /// Web "Probar" flash (item 241): when set, keys cycle-highlight
    /// for ~2.4 s (render-derived index; expires in the tick).
    test_started_at: Option<Instant>,
    ws_rx: Receiver<WsEvent>,
    last_bounds: Option<Bounds<Pixels>>,
    last_save_at: Instant,
    #[cfg(windows)]
    hwnd: Option<usize>,
    #[cfg(windows)]
    ct_applied: bool,
    #[cfg(target_os = "linux")]
    region_applied: bool,
    _tick: Option<Task<()>>,
    #[cfg(windows)]
    _escape_poll: Option<Task<()>>,
}

impl VirtualDeck {
    fn now_ms(&self) -> u64 {
        self.started_at.elapsed().as_millis() as u64
    }

    fn new(window: &mut Window, cx: &mut Context<Self>, cfg: LocalConfig, cfg_path: PathBuf) -> Self {
        let (tx, rx) = std::sync::mpsc::channel::<WsEvent>();
        let ws_cfg = cfg.clone();
        std::thread::spawn(move || ws_thread(tx, ws_cfg));
        #[cfg(windows)]
        let hwnd = window_hwnd(window);
        let rest_opacity = cfg.rest_opacity();
        let mut this = Self {
            focus_handle: cx.focus_handle(),
            cfg,
            cfg_path,
            api: api_port(),
            started_at: Instant::now(),
            connected: false,
            profile_id: None,
            page_id: None,
            keys: HashMap::new(),
            strip_images: HashMap::new(),
            dial_wheels: std::array::from_fn(|_| WheelTicks::new()),
            dial_turn: [0.0; PLUS_NUM_ENCODERS as usize],
            dial_drag_last_angle: None,
            dial_grab: None,
            dial_wheel_tex: std::array::from_fn(|_| None),
            dial_drag: None,
            dial_center_down: None,
            strip_tracker: StripGestureTracker::new(STRIP_LONG_MS, PLUS_NUM_ENCODERS),
            tracker: PressTracker::new(500, 350),
            pressed_key: None,
            minimized: false,
            mini_down_pos: None,
            hovered: false,
            opacity: rest_opacity,
            target_opacity: rest_opacity,
            animating: false,
            last_frame_at: Instant::now(),
            first_render: true,
            test_started_at: None,
            ws_rx: rx,
            last_bounds: None,
            last_save_at: Instant::now(),
            #[cfg(windows)]
            hwnd,
            #[cfg(windows)]
            ct_applied: false,
            #[cfg(target_os = "linux")]
            region_applied: false,
            _tick: None,
            #[cfg(windows)]
            _escape_poll: None,
        };
        // Periodic tick: drains the WS and expires tracker timers.
        // Adaptive cadence (item 241 idle lever): 50 ms while any
        // timer/gesture/test is in flight, 250 ms at rest. The fade
        // runs on request_animation_frame, not on this tick.
        this._tick = Some(cx.spawn({
            async move |this, cx| {
                let bg = cx.background_executor().clone();
                let mut delay = TICK_ACTIVE_MS;
                loop {
                    bg.timer(Duration::from_millis(delay)).await;
                    match this.update(cx, |this, cx| this.on_tick(cx)) {
                        Ok(next) => delay = next,
                        Err(_) => break,
                    }
                }
            }
        }));
        // Escape hatch (Windows only, default ON via config).
        #[cfg(windows)]
        if this.cfg.clickthrough_escape {
            if let Some(h) = this.hwnd {
                win_clickthrough::set_clickthrough(win_clickthrough::hwnd_from(h as *mut _), true);
                this.ct_applied = true;
                log("click-through escape hatch enabled (rest)");
            }
            this._escape_poll = Some(cx.spawn({
                async move |this, cx| {
                    let bg = cx.background_executor().clone();
                    let mut delay = ESCAPE_POLL_MS;
                    loop {
                        bg.timer(Duration::from_millis(delay)).await;
                        match this.update(cx, |this, cx| this.on_escape_poll_tick(cx)) {
                            Ok(next) => delay = next,
                            Err(_) => break,
                        }
                    }
                }
            }));
        }
        #[cfg(not(windows))]
        if this.cfg.clickthrough_escape {
            log("escape hatch: implemented on Windows only in this phase; on this OS the window captures its whole rectangle");
        }
        this
    }

    /// Adaptive escape poll (item 241): returns the delay until the
    /// next poll — 40 ms while the cursor is inside/near the window
    /// rect, 160 ms far away (entry dead-zone grows by ≤160 ms on a
    /// flick from far away; the fade itself is unchanged).
    #[cfg(windows)]
    fn on_escape_poll_tick(&mut self, cx: &mut Context<Self>) -> u64 {
        let Some(h) = self.hwnd else { return ESCAPE_POLL_FAR_MS };
        let hwnd = win_clickthrough::hwnd_from(h as *mut _);
        let inside = win_clickthrough::cursor_inside(hwnd);
        let near = inside || win_clickthrough::cursor_within_expanded(hwnd, ESCAPE_NEAR_MARGIN_PX);
        if inside && self.ct_applied {
            win_clickthrough::set_clickthrough(hwnd, false);
            self.ct_applied = false;
            self.set_hover(true, cx);
        } else if !inside && !self.ct_applied {
            win_clickthrough::set_clickthrough(hwnd, true);
            self.ct_applied = true;
            self.set_hover(false, cx);
        }
        escape_poll_delay_ms(near)
    }

    fn scale_factor(&self) -> f32 {
        if self.cfg.scale_factor.is_finite() && self.cfg.scale_factor > 0.01 {
            self.cfg.scale_factor
        } else {
            1.0
        }
    }

    /// In-window Close (item 245): report `windowShown=false` first
    /// (supervisor must not respawn this deck), then quit. Shared by
    /// the Close button and Esc. Best-effort daemon write: with no
    /// daemon there is no supervisor to respawn from anyway.
    fn request_close(&mut self, cx: &mut Context<Self>) {
        let api = self.api;
        let id = self.cfg.device_id.clone();
        if !put_window_shown(api, &id, false) {
            log("close: windowShown=false report failed (daemon unreachable)");
        }
        log("close pressed -> quit");
        cx.quit();
    }

    /// Minimize to / restore from the small square tile (item 245).
    /// The process stays alive and linked; only the window size
    /// changes. Restore returns to the exact declared full size
    /// (position is untouched by `resize`, so the previous origin
    /// and the persisted bounds are preserved).
    fn set_minimized(&mut self, window: &mut Window, minimized: bool, cx: &mut Context<Self>) {
        if self.minimized == minimized {
            return;
        }
        self.minimized = minimized;
        self.mini_down_pos = None;
        let s = self.scale_factor();
        let (w, h) = if minimized {
            let m = mini_size_scaled(s);
            (m, m)
        } else {
            window_size_for_scaled(
                self.cfg.model.as_deref(),
                self.cfg.cols.max(1),
                self.cfg.rows.max(1),
                s,
            )
        };
        window.resize(size(px(w), px(h)));
        cx.notify();
    }

    fn set_hover(&mut self, hovered: bool, cx: &mut Context<Self>) {
        if self.hovered != hovered {
            self.hovered = hovered;
            self.target_opacity = if hovered { 1.0 } else { self.cfg.rest_opacity() };
            self.animating = true;
            self.last_frame_at = Instant::now();
            cx.notify();
        }
    }

    /// Next tick delay from live state (adaptive cadence, item 241).
    fn next_tick_delay(&self) -> u64 {
        tick_delay_ms(
            self.tracker.has_pending(),
            self.strip_tracker.is_active() || self.dial_drag.is_some() || self.dial_center_down.is_some(),
            self.test_started_at.is_some(),
        )
    }

    fn on_tick(&mut self, cx: &mut Context<Self>) -> u64 {
        let mut changed = false;
        while let Ok(ev) = self.ws_rx.try_recv() {
            changed = true;
            match ev {
                WsEvent::Connected => {
                    self.connected = true;
                    log("WS connected (awaiting session.state)");
                }
                WsEvent::Disconnected => {
                    if self.connected {
                        log("WS disconnected: window dimmed, clicks discarded");
                    }
                    self.connected = false;
                    self.pressed_key = None;
                    self.dial_center_down = None;
                    self.dial_drag = None;
        self.dial_drag_last_angle = None;
        self.dial_grab = None;
                    self.strip_tracker.cancel();
                }
                WsEvent::Message(v) => self.apply_ws_message(&v),
            }
        }
        let events = self.tracker.poll(self.now_ms());
        if !events.is_empty() {
            self.execute_events(events);
            changed = true;
        }
        let strip_actions = self.strip_tracker.poll(self.now_ms());
        if !strip_actions.is_empty() {
            for a in strip_actions {
                self.execute_strip_action(a);
            }
            changed = true;
        }
        // "Probar" flash expiry (~2.4 s): renders step from the tick
        // while active, so the highlight visibly cycles and then clears.
        if let Some(started) = self.test_started_at {
            if started.elapsed() > Duration::from_millis(2400) {
                self.test_started_at = None;
            }
            changed = true;
        }
        if changed {
            cx.notify();
        }
        self.next_tick_delay()
    }

    fn targeted_for_me(&self, payload: &serde_json::Value) -> bool {
        match payload.get("targetDeviceId").and_then(|v| v.as_str()) {
            None | Some("") => true,
            Some(t) => t == self.cfg.device_id,
        }
    }

    fn apply_ws_message(&mut self, v: &serde_json::Value) {
        let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
        let payload = v.get("payload").unwrap_or(v);
        match ty {
            "session.state" => {
                self.connected = true;
                if let Some(p) = payload.get("profileId").and_then(|x| x.as_str()) {
                    self.profile_id = Some(p.to_string());
                }
                if let Some(p) = payload.get("pageId").and_then(|x| x.as_str()) {
                    if self.page_id.as_deref() != Some(p) {
                        self.clear_page_surface();
                        self.page_id = Some(p.to_string());
                    }
                }
            }
            "page.navigate" => {
                if self.targeted_for_me(payload) {
                    if let Some(p) = payload.get("pageId").and_then(|x| x.as_str()) {
                        if self.page_id.as_deref() != Some(p) {
                            self.clear_page_surface();
                            self.page_id = Some(p.to_string());
                        }
                    }
                    if let Some(p) = payload.get("profileId").and_then(|x| x.as_str()) {
                        self.profile_id = Some(p.to_string());
                    }
                }
            }
            "profile.navigate" => {
                if self.targeted_for_me(payload) {
                    if let Some(p) = payload.get("profileId").and_then(|x| x.as_str()) {
                        self.profile_id = Some(p.to_string());
                    }
                    if let Some(p) = payload.get("pageId").and_then(|x| x.as_str()) {
                        if self.page_id.as_deref() != Some(p) {
                            self.clear_page_surface();
                            self.page_id = Some(p.to_string());
                        }
                    }
                }
            }
            "virtualdeck.keys" => match decode_keys_payload(payload) {
                Ok(update) => self.apply_keys(update),
                Err(e) => log(&format!("virtualdeck.keys ignored: {e}")),
            },
            "virtualdeck.strip" => match decode_strip_payload(payload) {
                Ok(update) => self.apply_strip(update),
                Err(e) => log(&format!("virtualdeck.strip ignored: {e}")),
            },
            // Web "Probar" while online (item 241): cycle-highlight the
            // keys for ~2.4 s so the user sees the window respond.
            "virtualdeck.test" => {
                if self.targeted_for_me(payload) {
                    self.test_started_at = Some(Instant::now());
                    log("virtualdeck.test: flash started");
                }
            }
            "error" => {
                if let Some(m) = payload.get("message").and_then(|x| x.as_str()) {
                    log(&format!("daemon error: {m}"));
                }
            }
            _ => {}
        }
    }

    fn apply_keys(&mut self, update: KeysUpdate) {
        if update.replace_page(self.page_id.as_deref()) {
            self.clear_page_surface();
        }
        if let Some(p) = &update.page_id {
            self.page_id = Some(p.clone());
        }
        if let Some(p) = &update.profile_id {
            self.profile_id = Some(p.clone());
        }
        for k in update.keys {
            if k.width == 0 || k.height == 0 {
                self.keys.remove(&k.position);
                self.tracker.forget(k.position);
                continue;
            }
            let image = rgb_to_rgba(&k.data, k.width, k.height).and_then(|rgba| make_render_image(k.width, k.height, rgba));
            if image.is_none() {
                continue;
            }
            self.tracker.set_triggers(k.position, KeyTriggers::from_list(&k.triggers));
            self.keys.insert(k.position, KeyState { button_id: k.button_id, image });
        }
    }

    /// Page surface reset (navigation / replace-page pushes): keys and
    /// strip images of the old page go away and in-flight Plus gestures
    /// are cancelled, so nothing stale can execute against the new page.
    fn clear_page_surface(&mut self) {
        self.keys.clear();
        self.strip_images.clear();
        self.strip_tracker.cancel();
        self.dial_drag = None;
        self.dial_drag_last_angle = None;
        self.dial_grab = None;
        self.dial_center_down = None;
        for idx in 0..PLUS_NUM_ENCODERS {
            self.tracker.forget(DIAL_TRACKER_BASE + idx);
        }
    }

    fn apply_strip(&mut self, update: StripUpdate) {
        if update.replace_page(self.page_id.as_deref()) {
            self.clear_page_surface();
        }
        if let Some(p) = &update.page_id {
            self.page_id = Some(p.clone());
        }
        if let Some(p) = &update.profile_id {
            self.profile_id = Some(p.clone());
        }
        for seg in update.segments {
            if seg.width == 0 || seg.height == 0 {
                self.strip_images.remove(&seg.index);
                continue;
            }
            let image = rgb_to_rgba(&seg.data, seg.width, seg.height)
                .and_then(|rgba| make_render_image(seg.width, seg.height, rgba));
            let Some(image) = image else { continue };
            if seg.index < PLUS_NUM_ENCODERS {
                self.tracker.set_triggers(DIAL_TRACKER_BASE + seg.index, dial_triggers_from_list(&seg.triggers));
            }
            self.strip_images.insert(seg.index, image);
        }
    }

    fn execute_events(&mut self, events: Vec<(u32, PressType)>) {
        for (pos, press_type) in events {
            // Dial pushes share the key tracker in a disjoint namespace:
            // identical short/long/double semantics, no tracker changes.
            if let Some(idx) = pos.checked_sub(DIAL_TRACKER_BASE) {
                self.execute_dial_push(idx, press_type);
            } else {
                self.execute_press(pos, press_type);
            }
        }
    }

    /// Dial centre push resolved by the shared tracker. `pressed` mirrors
    /// the physical driver: true for a long fired while still held, false
    /// for short/double/triple resolved after release (the caller clears
    /// `dial_center_down` before tracker.up, as the driver does).
    fn execute_dial_push(&mut self, encoder_index: u32, press_type: PressType) {
        let pressed = self.dial_center_down == Some(encoder_index);
        self.execute_encoder(encoder_index, "push", 0, pressed, Some(press_type), None, None, None);
    }

    #[allow(clippy::too_many_arguments)]
    fn execute_encoder(
        &mut self,
        encoder_index: u32,
        trigger: &str,
        ticks: i32,
        pressed: bool,
        press_type: Option<PressType>,
        position: Option<(f32, f32)>,
        from: Option<(f32, f32)>,
        to: Option<(f32, f32)>,
    ) {
        if !self.connected {
            return; // no daemon: discard, never queue stale gestures
        }
        let Some(page_id) = self.page_id.clone() else { return };
        let body = build_encoder_body(
            &page_id,
            self.profile_id.as_deref(),
            encoder_index,
            trigger,
            ticks,
            pressed,
            press_type,
            position,
            from,
            to,
            &self.cfg.device_id,
        );
        let api = self.api;
        std::thread::spawn(move || post_encoder_press(api, body));
    }

    /// One execution per accumulated signed tick batch (wheel event,
    /// drag crossing or step click), trigger by sign like the physical
    /// rotate report.
    fn execute_dial_ticks(&mut self, encoder_index: u32, ticks: i32) {
        if ticks == 0 {
            return;
        }
        // Texture travel is continuous (raw wheel delta / drag
        // angle, item 247) and deliberately not driven from here:
        // per-tick jumps of a whole period fraction read as "barely
        // moves" (6px on a 9px period, invisible at 3 ticks).
        let trigger = if ticks > 0 { "cw" } else { "ccw" };
        let pressed = self.dial_center_down == Some(encoder_index);
        self.execute_encoder(encoder_index, trigger, ticks, pressed, None, None, None, None);
    }

    fn execute_strip_action(&mut self, action: StripAction) {
        match action {
            StripAction::Touch { encoder, position } => {
                self.execute_encoder(encoder, "touch", 0, false, None, Some(position), None, None)
            }
            StripAction::LongTouch { encoder, position } => {
                self.execute_encoder(encoder, "longTouch", 0, false, None, Some(position), None, None)
            }
            StripAction::Swipe { encoder, from, to } => {
                self.execute_encoder(encoder, "swipe", 0, false, None, Some(from), Some(from), Some(to))
            }
        }
    }

    fn on_dial_wheel(&mut self, encoder_index: u32, ev: &ScrollEvent) {
        // Texture follows the raw delta continuously (smooth
        // trackpads move it sub-tick); executions go through the
        // shared 100-units-per-tick accumulator (offline the ticks
        // are discarded by `execute_encoder`, as before).
        let turn_delta = match ev.delta {
            ScrollDelta::Lines(p) => p.y * TURN_PER_LINE_PX,
            ScrollDelta::Pixels(p) => p.y.as_f32() * TURN_PER_PIXEL_PX,
        };
        if let Some(turn) = self.dial_turn.get_mut(encoder_index as usize) {
            *turn += turn_delta;
        }
        let ticks = match ev.delta {
            ScrollDelta::Lines(p) => self.dial_wheels[encoder_index as usize].add_lines(p.y),
            ScrollDelta::Pixels(p) => self.dial_wheels[encoder_index as usize].add_pixels(p.y.as_f32()),
        };
        if self.connected {
            self.execute_dial_ticks(encoder_index, ticks);
        }
    }

    fn on_dial_mouse_down(&mut self, x: f32, y: f32) {
        if !self.connected {
            return; // offline: gestures discarded like key presses
        }
        let (x, y) = self.cfg.unscale(x, y);
        match dial_zone_at(x, y) {
            Some(DialZone::Center(idx)) => {
                self.dial_center_down = Some(idx);
                let events = self.tracker.down(DIAL_TRACKER_BASE + idx, self.now_ms());
                self.execute_events(events);
                // Item 248: the press stays a push candidate, but
                // dragging from here converts to rotation (below)
                // instead of never rotating from the centre.
                let center = plus_dial_center(idx);
                self.dial_grab = Some(DialGrab {
                    idx,
                    down_pos: (x, y),
                    down_angle: dial_angle_deg(center, (x, y)),
                    rotating: false,
                });
            }
            Some(DialZone::Ring(idx)) => {
                let center = plus_dial_center(idx);
                let angle = dial_angle_deg(center, (x, y));
                let mut t = DialDragTracker::new();
                t.begin(angle);
                self.dial_drag_last_angle = Some(angle);
                self.dial_drag = Some((idx, t));
            }
            None => {}
        }
    }

    fn on_strip_mouse_down(&mut self, x: f32, y: f32) {
        if !self.connected {
            return;
        }
        let (x, y) = self.cfg.unscale(x, y);
        if let Some((_, pos)) = strip_segment_at_display(x, y) {
            self.strip_tracker.down(pos, self.now_ms());
        }
    }

    /// Pointer motion (root + strip/dial containers; container events
    /// bubble to the root, so this may run twice per event — drag deltas
    /// and positions are idempotent under duplicate delivery).
    fn on_pointer_move(&mut self, x: f32, y: f32) {
        let (x, y) = self.cfg.unscale(x, y);
        // Item 248: a centre press dragged past the grab threshold
        // converts into a rotation drag (discarding the push
        // resolution; a deferred short is cancelled by forget).
        if self.dial_drag.is_none() {
            if let Some(grab) = self.dial_grab.as_ref() {
                if !grab.rotating && grab_should_rotate(grab.down_pos, (x, y)) {
                    let idx = grab.idx;
                    let center = plus_dial_center(idx);
                    let angle = dial_angle_deg(center, (x, y));
                    // Travel includes the swing from the press point
                    // to here (the texture follows the pointer from
                    // the grab, not from the conversion instant).
                    let press_delta = turn_delta_for_angle(angle_delta_deg(grab.down_angle, angle));
                    if let Some(turn) = self.dial_turn.get_mut(idx as usize) {
                        *turn += press_delta;
                    }
                    let _discarded = self.tracker.up(DIAL_TRACKER_BASE + idx, self.now_ms());
                    self.tracker.forget(DIAL_TRACKER_BASE + idx);
                    if self.dial_center_down == Some(idx) {
                        self.dial_center_down = None;
                    }
                    let mut t = DialDragTracker::new();
                    t.begin(angle);
                    self.dial_drag_last_angle = Some(angle);
                    self.dial_drag = Some((idx, t));
                    if let Some(g) = self.dial_grab.as_mut() {
                        g.rotating = true;
                    }
                }
            }
        }
        let mut pending: Option<(u32, i32)> = None;
        if let Some((idx, tracker)) = self.dial_drag.as_mut() {
            let center = plus_dial_center(*idx);
            let angle = dial_angle_deg(center, (x, y));
            // Texture follows the angle continuously (item 247);
            // duplicate delivery of the same move yields delta 0.
            if let Some(prev) = self.dial_drag_last_angle {
                let delta = turn_delta_for_angle(angle_delta_deg(prev, angle));
                if let Some(turn) = self.dial_turn.get_mut(*idx as usize) {
                    *turn += delta;
                }
            }
            self.dial_drag_last_angle = Some(angle);
            let ticks = tracker.move_to(angle);
            if ticks != 0 {
                pending = Some((*idx, ticks));
            }
        }
        if let Some((idx, ticks)) = pending {
            self.execute_dial_ticks(idx, ticks);
        }
        if self.strip_tracker.is_active() {
            let pos = strip_model_pos_clamped(x, y);
            self.strip_tracker.move_to(pos);
        }
    }

    fn on_pointer_up(&mut self, x: f32, y: f32) {
        let (x, y) = self.cfg.unscale(x, y);
        if let Some(idx) = self.dial_center_down.take() {
            let events = self.tracker.up(DIAL_TRACKER_BASE + idx, self.now_ms());
            self.execute_events(events);
            if self.dial_grab.as_ref().map(|g| g.idx) == Some(idx) {
                self.dial_grab = None;
            }
        }
        if let Some((_, mut tracker)) = self.dial_drag.take() {
            tracker.end();
            self.dial_drag_last_angle = None;
            self.dial_grab = None;
        }
        if self.strip_tracker.is_active() {
            let pos = strip_model_pos_clamped(x, y);
            let actions = self.strip_tracker.up(pos, self.now_ms());
            for a in actions {
                self.execute_strip_action(a);
            }
        }
    }

    fn execute_press(&mut self, position: u32, press_type: PressType) {
        if !self.connected {
            return; // no daemon: discard, never queue stale presses
        }
        let Some(state) = self.keys.get(&position) else { return };
        if state.button_id.is_empty() {
            return;
        }
        let (Some(page_id), Some(profile_id)) = (self.page_id.clone(), self.profile_id.clone()) else {
            return;
        };
        let body = build_press_body(
            &state.button_id,
            press_type,
            Some(&page_id),
            Some(&profile_id),
            position,
            &self.cfg.device_id,
        );
        let api = self.api;
        std::thread::spawn(move || post_press(api, body));
    }

    fn press_down(&mut self, position: u32) {
        if !self.connected {
            return;
        }
        self.pressed_key = Some(position);
        let events = self.tracker.down(position, self.now_ms());
        self.execute_events(events);
    }

    fn press_up(&mut self, position: u32) {
        if self.pressed_key != Some(position) {
            return;
        }
        self.pressed_key = None;
        if !self.connected {
            return;
        }
        let events = self.tracker.up(position, self.now_ms());
        self.execute_events(events);
    }
}

impl Render for VirtualDeck {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.first_render {
            self.first_render = false;
            log(&format!(
                "FIRST RENDER connected={} active={}",
                self.connected,
                window.is_window_active()
            ));
        }
        // Fade with steps proportional to elapsed time (the inactive frame
        // interval is capped by WindowOptions: the spike's fixed step would
        // make the fade crawl at 500 ms/frame).
        if self.animating {
            let now = Instant::now();
            let dt_ms = now.duration_since(self.last_frame_at).as_millis() as f32;
            self.last_frame_at = now;
            let step = (0.07 * (dt_ms / 16.7).max(1.0)).min(0.5);
            if (self.target_opacity - self.opacity).abs() <= step {
                self.opacity = self.target_opacity;
                self.animating = false;
            } else {
                self.opacity += if self.target_opacity > self.opacity { step } else { -step };
                window.request_animation_frame();
            }
        }
        // Position persistence in LOGICAL space (window.bounds()):
        // save on change (throttled) — OS drag emits no app events, but does
        // repaint after moving (item 238 spike).
        let b = window.bounds();
        let moved = self.last_bounds.map(|lb| {
            (lb.origin.x - b.origin.x).abs() > px(0.5)
                || (lb.origin.y - b.origin.y).abs() > px(0.5)
                || (lb.size.width - b.size.width).abs() > px(0.5)
                || (lb.size.height - b.size.height).abs() > px(0.5)
        }) == Some(true);
        // While minimized the saved full-size bounds must survive
        // (item 245): never persist the tile size as the deck bounds.
        if moved && !self.minimized && self.last_save_at.elapsed() > Duration::from_millis(500) {
            self.last_save_at = Instant::now();
            self.cfg.bounds = Some((
                b.origin.x.as_f32(),
                b.origin.y.as_f32(),
                b.size.width.as_f32(),
                b.size.height.as_f32(),
            ));
            // Display containing the origin (for multi-monitor re-clamp).
            for d in cx.displays() {
                let db = d.bounds();
                if b.origin.x >= db.origin.x
                    && b.origin.x < db.origin.x + db.size.width
                    && b.origin.y >= db.origin.y
                    && b.origin.y < db.origin.y + db.size.height
                {
                    self.cfg.display_uuid = d.uuid().ok().map(|u| u.to_string());
                    break;
                }
            }
            save_config(&self.cfg_path, &self.cfg);
        }
        self.last_bounds = Some(b);

        // UI scale (item 241): every rendered size multiplies by the
        // factor; hit-testing unscales back (LocalConfig::unscale).
        let s = if self.cfg.scale_factor.is_finite() && self.cfg.scale_factor > 0.01 {
            self.cfg.scale_factor
        } else {
            1.0
        };
        let gap_px = GAP_PX * s;
        // Perimeter drag edges (3 px, item 244): a thin border on top
        // of the content that starts a window move. Gap dragging is
        // the background layer in the full tree below (item 245).
        let drag_px = DRAG_BORDER_PX * s;
        let drag_edge = |id: &'static str| {
            div()
                .id(id)
                .cursor_grab()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|_this, _ev: &MouseDownEvent, window, cx| {
                        window.start_window_move();
                        cx.notify();
                    }),
                )
        };

        // Linux/X11 (UNVERIFIED without hardware): input region set to the
        // cells when not hovered; full region on entry. Wayland: the API
        // also exists, but it is untouched in this phase (plain toplevel).
        #[cfg(target_os = "linux")]
        {
            let x11 = !is_wayland_display(std::env::var("WAYLAND_DISPLAY").ok().as_deref());
            let want_region = x11 && !self.hovered;
            if want_region != self.region_applied {
                self.region_applied = want_region;
                if want_region {
                    let cells = if self.cfg.is_plus() {
                        linux_input_cells_plus()
                    } else {
                        linux_input_cells(self.cfg.cols, self.cfg.rows)
                    };
                    let region: Vec<Bounds<Pixels>> = cells
                        .iter()
                        .map(|(x, y, w, h)| Bounds {
                            origin: point(px(*x * s), px(*y * s)),
                            size: size(px(*w * s), px(*h * s)),
                        })
                        .collect();
                    window.set_input_region(Some(&region));
                } else {
                    window.set_input_region(None);
                }
            }
        }

        let (cols, rows) = effective_cols_rows(self.cfg.model.as_deref(), self.cfg.cols.max(1), self.cfg.rows.max(1));
        let key_px = (if self.cfg.is_plus() { PLUS_KEY_PX } else { KEY_PX }) * s;

        // Minimized tile (item 245): small always-visible square with
        // a grip of four dots. The process stays alive and linked;
        // a click (not a drag) on the tile restores the full deck.
        if self.minimized {
            let eff_opacity = (self.opacity * if self.connected { 1.0 } else { 0.55 }).clamp(0.0, 1.0);
            let dot = |id: &'static str| {
                div()
                    .id(id)
                    .w(px(8.0 * s))
                    .h(px(8.0 * s))
                    .rounded_full()
                    .bg(rgb(0x8c9096))
                    .flex_none()
            };
            return div()
                .id("root-mini")
                .track_focus(&self.focus_handle)
                .relative()
                .size_full()
                .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _w, cx| {
                    if ev.keystroke.key == "escape" {
                        this.request_close(cx);
                    }
                }))
                .on_hover(cx.listener(|this, hovered: &bool, _w, cx| {
                    this.set_hover(*hovered, cx);
                }))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|this, ev: &MouseDownEvent, _w, _cx| {
                        this.mini_down_pos = Some((ev.position.x.as_f32(), ev.position.y.as_f32()));
                    }),
                )
                .on_mouse_up(
                    MouseButton::Left,
                    cx.listener(|this, ev: &MouseUpEvent, window, cx| {
                        let up = (ev.position.x.as_f32(), ev.position.y.as_f32());
                        let is_click = this
                            .mini_down_pos
                            .map(|down| mini_click_is_restore(down, up, this.scale_factor()))
                            .unwrap_or(false);
                        this.mini_down_pos = None;
                        if is_click {
                            this.set_minimized(window, false, cx);
                        }
                    }),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .size_full()
                        .items_center()
                        .justify_center()
                        .gap(px(4.0 * s))
                        .opacity(eff_opacity)
                        .bg(linear_gradient(
                            180.0,
                            linear_color_stop(rgb(PLATE_TOP), 0.0),
                            linear_color_stop(rgb(PLATE_BOTTOM), 1.0),
                        ))
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .gap(px(4.0 * s))
                                .child(dot("grip-1"))
                                .child(dot("grip-2")),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .gap(px(4.0 * s))
                                .child(dot("grip-3"))
                                .child(dot("grip-4")),
                        )
                        .child(
                            drag_edge("drag-top-mini")
                                .absolute()
                                .top(px(0.0))
                                .left(px(0.0))
                                .right(px(0.0))
                                .h(px(drag_px)),
                        )
                        .child(
                            drag_edge("drag-bottom-mini")
                                .absolute()
                                .bottom(px(0.0))
                                .left(px(0.0))
                                .right(px(0.0))
                                .h(px(drag_px)),
                        )
                        .child(
                            drag_edge("drag-left-mini")
                                .absolute()
                                .left(px(0.0))
                                .top(px(0.0))
                                .bottom(px(0.0))
                                .w(px(drag_px)),
                        )
                        .child(
                            drag_edge("drag-right-mini")
                                .absolute()
                                .right(px(0.0))
                                .top(px(0.0))
                                .bottom(px(0.0))
                                .w(px(drag_px)),
                        ),
                )
                .into_any_element();
        }
        // "Probar" flash index (item 241): cycles every 300 ms.
        let test_idx: Option<u32> = self.test_started_at.map(|started| {
            ((started.elapsed().as_millis() / 300) as u32) % (cols * rows).max(1)
        });
        let mut grid_rows: Vec<gpui::Div> = Vec::new();
        for r in 0..rows {
            let mut row = div().flex().flex_row().gap(px(gap_px));
            for c in 0..cols {
                let idx = r * cols + c;
                let state = self.keys.get(&idx);
                let label: SharedString = format!("key {}", idx + 1).into();
                // Web plate key (`.bd-key`, radius `--bd-rk` = 16 px
                // at any UI scale): the daemon RGB buffer fills the
                // whole cell (clipped to the radius), no letterbox,
                // no card chrome of our own. Pressed mirrors the
                // plate's `:active` translateY(2px).
                let mut cell = with_radius(div(), 16.0 * s)
                    .id(("key", idx))
                    .w(px(key_px))
                    .h(px(key_px))
                    .flex_none()
                    .overflow_hidden()
                    .role(Role::Button)
                    .aria_label(label)
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _ev: &MouseDownEvent, _window, cx| {
                            this.press_down(idx);
                            cx.notify();
                        }),
                    )
                    .on_mouse_up(
                        MouseButton::Left,
                        cx.listener(move |this, _ev: &MouseUpEvent, _window, cx| {
                            this.press_up(idx);
                            cx.notify();
                        }),
                    );
                let flashed = test_idx == Some(idx);
                if self.pressed_key == Some(idx) {
                    cell = cell.relative().top(px(2.0 * s));
                }
                cell = match state.and_then(|st| st.image.clone()) {
                    // Filled key: the plate's `.bd-key` shadow stack
                    // (inset top highlight, inset bottom shade, drop
                    // shadow, 1px ring) around the daemon buffer.
                    Some(image) => cell
                        .shadow(vec![
                            gpui::BoxShadow {
                                color: rgba(0xffffff1a).into(),
                                offset: point(px(0.0), px(1.0 * s)),
                                blur_radius: px(0.0),
                                spread_radius: px(0.0),
                                inset: true,
                            },
                            gpui::BoxShadow {
                                color: rgba(0x00000059).into(),
                                offset: point(px(0.0), px(-2.0 * s)),
                                blur_radius: px(0.0),
                                spread_radius: px(0.0),
                                inset: true,
                            },
                            gpui::BoxShadow {
                                color: rgba(0x00000099).into(),
                                offset: point(px(0.0), px(8.0 * s)),
                                blur_radius: px(8.0 * s),
                                spread_radius: px(-4.0 * s),
                                inset: false,
                            },
                            gpui::BoxShadow {
                                color: rgba(0x00000080).into(),
                                offset: point(px(0.0), px(0.0)),
                                blur_radius: px(0.0),
                                spread_radius: px(1.0 * s),
                                inset: false,
                            },
                        ])
                        .child(
                            // Radius on the image itself (item 247):
                            // GPUI overflow masks are rectangular, so
                            // the container radius alone left the
                            // buffer's square corners visible.
                            with_radius(
                                img(ImageSource::Render(image))
                                    .w(px(key_px))
                                    .h(px(key_px))
                                    .flex_none(),
                                16.0 * s,
                            )
                            .opacity(if flashed { 0.55 } else { 1.0 }),
                        ),
                    // No assigned key: the plate's `.bd-empty` (transparent
                    // face, dashed 14%-white border at 1.5 px), not an
                    // invented card.
                    None => {
                        let mut empty = cell.border_1().border_dashed().border_color(rgba(EMPTY_BORDER));
                        let bw: gpui::AbsoluteLength = px(1.5 * s).into();
                        let widths = &mut empty.style().border_widths;
                        widths.top = Some(bw);
                        widths.right = Some(bw);
                        widths.bottom = Some(bw);
                        widths.left = Some(bw);
                        if flashed { empty.bg(rgb(0xb58900)) } else { empty }
                    }
                };
                row = row.child(cell);
            }
            grid_rows.push(row);
        }

        // Sections in web plate order (item 246): the key grid first,
        // then (Plus only) the strip row, then the dial row — the
        // `StageBoard` order (`.bd-plate`, then `.bd-dials` holding
        // strip over dials). Hit-testing follows the same origins
        // (`plus_strip_origin` sits under the grid).
        let mut sections: Vec<gpui::AnyElement> = Vec::new();
        sections.push(div().flex().flex_col().gap(px(gap_px)).children(grid_rows).into_any_element());
        if self.cfg.is_plus() {
            let mut strip_row = div()
                .id("strip")
                .flex()
                .flex_row()
                .gap(px(gap_px))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|this, ev: &MouseDownEvent, _w, _cx| {
                        this.on_strip_mouse_down(ev.position.x.as_f32(), ev.position.y.as_f32());
                    }),
                )
                .on_mouse_move(cx.listener(|this, ev: &MouseMoveEvent, _w, _cx| {
                    this.on_pointer_move(ev.position.x.as_f32(), ev.position.y.as_f32());
                }))
                .on_mouse_up(
                    MouseButton::Left,
                    cx.listener(|this, ev: &MouseUpEvent, _w, cx| {
                        this.on_pointer_up(ev.position.x.as_f32(), ev.position.y.as_f32());
                        cx.notify();
                    }),
                );
            for i in 0..PLUS_NUM_ENCODERS {
                // Segment radius: web `.bd-strip-seg` token (6 px).
                let mut seg = with_radius(div(), 6.0 * s)
                    .w(px(PLUS_SEG_W_PX * s))
                    .h(px(PLUS_SEG_H_PX * s))
                    .flex_none()
                    .overflow_hidden();
                seg = match self.strip_images.get(&i) {
                    // Radius on the image itself (item 247, same
                    // rectangular-mask reason as the keys).
                    Some(image) => seg.child(
                        with_radius(
                            img(ImageSource::Render(image.clone()))
                                .w(px(PLUS_SEG_W_PX * s))
                                .h(px(PLUS_SEG_H_PX * s))
                                .flex_none(),
                            6.0 * s,
                        ),
                    ),
                    // Standby segment: the strip composition's own
                    // background (`#10131a`, `strip-image.ts`).
                    None => seg.bg(rgb(STRIP_EMPTY_BG)),
                };
                strip_row = strip_row.child(seg);
            }
            sections.push(strip_row.into_any_element());

            let mut dial_row = div()
                .id("dials")
                .flex()
                .flex_row()
                .gap(px(gap_px))
                .h(px(DIAL_CARD_H_PX * s))
                .cursor_ew_resize()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|this, ev: &MouseDownEvent, _w, cx| {
                        this.on_dial_mouse_down(ev.position.x.as_f32(), ev.position.y.as_f32());
                        cx.notify();
                    }),
                )
                .on_mouse_move(cx.listener(|this, ev: &MouseMoveEvent, _w, _cx| {
                    this.on_pointer_move(ev.position.x.as_f32(), ev.position.y.as_f32());
                }))
                .on_mouse_up(
                    MouseButton::Left,
                    cx.listener(|this, ev: &MouseUpEvent, _w, cx| {
                        this.on_pointer_up(ev.position.x.as_f32(), ev.position.y.as_f32());
                        cx.notify();
                    }),
                )
                .on_scroll(cx.listener(|this, ev: &ScrollEvent, _w, cx| {
                    let (ux, uy) = this.cfg.unscale(ev.position.x.as_f32(), ev.position.y.as_f32());
                    if let Some(idx) = dial_index_at(ux, uy) {
                        this.on_dial_wheel(idx, ev);
                    }
                    cx.notify();
                }));
            for idx in 0..PLUS_NUM_ENCODERS {
                // Dial per the owner's example (`deck-con-dials.html`):
                // a dark well card (`#08080b`, 10 px radius, 42 px tall,
                // 5 px padding) holding a knurled wheel — repeating
                // ridges shaded dark at both edges like the example's
                // horizontal gradient. Every tick shifts the ridge
                // texture (`dial_turn`), so rotation is visible. A
                // centre press dims the wheel (the example's pressed
                // brightness). No label on the wheel: names/values
                // live on the strip segments above (daemon buffers).
                let pressed = self.dial_center_down == Some(idx);
                let wheel_w = key_px - 10.0 * s;
                let wheel_h = (DIAL_CARD_H_PX - 10.0) * s;
                let turn = self.dial_turn.get(idx as usize).copied().unwrap_or(0.0);
                // Ridge texture as a single image (item 247): bars
                // as child divs escaped the wheel radius (rectangular
                // overflow masks); an img carries its own corner
                // radius. Cached per quantized offset/size.
                let tex_w = (wheel_w.round() as u32).max(1);
                let tex_h = (wheel_h.round() as u32).max(1);
                let tex_off = (ridge_offset_px(turn).round() as i32).rem_euclid(9);
                let slot = &mut self.dial_wheel_tex[idx as usize];
                let fresh = slot
                    .as_ref()
                    .map(|(o, w, h, _)| *o == tex_off && *w == tex_w && *h == tex_h)
                    .unwrap_or(false);
                if !fresh {
                    *slot = build_wheel_texture(tex_w, tex_h, tex_off).map(|img| (tex_off, tex_w, tex_h, img));
                }
                let wheel = match slot.as_ref() {
                    // Wheel radius: example `5px/50%` (elliptical
                    // ends; GPUI corners are circular — 5px uniform
                    // on the image itself, item 247).
                    Some((_, _, _, image)) => with_radius(
                        img(ImageSource::Render(image.clone()))
                            .w(px(wheel_w))
                            .h(px(wheel_h))
                            .flex_none(),
                        5.0 * s,
                    )
                    .opacity(if pressed { 0.55 } else { 1.0 })
                    .into_any_element(),
                    None => div()
                        .w(px(wheel_w))
                        .h(px(wheel_h))
                        .flex_none()
                        .bg(rgb(DIAL_CARD_BG))
                        .into_any_element(),
                };
                // Dial card radius: example token 10 px (exact via
                // `with_radius`; GPUI named steps only offer 8/12).
                let cell = with_radius(div(), 10.0 * s)
                    .id(("dial", idx))
                    .w(px(key_px))
                    .h(px(DIAL_CARD_H_PX * s))
                    .flex_none()
                    .bg(rgb(DIAL_CARD_BG))
                    .p(px(5.0 * s))
                    .child(wheel);
                dial_row = dial_row.child(cell);
            }
            sections.push(dial_row.into_any_element());
        }

        // Without a daemon: last images dimmed (and clicks discarded).
        let eff_opacity = (self.opacity * if self.connected { 1.0 } else { 0.55 }).clamp(0.0, 1.0);
        // Drag layers (items 244/245): `drag_edge_at` is the pure
        // hit-test twin of the perimeter edges defined above. The
        // background drag layer and the chrome buttons join the full
        // tree below.

        div()
            .id("root")
            .track_focus(&self.focus_handle)
            .relative()
            .size_full()
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _w, cx| {
                if ev.keystroke.key == "escape" {
                    // Esc closes like the Close button (item 245):
                    // report windowShown=false so no respawn follows.
                    this.request_close(cx);
                }
            }))
            .on_hover(cx.listener(|this, hovered: &bool, _w, cx| {
                this.set_hover(*hovered, cx);
            }))
            .on_mouse_move(cx.listener(|this, ev: &MouseMoveEvent, _w, _cx| {
                this.on_pointer_move(ev.position.x.as_f32(), ev.position.y.as_f32());
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, ev: &MouseUpEvent, _w, cx| {
                    // Release outside the key: resolve the press in flight.
                    if let Some(pos) = this.pressed_key {
                        this.press_up(pos);
                        cx.notify();
                    }
                    this.on_pointer_up(ev.position.x.as_f32(), ev.position.y.as_f32());
                }),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .size_full()
                    .opacity(eff_opacity)
                    // The plate itself: same gradient as `.bd-plate`
                    // (`--bd-p1 -> --bd-p2`), filling the exact window
                    // (the gaps between cells show it). No grab band,
                    // no outer padding, no status text.
                    .bg(linear_gradient(
                        180.0,
                        linear_color_stop(rgb(PLATE_TOP), 0.0),
                        linear_color_stop(rgb(PLATE_BOTTOM), 1.0),
                    ))
                    // Background drag layer (item 245): below the
                    // sections, so key/dial/strip handlers win on
                    // their rects and only gaps start a window move.
                    // A plain click in a gap is a no-op (move session
                    // ends undelplaced); interactive-rect exclusion
                    // is the pure twin `is_drag_point`.
                    .child(
                        div()
                            .id("drag-bg")
                            .absolute()
                            .top(px(0.0))
                            .left(px(0.0))
                            .right(px(0.0))
                            .bottom(px(0.0))
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(|_this, _ev: &MouseDownEvent, window, cx| {
                                    window.start_window_move();
                                    cx.notify();
                                }),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(gap_px))
                            .children(sections),
                    )
                    // Drag edges over the perimeter (see `drag_px`).
                    .child(
                        drag_edge("drag-top")
                            .absolute()
                            .top(px(0.0))
                            .left(px(0.0))
                            .right(px(0.0))
                            .h(px(drag_px)),
                    )
                    .child(
                        drag_edge("drag-bottom")
                            .absolute()
                            .bottom(px(0.0))
                            .left(px(0.0))
                            .right(px(0.0))
                            .h(px(drag_px)),
                    )
                    .child(
                        drag_edge("drag-left")
                            .absolute()
                            .left(px(0.0))
                            .top(px(0.0))
                            .bottom(px(0.0))
                            .w(px(drag_px)),
                    )
                    .child(
                        drag_edge("drag-right")
                            .absolute()
                            .right(px(0.0))
                            .top(px(0.0))
                            .bottom(px(0.0))
                            .w(px(drag_px)),
                    )
                    // In-window chrome (item 245): minimize + close
                    // targets in the top-right corner, inside the
                    // deck area (no title band). Rendered last (on
                    // top), so neither drag layer can steal their
                    // clicks; root hover keeps the window opaque
                    // and capturing while the cursor is over them.
                    .child(
                        div()
                            .absolute()
                            .top(px(CHROME_BTN_INSET_PX * s))
                            .right(px(CHROME_BTN_INSET_PX * s))
                            .flex()
                            .flex_row()
                            .gap(px(CHROME_BTN_GAP_PX * s))
                            .child(
                                div()
                                    .id("chrome-minimize")
                                    .w(px(CHROME_BTN_PX * s))
                                    .h(px(CHROME_BTN_PX * s))
                                    .rounded_lg()
                                    .bg(rgba(0x17181bcc))
                                    .text_color(rgb(0xe8e9eb))
                                    .text_sm()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .cursor_pointer()
                                    .on_mouse_down(
                                        MouseButton::Left,
                                        cx.listener(|this, _ev: &MouseDownEvent, window, cx| {
                                            this.set_minimized(window, true, cx);
                                        }),
                                    )
                                    .child(SharedString::from("–")),
                            )
                            .child(
                                div()
                                    .id("chrome-close")
                                    .w(px(CHROME_BTN_PX * s))
                                    .h(px(CHROME_BTN_PX * s))
                                    .rounded_lg()
                                    .bg(rgba(0x17181bcc))
                                    .text_color(rgb(0xe8e9eb))
                                    .text_sm()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .cursor_pointer()
                                    .on_mouse_down(
                                        MouseButton::Left,
                                        cx.listener(|this, _ev: &MouseDownEvent, _window, cx| {
                                            this.request_close(cx);
                                        }),
                                    )
                                    .child(SharedString::from("×")),
                            ),
                    ),
            )
            .into_any_element()
    }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

/// Parsed CLI (pure over an args slice; item 241 adds `--device-id`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CliArgs {
    pub want_version: bool,
    pub data_dir: Option<String>,
    pub device_id: Option<String>,
}

pub fn parse_args(args: &[String]) -> CliArgs {
    let mut out = CliArgs::default();
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--version" | "-V" => out.want_version = true,
            "--data-dir" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    out.data_dir = Some(v.clone());
                }
            }
            "--device-id" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    out.device_id = Some(v.clone());
                }
            }
            other => {
                if let Some(v) = other.strip_prefix("--device-id=") {
                    out.device_id = Some(v.to_string());
                } else if let Some(v) = other.strip_prefix("--data-dir=") {
                    out.data_dir = Some(v.to_string());
                } else {
                    log(&format!("WARN unknown argument {other}"));
                }
            }
        }
        i += 1;
    }
    out
}

/// Config/pidfile directory: legacy single deck vs per-device
/// (item 241 supervisor spawns with `--device-id`). Pure.
pub fn config_dir_for(data_dir: &Path, device_id: Option<&str>) -> PathBuf {
    match device_id {
        Some(id) if valid_device_id(id) => data_dir.join("virtual-deck").join(id),
        _ => data_dir.join("virtual-deck"),
    }
}

fn parse_cli() -> CliArgs {
    parse_args(&std::env::args().collect::<Vec<String>>())
}

fn main() {
    let _ = T0.set(Instant::now());
    let cli = parse_cli();
    if cli.want_version {
        println!("bundeck-virtual-deck {VERSION}");
        return;
    }
    if let Some(id) = cli.device_id.as_deref() {
        if !valid_device_id(id) {
            eprintln!("bundeck-virtual-deck: invalid --device-id {id:?} (expected virtual-deck-<id>); exiting");
            std::process::exit(2);
        }
    }
    let data_dir = resolve_data_dir(cli.data_dir.as_deref());
    let cfg_dir = config_dir_for(&data_dir, cli.device_id.as_deref());
    // Single instance per deviceId (pidfile): a second start warns and exits.
    let _guard = match InstanceGuard::acquire(&cfg_dir) {
        Ok(g) => g,
        Err(()) => {
            eprintln!("bundeck-virtual-deck is already running (pidfile in {}); exiting", cfg_dir.display());
            std::process::exit(2);
        }
    };
    let cfg_path = cfg_dir.join("config.json");
    let mut cfg = load_config(&cfg_path);
    // The supervisor's --device-id wins over the file identity (a fresh
    // per-device dir starts from generated defaults, then this pins it).
    if let Some(id) = cli.device_id.as_deref() {
        cfg.device_id = id.to_string();
    }
    // Persist the generated deviceId right away (stable across restarts).
    save_config(&cfg_path, &cfg);
    if !cfg.enabled {
        eprintln!(
            "bundeck-virtual-deck {} is disabled in its definition (enabled=false); exiting",
            cfg.device_id
        );
        std::process::exit(3);
    }
    let (win_w, win_h) = window_size_for_scaled(cfg.model.as_deref(), cfg.cols, cfg.rows, cfg.scale_factor);
    log(&format!(
        "startup deviceId={} model={} cols={} rows={} kind={:?} escape_windows={} opacity_rest={} scale={} top={} data_dir={}",
        cfg.device_id,
        cfg.model.as_deref().unwrap_or("keys-only"),
        cfg.cols,
        cfg.rows,
        window_kind_for(cfg.always_on_top),
        cfg.clickthrough_escape,
        cfg.opacity_rest,
        cfg.scale,
        cfg.always_on_top,
        data_dir.display()
    ));

    let cfg_app = cfg.clone();
    let cfg_path_app = cfg_path.clone();
    application().run(move |cx: &mut App| {
        // Present displays (for clamp + displayId). GPUI's `displays()`
        // order is enumeration order (secondary monitors can come
        // first), while `clamp_origin` treats entry 0 as the primary
        // fallback and the platform validates the requested bounds
        // against the PRIMARY display when no display_id is given.
        // Ordering primary-first (and passing its id below) keeps the
        // two in agreement on multi-monitor setups; otherwise GPUI
        // rejects the bounds and falls back to its 1536x1095 default
        // window (measured on a 2x2560x1440 desktop, item 245).
        let displays = cx.displays();
        let to_rect = |d: &dyn gpui::PlatformDisplay| -> Rect {
            let b = d.bounds();
            Rect { x: b.origin.x.as_f32(), y: b.origin.y.as_f32(), w: b.size.width.as_f32(), h: b.size.height.as_f32() }
        };
        let mut rects: Vec<Rect> = Vec::new();
        if let Some(primary) = cx.primary_display() {
            rects.push(to_rect(primary.as_ref()));
        }
        for d in &displays {
            let r = to_rect(d.as_ref());
            if !rects.contains(&r) {
                rects.push(r);
            }
        }
        let saved_origin = cfg_app.bounds.map(|(x, y, _, _)| (x, y));
        let (ox, oy) = clamp_origin(saved_origin, win_w, win_h, &rects);
        // If saved bounds carry a size, keep that logical size only when it
        // matches the configured geometry (avoids drift).
        let (init_w, init_h) = match cfg_app.bounds {
            Some((_, _, w, h)) if (w - win_w).abs() < 1.0 && (h - win_h).abs() < 1.0 => (w, h),
            _ => (win_w, win_h),
        };
        let bounds = Bounds {
            origin: point(px(ox), px(oy)),
            size: size(px(init_w), px(init_h)),
        };
        let display_id = cfg_app
            .display_uuid
            .as_ref()
            .and_then(|want| {
                displays.iter().find(|d| d.uuid().ok().map(|u| u.to_string()) == Some(want.clone())).map(|d| d.id())
            })
            // No saved display (or it vanished): pin the platform to
            // the primary display our clamped origin was computed
            // against, so its bounds check cannot reject our size.
            .or_else(|| cx.primary_display().map(|d| d.id()));
        let kind = window_kind_for(cfg_app.always_on_top);
        let cfg_move = cfg_app.clone();
        let path_move = cfg_path_app.clone();
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_background: WindowBackgroundAppearance::Transparent,
                // Borderless on every OS: no title bar, no close/
                // minimize buttons from the operating system. Hiding
                // closes the window via the tray/supervisor (or Esc);
                // the `kind` still drives always-on-top/taskbar
                // presence (PopUp/toolwindow on Windows). GPUI treats
                // `window_bounds` as CLIENT-rect bounds (its border
                // offset compensation makes the client area exactly
                // the requested size; zero offset for PopUp), so the
                // visible deck is exactly `window_size_for_scaled`.
                titlebar: None,
                window_decorations: Some(WindowDecorations::Client),
                kind,
                display_id,
                focus: false,
                show: true,
                is_movable: true,
                is_resizable: false,
                is_minimizable: false,
                // Chase the spike's measured idle CPU (~1.9% of a core):
                // with no frames requested, the inactive cap cuts presentations.
                inactive_frame_interval: Some(Duration::from_millis(INACTIVE_FRAME_INTERVAL_MS)),
                low_power_frame_interval: Some(Duration::from_millis(INACTIVE_FRAME_INTERVAL_MS)),
                ..Default::default()
            },
            move |window, cx| cx.new(|cx| VirtualDeck::new(window, cx, cfg_move, path_move)),
        )
        .detach_and_log_err(cx);
        log("window queued (open_window)");
    });
    log("gpui run returned (app exited)");
}

// ---------------------------------------------------------------------------
// Tests (pure: tracker, decoding, clamp, identity, instance).
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn trigs(list: &[&str]) -> KeyTriggers {
        KeyTriggers::from_list(&list.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn tracker_short_immediate_without_double() {
        let mut t = PressTracker::new(500, 350);
        t.set_triggers(0, trigs(&["short"]));
        assert!(t.down(0, 100).is_empty());
        assert_eq!(t.up(0, 200), vec![(0, PressType::Short)]);
    }

    #[test]
    fn tracker_short_delayed_when_double_capable() {
        let mut t = PressTracker::new(500, 350);
        t.set_triggers(0, trigs(&["short", "double"]));
        t.down(0, 0);
        assert!(t.up(0, 100).is_empty(), "short deferred awaiting a possible double");
        assert!(t.poll(200).is_empty());
        assert_eq!(t.poll(450), vec![(0, PressType::Short)]); // 100+350
    }

    #[test]
    fn tracker_long_fires_at_threshold_and_up_is_silent() {
        let mut t = PressTracker::new(500, 350);
        t.set_triggers(0, trigs(&["short", "long"]));
        t.down(0, 1000);
        assert!(t.poll(1499).is_empty());
        assert_eq!(t.poll(1500), vec![(0, PressType::Long)]);
        assert!(t.up(0, 1700).is_empty(), "after a long press, up fires no short");
    }

    #[test]
    fn tracker_double_cancels_pending_short() {
        let mut t = PressTracker::new(500, 350);
        t.set_triggers(0, trigs(&["short", "double"]));
        t.down(0, 0);
        assert!(t.up(0, 100).is_empty());
        t.down(0, 200);
        assert_eq!(t.up(0, 300), vec![(0, PressType::Double)]);
        assert!(t.poll(1000).is_empty(), "no residual short after the double");
    }

    #[test]
    fn tracker_triple_counts_three_taps() {
        let mut t = PressTracker::new(500, 350);
        t.set_triggers(0, trigs(&["short", "double", "triple"]));
        for (d, u) in [(0u64, 80u64), (150, 230), (300, 380)] {
            t.down(0, d);
            let out = t.up(0, u);
            if u < 380 {
                assert!(out.is_empty(), "taps 1-2 defer resolution");
            } else {
                assert_eq!(out, vec![(0, PressType::Triple)]);
            }
        }
        // Two taps and wait → double (not short).
        t.down(0, 1000);
        assert!(t.up(0, 1080).is_empty());
        t.down(0, 1200);
        assert!(t.up(0, 1280).is_empty());
        assert_eq!(t.poll(1630), vec![(0, PressType::Double)]);
    }

    #[test]
    fn tracker_touch_start_end_only_when_configured() {
        let mut t = PressTracker::new(500, 350);
        t.set_triggers(0, trigs(&["short", "touch-start", "touch-end"]));
        t.set_triggers(1, trigs(&["short"]));
        assert_eq!(t.down(0, 0), vec![(0, PressType::TouchStart)]);
        assert!(t.down(1, 0).is_empty());
        assert_eq!(t.up(0, 100), vec![(0, PressType::TouchEnd), (0, PressType::Short)]);
        assert_eq!(t.up(1, 100), vec![(1, PressType::Short)]);
        // touch-end is also emitted after a long press (like the HW driver).
        t.down(0, 1000);
        assert_eq!(t.poll(1500), vec![(0, PressType::Long)]);
        assert_eq!(t.up(0, 1600), vec![(0, PressType::TouchEnd)]);
    }

    #[test]
    fn keys_decode_valid_and_skips_invalid_without_panicking() {
        let good = base64::engine::general_purpose::STANDARD.encode([255u8, 0, 0, 0, 255, 0]); // 2x1 RGB
        let payload = serde_json::json!({
            "deviceId": "virtual-deck-x", "pageId": "p1", "profileId": "pr1",
            "keys": [
                { "position": 0, "width": 2, "height": 1, "format": "rgb", "data": good, "buttonId": "b1", "triggers": ["short", "double"] },
                { "position": 1, "width": 2, "height": 1, "format": "bgr", "data": good },
                { "position": 2, "width": 2, "height": 1, "format": "rgb", "data": "!!!no-base64!!!" },
                { "position": 3, "width": 4, "height": 4, "format": "rgb", "data": good },
                { "position": 4, "width": 0, "height": 0, "format": "rgb", "data": "" },
                { "position": 99999, "width": 1, "height": 1, "format": "rgb", "data": "AAAA" },
                { "missing": "fields" }
            ]
        });
        let update = decode_keys_payload(&payload).expect("decode ok");
        assert_eq!(update.page_id.as_deref(), Some("p1"));
        assert_eq!(update.profile_id.as_deref(), Some("pr1"));
        assert_eq!(update.keys.len(), 2, "only the valid key and the tombstone survive");
        assert_eq!(update.keys[0].button_id, "b1");
        assert_eq!(update.keys[0].triggers, vec!["short".to_string(), "double".to_string()]);
        assert_eq!(update.keys[1].position, 4);
        assert!(update.replace_page(Some("otra")));
        assert!(!update.replace_page(Some("p1")));
    }

    #[test]
    fn keys_decode_rejects_malformed_top_level() {
        assert!(decode_keys_payload(&serde_json::json!({ "pageId": "p" })).is_err());
        assert!(decode_keys_payload(&serde_json::json!({ "keys": 42 })).is_err());
        assert!(decode_keys_payload(&serde_json::json!(null)).is_err());
    }

    #[test]
    fn rgb_to_rgba_orders_pixels_and_alpha() {
        let rgba = rgb_to_rgba(&[255, 0, 0, 0, 255, 0], 2, 1).unwrap();
        assert_eq!(rgba, vec![255, 0, 0, 255, 0, 255, 0, 255]);
        assert!(rgb_to_rgba(&[1, 2, 3], 2, 1).is_none());
    }

    #[test]
    fn clamp_keeps_visible_saved_and_falls_back_bottom_right() {
        let displays = vec![
            Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1080.0 },
            Rect { x: 1920.0, y: 0.0, w: 1280.0, h: 1024.0 },
        ];
        // Saved origin visible on the secondary display: kept.
        assert_eq!(clamp_origin(Some((2000.0, 100.0)), 400.0, 300.0, &displays), (2000.0, 100.0));
        // Saved origin outside every display: primary bottom-right corner.
        assert_eq!(clamp_origin(Some((9000.0, 9000.0)), 400.0, 300.0, &displays), (1504.0, 764.0));
        // No saved origin: primary fallback.
        assert_eq!(clamp_origin(None, 400.0, 300.0, &displays), (1504.0, 764.0));
        // Against the primary's right edge: stays on screen.
        let (x, y) = clamp_origin(Some((1910.0, 10.0)), 400.0, 300.0, &displays);
        assert!(x <= 1920.0 - 40.0 && y >= 0.0);
        // No displays (headless): synthetic 1280×800 primary → its corner.
        assert_eq!(clamp_origin(Some((5.0, 5.0)), 400.0, 300.0, &[]), (864.0, 484.0));
    }

    #[test]
    fn device_id_generation_is_prefixed_and_unique() {
        let a = new_device_id();
        let b = new_device_id();
        assert!(valid_device_id(&a) && valid_device_id(&b));
        assert_ne!(a, b);
        assert!(!valid_device_id("streamdeck-local"));
        assert!(!valid_device_id("virtual-deck-"));
    }

    #[test]
    fn config_roundtrip_preserves_stable_identity() {
        let dir = std::env::temp_dir().join(format!("bundeck-vd-test-{}", std::process::id()));
        let path = dir.join("config.json");
        let _ = std::fs::remove_dir_all(&dir);
        let first = load_config(&path); // absent: generates the defaults
        save_config(&path, &first);
        let second = load_config(&path);
        assert_eq!(first.device_id, second.device_id, "same deviceId after restart");
        let mut edited = second.clone();
        edited.bounds = Some((10.0, 20.0, 408.0, 278.0));
        edited.cols = 4;
        save_config(&path, &edited);
        let third = load_config(&path);
        assert_eq!(third.device_id, first.device_id);
        assert_eq!(third.bounds, Some((10.0, 20.0, 408.0, 278.0)));
        assert_eq!(third.cols, 4);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn instance_decision_logic() {
        assert_eq!(decide_instance(None, false, 10), InstanceDecision::Acquire);
        assert_eq!(decide_instance(Some(10), true, 10), InstanceDecision::Acquire);
        assert_eq!(decide_instance(Some(99), true, 10), InstanceDecision::Running);
        assert_eq!(decide_instance(Some(99), false, 10), InstanceDecision::StaleTakeover);
    }

    #[test]
    fn press_body_replicates_postpress_with_own_source() {
        let body = build_press_body("btn-1", PressType::Double, Some("pg"), Some("pr"), 7, "virtual-deck-x");
        assert_eq!(body["buttonId"], "btn-1");
        assert_eq!(body["pressType"], "double");
        assert_eq!(body["context"]["source"], "bundeck-virtual-deck");
        assert_eq!(body["context"]["deviceId"], "virtual-deck-x");
        assert_eq!(body["context"]["position"], 7);
        assert_eq!(body["context"]["pageId"], "pg");
        assert_eq!(body["context"]["profileId"], "pr");
    }

    #[test]
    fn backoff_grows_caps_and_applies_jitter() {
        assert_eq!(backoff_delay_ms(0, 0), 500);
        assert_eq!(backoff_delay_ms(1, 0), 1000);
        assert_eq!(backoff_delay_ms(20, 0), 30_000);
        let j = backoff_delay_ms(0, 123);
        assert!(j >= 500 && j < 750);
    }

    #[test]
    fn ws_port_parsing_and_wayland_detection() {
        assert_eq!(parse_ws_port(r#"{"wsPort":3003,"apiPort":3001}"#), Some(3003));
        assert_eq!(parse_ws_port(r#"{"wsPort":0}"#), None);
        assert_eq!(parse_ws_port("no-json"), None);
        assert!(is_wayland_display(Some("wayland-1")));
        assert!(!is_wayland_display(Some("")));
        assert!(!is_wayland_display(None));
    }

    #[test]
    fn linux_region_covers_cells_only() {
        let cells = linux_input_cells(5, 3);
        assert_eq!(cells.len(), 15, "keys only: no grab band, no padding");
        assert_eq!(cells[0], (0.0, 0.0, KEY_PX, KEY_PX), "first cell at the window origin");
        assert_eq!(cells[1].0, KEY_PX + GAP_PX);
        // The last cell ends exactly at the window size (exact grid).
        let (w, h) = window_size(5, 3);
        let last = cells[14];
        assert!((last.0 + last.2 - w).abs() < 0.01 && (last.1 + last.3 - h).abs() < 0.01);
    }

    // ---- Item 240: Plus gestures (wheel/drag/step/strip), protocol ----

    #[test]
    fn wheel_lines_mirror_the_web_notch_with_fractional_carry() {
        // Web simulator: 100 deltaY units = 1 tick; a browser notch
        // is ~100 units. GPUI Lines: one Windows notch = 3 lines,
        // so 3 lines must also be exactly 1 tick here (item 247).
        let mut w = WheelTicks::new();
        assert_eq!(w.add_lines(3.0), 1, "one Windows notch (3 lines) = 1 tick, like the web");
        assert_eq!(w.add_lines(1.0), 0);
        assert_eq!(w.add_lines(1.0), 0);
        assert_eq!(w.add_lines(1.0), 1, "three single-line events complete the same tick");
        assert_eq!(w.add_lines(-1.5), 0, "carry 0 - 0.5 ticks does not complete");
        assert_eq!(w.add_lines(-1.5), -1);
        assert_eq!(w.add_lines(f32::NAN), 0);
        // Texture travel mirrors the same deltas continuously.
        assert_eq!(TURN_PER_LINE_PX * 3.0, 6.0, "one notch shifts the texture 6px (example)");
        assert_eq!(TURN_PER_PIXEL_PX * PX_PER_TICK, 6.0, "100 precision px shift the same 6px");
    }

    #[test]
    fn wheel_pixels_accumulate_at_threshold_and_carry() {
        let mut w = WheelTicks::new();
        assert_eq!(w.add_pixels(60.0), 0, "sub-tick pixels never execute");
        assert_eq!(w.add_pixels(60.0), 1, "120 px total completes one tick");
        assert_eq!(w.add_pixels(-250.0), -2, "signed accumulation (0.2 - 2.5)");
        assert_eq!(w.add_pixels(0.0), 0);
        // Lines and pixels share the same carry.
        let mut m = WheelTicks::new();
        assert_eq!(m.add_lines(1.5), 0, "1.5 lines = half a tick");
        assert_eq!(m.add_pixels(50.0), 1, "half tick in lines + 50 px = 1 tick");
    }

    #[test]
    fn circular_drag_one_tick_per_30_degrees_with_carry_and_wrap() {
        let mut d = DialDragTracker::new();
        d.begin(0.0);
        assert_eq!(d.move_to(15.0), 0);
        assert_eq!(d.move_to(30.0), 1, "~30 accumulated degrees = 1 tick cw");
        assert_eq!(d.move_to(75.0), 1, "+45 degrees: 1 tick, 15 carried");
        assert_eq!(d.move_to(60.0), 0, "-15 degrees cancels the carry");
        assert_eq!(d.move_to(20.0), -1, "-40 degrees = 1 tick ccw");
        d.end();
        assert_eq!(d.move_to(29.0), 0, "after end, moves are inert");
        // Wrap-around at +/-180 takes the shortest path.
        let mut w = DialDragTracker::new();
        w.begin(170.0);
        assert_eq!(w.move_to(-170.0), 0, "+20 degrees across the wrap");
        assert_eq!(w.move_to(-140.0), 1, "another +30 = 1 tick");
        // Screen-space angle: clockwise (downward on the right) is positive.
        assert!((dial_angle_deg((100.0, 100.0), (150.0, 100.0))).abs() < 0.01);
        assert!((dial_angle_deg((100.0, 100.0), (100.0, 150.0)) - 90.0).abs() < 0.01);
    }

    #[test]
    fn continuous_drag_angle_and_texture_pixels() {
        // Shortest-path deltas across the seam.
        assert_eq!(angle_delta_deg(170.0, -170.0), 20.0);
        assert_eq!(angle_delta_deg(-170.0, 170.0), -20.0);
        assert_eq!(angle_delta_deg(10.0, 10.0), 0.0);
        assert_eq!(angle_delta_deg(0.0, 180.0), 180.0);
        // Continuous texture travel: 30 degrees (one tick sector)
        // = 6px, and sub-sector motion already moves the texture.
        assert_eq!(turn_delta_for_angle(30.0), 6.0);
        assert_eq!(turn_delta_for_angle(15.0), 3.0, "half a sector already shifts 3px (no puntito)");
        assert_eq!(turn_delta_for_angle(-30.0), -6.0);
        // A simulated 45-degree drag in small steps accumulates the
        // same travel as one jump (continuous sum is path-exact).
        let steps = [0.0, 5.0, 12.0, 20.0, 31.0, 45.0];
        let mut total = 0.0f32;
        for w in steps.windows(2) {
            total += turn_delta_for_angle(angle_delta_deg(w[0], w[1]));
        }
        assert_eq!(total, 9.0);
        // Texture pixels: ridge pattern by offset, edge darkening.
        let (r, g, b) = wheel_texture_pixel(55, 110, 0);
        assert_eq!((r, g, b), (0x4a, 0x4a, 0x58), "centre of a light ridge at full factor");
        let (er, _, _) = wheel_texture_pixel(0, 110, 0);
        assert!(er < 0x4a, "edge pixel darkened by the shading ramp: {er}");
        assert_eq!(wheel_texture_pixel(10, 110, 9), wheel_texture_pixel(10, 110, 0), "offset wraps by period");
        assert_ne!(wheel_texture_pixel(10, 110, 3), wheel_texture_pixel(10, 110, 0), "offset shifts the pattern");
        assert!(build_wheel_texture(110, 32, 0).is_some());
        assert!(build_wheel_texture(0, 32, 0).is_none());
    }

    #[test]
    fn wheel_texture_shading_is_symmetric_and_wraps_euclidean() {
        // Item 248: the edge shading must darken BOTH edges equally
        // (the missing `- x` term darkened only the left for the
        // whole #109 build — measured on screen before the fix).
        assert_eq!(
            wheel_texture_pixel(0, 110, 0),
            wheel_texture_pixel(109, 110, 0),
            "both extreme edges: same ridge band (p=0 vs p=1, both light), same factor"
        );
        assert_eq!(wheel_texture_pixel(4, 110, 0), wheel_texture_pixel(105, 110, 0), "p=4 vs p=6: both dark band, equal edge distance");
        // Edges are the darkest pixels of the well at any offset.
        for off in [-8i32, -3, 0, 2, 7, 8, 13] {
            let (er, _, _) = wheel_texture_pixel(0, 110, off);
            let (cr, _, _) = wheel_texture_pixel(55, 110, off);
            assert!(er < cr, "left edge darker than centre at offset {off}");
            let (xr, _, _) = wheel_texture_pixel(109, 110, off);
            assert!(xr < cr, "right edge darker than centre at offset {off}");
        }
        // Euclidean wrap for large signed totals and exact multiples.
        assert_eq!(ridge_offset_px(-18.0), 0.0);
        assert_eq!(ridge_offset_px(-19.0), 8.0);
        assert_eq!(ridge_offset_px(-100.0), 8.0, "-100 mod 9 = -1 -> 8");
        assert_eq!(ridge_offset_px(100.0), 1.0);
        assert_eq!(ridge_offset_px(9.0 * 40.0), 0.0);
        assert_eq!(ridge_offset_px(-9.0 * 40.0), 0.0);
        for t in [-1000.0f32, -37.5, -9.0, -0.5, 0.0, 0.5, 9.0, 42.0, 1000.0] {
            let o = ridge_offset_px(t);
            assert!(o >= 0.0 && o < 9.0, "offset {o} out of [0,9) for turn {t}");
        }
    }

    #[test]
    fn centre_grab_converts_to_rotation_only_past_threshold() {
        assert!(!grab_should_rotate((60.0, 357.0), (62.0, 357.0)), "2px wobble stays a push");
        assert!(!grab_should_rotate((60.0, 357.0), (60.0, 363.0)), "exactly 6px: not past the threshold");
        assert!(grab_should_rotate((60.0, 357.0), (67.0, 357.0)), "7px converts to rotation");
        assert!(grab_should_rotate((60.0, 357.0), (65.0, 362.0)), "diagonal past threshold converts");
        assert!(!grab_should_rotate((60.0, 357.0), (60.0, 353.0)), "4px back stays a push");
    }

    #[test]
    fn wheel_ridge_offset_wraps_within_the_period() {
        assert_eq!(ridge_offset_px(0.0), 0.0);
        assert_eq!(ridge_offset_px(6.0), 6.0, "one tick travels 6 px");
        assert_eq!(ridge_offset_px(9.0), 0.0, "full period wraps");
        assert_eq!(ridge_offset_px(15.0), 6.0);
        assert_eq!(ridge_offset_px(-3.0), 6.0, "counter-clockwise wraps positively");
        assert_eq!(ridge_offset_px(-9.0), 0.0);
        assert_eq!(ridge_offset_px(f32::NAN), 0.0, "invalid turn degrades to rest");
        assert_eq!(ridge_offset_px(f32::INFINITY), 0.0);
        // Ridge widths sum to the period (example tokens).
        assert_eq!(WHEEL_RIDGE_WIDTHS.iter().sum::<f32>(), WHEEL_RIDGE_PERIOD_PX);
    }

    #[test]
    fn dial_zones_classify_centre_and_card_ring() {
        let (cx, cy) = plus_dial_center(0);
        assert_eq!(dial_zone_at(cx, cy), Some(DialZone::Center(0)));
        assert_eq!(dial_zone_at(cx + 40.0, cy), Some(DialZone::Ring(0)), "off-centre on the card rotates");
        assert_eq!(dial_zone_at(2.0, cy), Some(DialZone::Ring(0)), "card edge is the ring (no step buttons)");
        let (cx3, _) = plus_dial_center(3);
        assert_eq!(dial_zone_at(cx3 + PLUS_KEY_PX / 2.0 - 2.0, cy), Some(DialZone::Ring(3)));
        assert_eq!(dial_zone_at(cx, 10.0), None, "the strip row is not a dial zone");
        assert_eq!(dial_zone_at(cx, cy - DIAL_CARD_H_PX), None, "above the card row");
        assert_eq!(dial_zone_at(f32::NAN, cy), None);
        assert_eq!(dial_index_at(cx, cy), Some(0));
        assert_eq!(dial_index_at(cx3, cy), Some(3));
    }

    #[test]
    fn strip_tap_longtap_and_swipe_fire_once_with_model_coords() {
        let mut t = StripGestureTracker::new(500, 4);
        // Tap.
        t.down((50.0, 40.0), 0);
        assert_eq!(t.up((50.0, 40.0), 100), vec![StripAction::Touch { encoder: 0, position: (50.0, 40.0) }]);
        // Long tap: poll fires once at the threshold, release silent.
        t.down((250.0, 40.0), 1000);
        assert!(t.poll(1499).is_empty());
        assert_eq!(t.poll(1500), vec![StripAction::LongTouch { encoder: 1, position: (250.0, 40.0) }]);
        assert!(t.poll(3000).is_empty(), "long fires once only");
        assert!(t.up((250.0, 40.0), 3100).is_empty());
        // Horizontal swipe: encoder from `from`, carries from/to.
        t.down((210.0, 40.0), 0);
        t.move_to((390.0, 45.0));
        assert_eq!(
            t.up((390.0, 45.0), 200),
            vec![StripAction::Swipe { encoder: 1, from: (210.0, 40.0), to: (390.0, 45.0) }]
        );
        // A swipe already in progress cancels the long tap.
        t.down((10.0, 40.0), 0);
        t.move_to((100.0, 40.0));
        assert!(t.poll(600).is_empty());
        assert_eq!(
            t.up((100.0, 40.0), 700),
            vec![StripAction::Swipe { encoder: 0, from: (10.0, 40.0), to: (100.0, 40.0) }]
        );
        // Vertical drag is not a swipe: resolves as tap at release.
        t.down((50.0, 40.0), 0);
        t.move_to((50.0, 95.0));
        assert_eq!(t.up((50.0, 95.0), 100), vec![StripAction::Touch { encoder: 0, position: (50.0, 95.0) }]);
        // Out-of-range down never activates.
        t.down((850.0, 40.0), 0);
        assert!(!t.is_active());
        assert!(t.up((850.0, 40.0), 10).is_empty());
    }

    #[test]
    fn strip_display_mapping_uses_model_coordinates() {
        let (ox, oy) = plus_strip_origin();
        let (seg, pos) = strip_segment_at_display(ox + PLUS_SEG_W_PX + GAP_PX + 60.0, oy + 30.0).unwrap();
        assert_eq!(seg, 1);
        assert!((pos.0 - 300.0).abs() < 0.01 && (pos.1 - 50.0).abs() < 0.01, "segment centre in model px: {pos:?}");
        assert_eq!(strip_segment_at_display(ox + PLUS_SEG_W_PX + 2.0, oy + 30.0), None, "gap between segments");
        assert_eq!(strip_encoder_at(799.0, 4), Some(3));
        assert_eq!(strip_encoder_at(800.0, 4), None);
        assert_eq!(strip_encoder_at(-1.0, 4), None);
    }

    #[test]
    fn strip_decode_drops_corrupt_segments_without_panicking() {
        let good = base64::engine::general_purpose::STANDARD.encode(vec![7u8; 200 * 100 * 3]);
        let payload = serde_json::json!({
            "deviceId": "virtual-deck-x", "pageId": "p1", "profileId": "pr1",
            "segments": [
                { "index": 0, "width": 200, "height": 100, "format": "rgb", "data": good, "encoderId": "e0", "triggers": ["cw", "push:double"] },
                { "index": 1, "width": 200, "height": 100, "format": "rgb", "data": "!!!no-base64!!!" },
                { "index": 2, "width": 100, "height": 100, "format": "rgb", "data": good },
                { "index": 3, "width": 200, "height": 100, "format": "bgr", "data": good },
                { "index": 9999, "width": 200, "height": 100, "format": "rgb", "data": good },
                { "index": 4, "width": 0, "height": 0, "format": "rgb", "data": "" },
                { "missing": "fields" }
            ]
        });
        let update = decode_strip_payload(&payload).expect("decode ok");
        assert_eq!(update.page_id.as_deref(), Some("p1"));
        assert_eq!(update.segments.len(), 2, "only the valid segment and the tombstone survive");
        assert_eq!(update.segments[0].encoder_id, "e0");
        assert_eq!(update.segments[0].triggers, vec!["cw".to_string(), "push:double".to_string()]);
        assert_eq!(update.segments[0].data.len(), 200 * 100 * 3);
        assert_eq!(update.segments[1].index, 4);
        assert!(update.replace_page(Some("otra")));
        assert!(!update.replace_page(Some("p1")));
        assert!(decode_strip_payload(&serde_json::json!({ "pageId": "p" })).is_err());
        assert!(decode_strip_payload(&serde_json::json!({ "segments": 42 })).is_err());
        assert!(decode_strip_payload(&serde_json::json!(null)).is_err());
    }

    #[test]
    fn encoder_body_mirrors_physical_post_with_virtual_origin() {
        let cw = build_encoder_body("pg", Some("pr"), 2, "cw", 3, true, None, None, None, None, "virtual-deck-x");
        assert_eq!(cw["pageId"], "pg");
        assert_eq!(cw["encoderIndex"], 2);
        assert_eq!(cw["trigger"], "cw");
        assert_eq!(cw["context"]["ticks"], 3);
        assert_eq!(cw["context"]["pressed"], true);
        assert_eq!(cw["context"]["source"], "bundeck-virtual-deck");
        assert_eq!(cw["context"]["deviceId"], "virtual-deck-x");
        assert_eq!(cw["context"]["profileId"], "pr");
        assert!(cw["context"].get("pressType").is_none());

        let swipe = build_encoder_body(
            "pg", None, 1, "swipe", 0, false, None,
            Some((10.0, 50.0)), Some((10.0, 50.0)), Some((190.0, 50.0)), "virtual-deck-x",
        );
        assert_eq!(swipe["context"]["from"]["x"], 10.0);
        assert_eq!(swipe["context"]["to"]["x"], 190.0);
        assert_eq!(swipe["context"]["position"]["y"], 50.0);

        let push = build_encoder_body("pg", None, 0, "push", 0, false, Some(PressType::Double), None, None, None, "virtual-deck-x");
        assert_eq!(push["pressType"], "double");
        assert_eq!(push["context"]["pressType"], "double");
    }

    #[test]
    fn hello_plus_declares_capabilities_keys_only_unchanged() {
        let mut cfg = LocalConfig::default();
        let keys = build_hello_payload(&cfg);
        assert_eq!(keys["cols"], 5);
        assert_eq!(keys["rows"], 3);
        assert!(keys.get("model").is_none() && keys.get("numEncoders").is_none());
        cfg.model = Some("plus".to_string());
        cfg.cols = 9; // ignored under the Plus model
        let plus = build_hello_payload(&cfg);
        assert_eq!(plus["model"], "plus");
        assert_eq!(plus["numEncoders"], 4);
        assert_eq!(plus["numLcdSegments"], 1);
        assert_eq!(plus["cols"], 4);
        assert_eq!(plus["rows"], 2);
    }

    #[test]
    fn config_model_roundtrips_and_unknown_models_degrade() {
        let dir = std::env::temp_dir().join(format!("bundeck-vd-plus-test-{}", std::process::id()));
        let path = dir.join("config.json");
        let _ = std::fs::remove_dir_all(&dir);
        let mut first = load_config(&path);
        first.model = Some("plus".to_string());
        first.cols = 9;
        save_config(&path, &first);
        let second = load_config(&path);
        assert_eq!(second.model.as_deref(), Some("plus"));
        assert!(second.is_plus());
        assert_eq!(effective_cols_rows(second.model.as_deref(), second.cols, second.rows), (4, 2));
        // Unknown model strings degrade to keys-only instead of breaking.
        std::fs::write(&path, r#"{"deviceId":"virtual-deck-x","model":"studio","cols":5,"rows":3}"#).unwrap();
        let degraded = load_config(&path);
        assert_eq!(degraded.model, None);
        assert!(window_size_for(degraded.model.as_deref(), degraded.cols, degraded.rows).0 < 1000.0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn window_sizes_plus_and_keys_only() {
        // Exact grid: 5x3 cells of 72 px with the 12 px plate gap.
        assert_eq!(window_size_for(None, 5, 3), (408.0, 240.0));
        assert_eq!(window_size(1, 1), (KEY_PX, KEY_PX), "single cell: no gap, no padding");
        // Plus: strip 60 + gap 12 + dial card 42 + gap 12 + keys 252.
        assert_eq!(window_size_for(Some("plus"), 9, 4), (516.0, 378.0));
        let cells = linux_input_cells_plus();
        assert_eq!(cells.len(), 4 + 4 + 8, "strip + dials + keys (no grab band)");
        assert_eq!(cells[0], (0.0, 0.0, PLUS_KEY_PX, PLUS_KEY_PX), "keys first (plate order)");
        // Zone order top→bottom: keys (8 cells), strip (4), dials (4).
        assert_eq!(cells[8].1, plus_keys_height() + GAP_PX, "strip under the grid");
        assert_eq!(cells[12].1, plus_keys_height() + GAP_PX + PLUS_SEG_H_PX + GAP_PX, "dials under the strip");
    }

    #[test]
    fn plus_zone_order_matches_the_web_plate() {
        // Plate order (StageBoard): keys grid, then strip, then dials.
        let keys_h = plus_keys_height();
        assert_eq!(keys_h, 252.0);
        let (_, strip_y) = plus_strip_origin();
        assert_eq!(strip_y, keys_h + GAP_PX, "strip directly under the grid");
        let (_, dial_cy) = plus_dial_center(0);
        let dial_top = dial_cy - DIAL_CARD_H_PX / 2.0;
        assert_eq!(dial_top, strip_y + PLUS_SEG_H_PX + GAP_PX, "dials under the strip");
        assert_eq!(dial_top + DIAL_CARD_H_PX, window_size_for(Some("plus"), 4, 2).1, "dials end at the window bottom");
        // Hit classification follows the same origins.
        assert_eq!(strip_segment_at_display(60.0, strip_y + 30.0).map(|(i, _)| i), Some(0));
        assert_eq!(dial_zone_at(60.0, dial_cy), Some(DialZone::Center(0)));
        assert_eq!(dial_zone_at(60.0, PLUS_KEY_PX / 2.0), None, "key grid is not a dial zone");
    }

    #[test]
    fn drag_point_only_in_gaps_never_on_controls_or_buttons() {
        // Keys 5x3 at M (408x240): a gap between cells drags...
        assert!(is_drag_point(KEY_PX + GAP_PX / 2.0, KEY_PX / 2.0, None, 5, 3, 408.0, 240.0));
        assert!(is_drag_point(KEY_PX / 2.0, KEY_PX + GAP_PX / 2.0, None, 5, 3, 408.0, 240.0));
        // ...key centres never do...
        assert!(!is_drag_point(KEY_PX / 2.0, KEY_PX / 2.0, None, 5, 3, 408.0, 240.0));
        assert!(!is_drag_point(408.0 - KEY_PX / 2.0, 240.0 - KEY_PX / 2.0, None, 5, 3, 408.0, 240.0));
        // ...and neither do the chrome buttons (top-right corner).
        let (close, minimize) = chrome_button_rects(408.0);
        assert_eq!(close, (408.0 - CHROME_BTN_INSET_PX - CHROME_BTN_PX, CHROME_BTN_INSET_PX, CHROME_BTN_PX, CHROME_BTN_PX));
        assert!(minimize.0 < close.0, "minimize sits left of close");
        for r in [close, minimize] {
            let cx = r.0 + r.2 / 2.0;
            let cy = r.1 + r.3 / 2.0;
            assert!(!is_drag_point(cx, cy, None, 5, 3, 408.0, 240.0), "button centre ({cx}, {cy}) must not drag");
        }
        // Plus: strip centre and dial centre are content, the 12 px
        // zone gap between strip and dial row drags.
        let (pw, ph) = window_size_for(Some("plus"), 4, 2);
        let (_, strip_y) = plus_strip_origin();
        assert!(!is_drag_point(PLUS_KEY_PX / 2.0, strip_y + PLUS_SEG_H_PX / 2.0, Some("plus"), 4, 2, pw, ph), "strip segment");
        let (dcx, dcy) = plus_dial_center(1);
        assert!(!is_drag_point(dcx, dcy, Some("plus"), 4, 2, pw, ph), "dial card");
        let zone_gap_y = strip_y + PLUS_SEG_H_PX + GAP_PX / 2.0;
        assert!(is_drag_point(dcx, zone_gap_y, Some("plus"), 4, 2, pw, ph), "inter-zone gap drags");
        // Outside the window never drags.
        assert!(!is_drag_point(-1.0, 10.0, None, 5, 3, 408.0, 240.0));
        assert!(!is_drag_point(408.0, 10.0, None, 5, 3, 408.0, 240.0));
        assert!(!is_drag_point(f32::NAN, 10.0, None, 5, 3, 408.0, 240.0));
        // Interactive rect counts: keys 15 + 2 buttons; plus 16 + 2.
        assert_eq!(interactive_rects(None, 5, 3, 408.0).len(), 17);
        assert_eq!(interactive_rects(Some("plus"), 4, 2, pw).len(), 18);
    }

    #[test]
    fn mini_tile_geometry_and_click_discrimination() {
        assert_eq!(mini_size_scaled(1.0), 56.0);
        assert_eq!(mini_size_scaled(0.75), 42.0);
        assert_eq!(mini_size_scaled(1.25), 70.0);
        assert_eq!(mini_size_scaled(f32::NAN), 56.0, "invalid factor degrades to M");
        assert!(mini_size_scaled(1.0) < window_size(1, 1).0, "tile smaller than one key cell");
        // Click (<=4 scaled px of travel) restores; a drag does not.
        assert!(mini_click_is_restore((10.0, 10.0), (12.0, 11.0), 1.0));
        assert!(!mini_click_is_restore((10.0, 10.0), (30.0, 10.0), 1.0));
        assert!(mini_click_is_restore((10.0, 10.0), (13.0, 13.0), 1.25), "threshold scales with the UI scale");
        assert!(!mini_click_is_restore((10.0, 10.0), (18.0, 18.0), 1.25));
    }

    #[test]
    fn drag_edge_only_on_the_perimeter_never_on_content() {
        let (w, h) = window_size(5, 3);
        assert_eq!(drag_edge_at(1.0, 100.0, w, h), Some(DragEdge::Left));
        assert_eq!(drag_edge_at(w - 1.0, 100.0, w, h), Some(DragEdge::Right));
        assert_eq!(drag_edge_at(100.0, 1.0, w, h), Some(DragEdge::Top));
        assert_eq!(drag_edge_at(100.0, h - 1.0, w, h), Some(DragEdge::Bottom));
        // Key centres (first, middle, last) are content, never drag.
        for (x, y) in [(KEY_PX / 2.0, KEY_PX / 2.0), (200.0, 120.0), (w - KEY_PX / 2.0, h - KEY_PX / 2.0)] {
            assert_eq!(drag_edge_at(x, y, w, h), None, "content at ({x}, {y}) must not drag");
        }
        // Plus dial centre is content too.
        let (pw, ph) = window_size_for(Some("plus"), 4, 2);
        let (dcx, dcy) = plus_dial_center(1);
        assert_eq!(drag_edge_at(dcx, dcy, pw, ph), None);
        // Outside / degenerate inputs never drag.
        assert_eq!(drag_edge_at(-1.0, 10.0, w, h), None);
        assert_eq!(drag_edge_at(w, 10.0, w, h), None);
        assert_eq!(drag_edge_at(10.0, 10.0, 0.0, h), None);
        assert_eq!(drag_edge_at(f32::NAN, 10.0, w, h), None);
    }

    #[test]
    fn dial_push_reuses_shared_tracker_in_own_namespace() {
        let mut t = PressTracker::new(500, 350);
        let base = DIAL_TRACKER_BASE + 1;
        t.set_triggers(base, dial_triggers_from_list(&["cw".to_string(), "push:double".to_string()]));
        assert!(t.down(base, 0).is_empty());
        assert!(t.up(base, 100).is_empty(), "short deferred awaiting a possible double");
        assert!(t.down(base, 200).is_empty());
        assert_eq!(t.up(base, 300), vec![(base, PressType::Double)]);
        assert!(t.poll(1000).is_empty());
        let off = dial_triggers_from_list(&["cw".to_string()]);
        assert!(!off.double && !off.triple);
    }

    // ---- Item 241: definitions, scale, adaptive idle cadences ----

    #[test]
    fn config_definition_fields_roundtrip_and_clamp() {
        let dir = std::env::temp_dir().join(format!("bundeck-vd241-test-{}", std::process::id()));
        let path = dir.join("config.json");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            &path,
            r#"{"deviceId":"virtual-deck-x241","name":"Oficina","opacityRest":140,"alwaysOnTop":false,"scale":"l","enabled":false}"#,
        )
        .unwrap();
        let cfg = load_config(&path);
        assert_eq!(cfg.name.as_deref(), Some("Oficina"));
        assert_eq!(cfg.opacity_rest, 90, "opacity clamped to the 15..90 range");
        assert!(!cfg.always_on_top);
        assert_eq!(cfg.scale, "L");
        assert!((cfg.scale_factor - 1.25).abs() < 0.001);
        assert!(!cfg.enabled);
        assert!((cfg.rest_opacity() - 0.9).abs() < 0.001);
        save_config(&path, &cfg);
        let again = load_config(&path);
        assert_eq!(again.name.as_deref(), Some("Oficina"));
        assert_eq!(again.opacity_rest, 90);
        assert!(!again.enabled);
        // Paused inverse also reads as disabled.
        std::fs::write(&path, r#"{"deviceId":"virtual-deck-x241","paused":true}"#).unwrap();
        assert!(!load_config(&path).enabled);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scale_factors_and_unscale_mapping() {
        assert_eq!(scale_factor_for_step("S"), 0.75);
        assert_eq!(scale_factor_for_step("M"), 1.0);
        assert_eq!(scale_factor_for_step("L"), 1.25);
        assert_eq!(scale_factor_for_step("bogus"), 1.0);
        let mut cfg = LocalConfig::default();
        cfg.scale_factor = 0.75;
        assert_eq!(cfg.unscale(150.0, 75.0), (200.0, 100.0));
        cfg.scale_factor = 1.25;
        assert_eq!(cfg.unscale(250.0, 125.0), (200.0, 100.0));
        // Scaled window size is the unscaled size times the factor.
        let (w, h) = window_size_for_scaled(None, 5, 3, 1.25);
        assert!((w - 510.0).abs() < 0.01 && (h - 300.0).abs() < 0.01);
        let (pw, ph) = window_size_for_scaled(Some("plus"), 4, 2, 0.75);
        assert!((pw - 387.0).abs() < 0.01 && (ph - 283.5).abs() < 0.01);
    }

    #[test]
    fn adaptive_tick_and_escape_delays() {
        assert_eq!(tick_delay_ms(false, false, false), TICK_IDLE_MS);
        assert_eq!(tick_delay_ms(true, false, false), TICK_ACTIVE_MS);
        assert_eq!(tick_delay_ms(false, true, false), TICK_ACTIVE_MS);
        assert_eq!(tick_delay_ms(false, false, true), TICK_ACTIVE_MS);
        assert_eq!(escape_poll_delay_ms(true), 40);
        assert_eq!(escape_poll_delay_ms(false), 160);
        // Pending-tracker detection drives the active cadence.
        let mut t = PressTracker::new(500, 350);
        assert!(!t.has_pending());
        t.set_triggers(0, trigs(&["short", "double"]));
        t.down(0, 0);
        t.up(0, 100);
        assert!(t.has_pending(), "deferred short keeps the fast tick");
        t.poll(1000);
        assert!(!t.has_pending());
    }

    #[test]
    fn point_within_expanded_margin() {
        // Rect (100,100)-(300,200), margin 96: near zone starts at (4,4).
        assert!(point_within_expanded(100, 100, 100, 100, 300, 200, 96));
        assert!(point_within_expanded(4, 4, 100, 100, 300, 200, 96));
        assert!(point_within_expanded(395, 295, 100, 100, 300, 200, 96));
        assert!(!point_within_expanded(3, 100, 100, 100, 300, 200, 96));
        assert!(!point_within_expanded(396, 100, 100, 100, 300, 200, 96));
        assert!(!point_within_expanded(200, 3, 100, 100, 300, 200, 96));
    }

    #[test]
    fn cli_args_parse_device_and_data_dir() {
        let args: Vec<String> = ["bundeck-virtual-deck", "--device-id", "virtual-deck-abc", "--data-dir", "/tmp/d"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let parsed = parse_args(&args);
        assert_eq!(parsed.device_id.as_deref(), Some("virtual-deck-abc"));
        assert_eq!(parsed.data_dir.as_deref(), Some("/tmp/d"));
        let eq: Vec<String> = ["x", "--device-id=virtual-deck-z9"].iter().map(|s| s.to_string()).collect();
        assert_eq!(parse_args(&eq).device_id.as_deref(), Some("virtual-deck-z9"));
        let ver: Vec<String> = ["x", "--version"].iter().map(|s| s.to_string()).collect();
        assert!(parse_args(&ver).want_version);
    }

    #[test]
    fn config_dir_per_device_vs_legacy() {
        let base = Path::new("/data");
        assert_eq!(config_dir_for(base, Some("virtual-deck-abc")), Path::new("/data/virtual-deck/virtual-deck-abc"));
        assert_eq!(config_dir_for(base, None), Path::new("/data/virtual-deck"));
        assert_eq!(
            config_dir_for(base, Some("streamdeck-local")),
            Path::new("/data/virtual-deck"),
            "invalid ids keep the legacy dir (main rejects them earlier)"
        );
    }

    #[test]
    fn hello_uses_definition_name() {
        let mut cfg = LocalConfig::default();
        assert_eq!(build_hello_payload(&cfg)["name"], "Virtual Deck");
        cfg.name = Some("Deck Oficina".to_string());
        assert_eq!(build_hello_payload(&cfg)["name"], "Deck Oficina");
    }
}
