//! `bundeck-virtual-deck` — Virtual Deck flotante GPUI (ítem 239, MVP solo-teclas).
//!
//! Ventana siempre-visible con rejilla de teclas que se comporta como un
//! dispositivo asignable más del daemon: cliente WS propio
//! (`hello{kind:'virtual-deck'}`), imágenes por `virtualdeck.keys` y
//! pulsaciones por REST `POST /api/v1/buttons/press` con un tracker local
//! fiel a `PressTracker`/`useKeyEngine` (short/long/double/triple +
//! touch-start/touch-end según triggers de cada tecla).
//!
//! Uso: `bundeck-virtual-deck [--version] [--data-dir <ruta>]`
//! Config local: `<data-dir>/virtual-deck/config.json` (deviceId estable,
//! cols/rows, últimos bounds lógicos). Instancia única por pidfile.
//! Sin daemon: la ventana queda visible atenuada con las últimas imágenes
//! y descarta los clics (nunca encola pulsaciones viejas).
//!
//! Arranque opt-in/manual en esta fase; la supervisión del launcher llega
//! en el ítem 241. Diales/tira virtuales: ítem 240.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use gpui::{
    App, Bounds, Context, FocusHandle, KeyDownEvent, MouseButton, MouseDownEvent, MouseUpEvent,
    Pixels, Render, SharedString, Task, Window, WindowBackgroundAppearance, WindowBounds,
    WindowKind, WindowOptions, div, img, point, prelude::*, px, rgb, size, ImageSource,
    RenderImage, Role,
};
use gpui_platform::application;

const VERSION: &str = match option_env!("BUNDECK_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};
/// Fuente de las pulsaciones ejecutadas por este binario (contexto REST).
const PRESS_SOURCE: &str = "bundeck-virtual-deck";
/// Opacidad en reposo (ítem 239: constante por ahora; ajustes en 241).
const REST_OPACITY: f32 = 0.4;
const KEY_PX: f32 = 72.0;
const GAP_PX: f32 = 8.0;
const PAD_PX: f32 = 8.0;
const GRAB_H_PX: f32 = 30.0;
/// Intervalo mínimo de frames en ventana inactiva (perseguir CPU idle del
/// spike: 1,9 % de un núcleo; el fundido usa paso por tiempo transcurrido).
const INACTIVE_FRAME_INTERVAL_MS: u64 = 500;
/// Sondeo del escape-hatch click-through en Windows (ms, como el spike).
const ESCAPE_POLL_MS: u64 = 40;

static T0: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

fn log(msg: &str) {
    use std::io::Write;
    let t = T0.get().map(|t| t.elapsed().as_millis()).unwrap_or(0);
    let mut err = std::io::stderr().lock();
    let _ = writeln!(err, "T+{t:>6}ms [virtual-deck] {msg}");
    let _ = err.flush();
}

// ---------------------------------------------------------------------------
// Tracker local de pulsación (función pura, tiempos inyectados).
// Puerto fiel de `daemon/src/flow/press-tracker.ts` (+ touch-start/end del
// driver HW): down arma el long y cancela el short pendiente; up resuelve
// short/double/triple según triggers y tiempos; poll() expira timers.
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

/// Triggers relevantes de una tecla (los emite el daemon en `virtualdeck.keys`).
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

    /// Pulsación abajo: touch-start inmediato (si la tecla lo emite) y
    /// temporizador de long armado. Cancela el short pendiente (los toques
    /// cortos acumulados se conservan, como en el tracker TS).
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

    /// Soltada: touch-end (si aplica, también tras un long) y resolución.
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
            t.tap_count = 0; // el long consume los toques cortos acumulados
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

    /// Expira timers (long armado y shorts diferidos) a la hora inyectada.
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
// Config local (deviceId estable + geometría + últimos bounds lógicos).
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct LocalConfig {
    pub device_id: String,
    pub cols: u32,
    pub rows: u32,
    pub bounds: Option<(f32, f32, f32, f32)>, // x, y, w, h (píxeles lógicos)
    pub display_uuid: Option<String>,
    pub clickthrough_escape: bool,
}

impl Default for LocalConfig {
    fn default() -> Self {
        Self {
            device_id: new_device_id(),
            cols: 5,
            rows: 3,
            bounds: None,
            display_uuid: None,
            clickthrough_escape: true,
        }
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
    cfg
}

pub fn save_config(path: &Path, cfg: &LocalConfig) {
    let bounds = cfg.bounds.map(|(x, y, w, h)| {
        serde_json::json!({ "x": x, "y": y, "w": w, "h": h })
    });
    let v = serde_json::json!({
        "deviceId": cfg.device_id,
        "cols": cfg.cols,
        "rows": cfg.rows,
        "bounds": bounds,
        "displayUuid": cfg.display_uuid,
        "clickthroughEscape": cfg.clickthrough_escape,
    });
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, v.to_string()).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

/// Resolución del data dir (réplica mínima de `updater::user_data_dir`:
/// `--data-dir` > `BUNDECK_DATA_DIR` > `%APPDATA%/BunDeck/data` (Win) >
/// `~/.local/share/BunDeck/data` (resto); sin heurísticas legacy/de repo).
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
// Clamp de posición contra displays presentes (puro; displays falsos en tests).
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

/// Origen inicial de la ventana: bounds guardados si su esquina sigue
/// dentro de algún display presente (con al menos 40 px visibles);
/// si no, esquina inferior-derecha de la primaria (`displays[0]`).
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

pub fn window_size(cols: u32, rows: u32) -> (f32, f32) {
    let w = PAD_PX * 2.0 + cols as f32 * KEY_PX + (cols.saturating_sub(1)) as f32 * GAP_PX;
    let h = GRAB_H_PX + PAD_PX + rows as f32 * KEY_PX + (rows.saturating_sub(1)) as f32 * GAP_PX + PAD_PX;
    (w, h)
}

/// Celdas del input-region Linux (UNVERIFIED sin HW Linux): rect ✅rects
/// (x, y, w, h) de la banda de agarre + cada celda, en píxeles lógicos
/// locales a la ventana. Los huecos (padding/gaps) quedan fuera.
pub fn linux_input_cells(cols: u32, rows: u32, win_w: f32) -> Vec<(f32, f32, f32, f32)> {
    let mut out = vec![(0.0, 0.0, win_w, GRAB_H_PX)];
    for r in 0..rows {
        for c in 0..cols {
            out.push((
                PAD_PX + c as f32 * (KEY_PX + GAP_PX),
                GRAB_H_PX + PAD_PX + r as f32 * (KEY_PX + GAP_PX),
                KEY_PX,
                KEY_PX,
            ));
        }
    }
    out
}

pub fn is_wayland_display(v: Option<&str>) -> bool {
    matches!(v, Some(s) if !s.trim().is_empty())
}

/// Kind de ventana por SO (decisiones del spike ítem 238).
fn window_kind() -> WindowKind {
    #[cfg(windows)]
    {
        WindowKind::PopUp // WS_EX_TOPMOST real (Floating NO es topmost en Win)
    }
    #[cfg(target_os = "macos")]
    {
        WindowKind::Floating // NSPanel nivel 3 (ítem 239)
    }
    #[cfg(target_os = "linux")]
    {
        // X11: PopUp (override-redirect); Wayland: toplevel normal (el
        // compositor decide posición/above; LayerShell fuera de esta fase).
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
// Protocolo `virtualdeck.keys` (decodificación defensiva, pura).
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct KeyImageMsg {
    pub position: u32,
    pub width: u32,
    pub height: u32,
    pub button_id: String,
    pub triggers: Vec<String>,
    pub data: Vec<u8>, // RGB crudo (vacío en tombstones)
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

/// Decodifica el payload de `virtualdeck.keys`. Nunca panica: errores de
/// forma devuelven Err (el caller ignora el mensaje entero) y las teclas
/// inválidas individuales se descartan conservando las válidas.
pub fn decode_keys_payload(payload: &serde_json::Value) -> Result<KeysUpdate, String> {
    let keys_v = payload
        .get("keys")
        .ok_or_else(|| "virtualdeck.keys sin campo keys".to_string())?;
    let arr = keys_v
        .as_array()
        .ok_or_else(|| "virtualdeck.keys.keys no es un array".to_string())?;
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
        return None; // único formato emitido en esta fase
    }
    let data_b64 = item.get("data")?.as_str()?;
    if width == 0 || height == 0 {
        // Tombstone: limpia la celda (sin imagen).
        return Some(KeyImageMsg { position, width, height, button_id: String::new(), triggers: Vec::new(), data: Vec::new() });
    }
    if width > 1024 || height > 1024 {
        return None;
    }
    let data = base64::engine::general_purpose::STANDARD.decode(data_b64).ok()?;
    if data.len() != width as usize * height as usize * 3 {
        return None; // geometría incoherente con el buffer
    }
    let button_id = item.get("buttonId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let triggers = item
        .get("triggers")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|t| t.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    Some(KeyImageMsg { position, width, height, button_id, triggers, data })
}

/// RGB (daemon) → RGBA opaco para `image::Frame` (alpha 255).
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

fn make_render_image(width: u32, height: u32, rgba: Vec<u8>) -> Option<std::sync::Arc<RenderImage>> {
    let buf = image::RgbaImage::from_raw(width, height, rgba)?;
    Some(std::sync::Arc::new(RenderImage::new(smallvec::smallvec![
        image::Frame::new(buf)
    ])))
}

// ---------------------------------------------------------------------------
// Descubrimiento de puertos + payload REST de pulsación (patrón launcher).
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

/// Puerto WS vía `GET /config` del daemon (fallback env `WS_PORT` / 3003),
/// exactamente como `capture.rs` en el launcher. Nada de puertos nuevos.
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

/// Body canónico de `POST /api/v1/buttons/press` (espejo de `postPress` del
/// driver HW, con `source` propio y nuestro deviceId).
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
        Err(e) => log(&format!("press POST falló: {e}")),
    }
}

/// Backoff exponencial con jitter (puro): 500 ms × 2^n, tope 30 s, +jitter.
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
// Instancia única por deviceId: pidfile en el data dir (mecanismo simple).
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
    /// Adquiere el pidfile o devuelve Err(()) si ya hay una instancia viva.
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
                    log(&format!("pidfile: no se pudo crear ({e}); sigo sin lock"));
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
// Hilo WS: reconexión con backoff; reenvía mensajes como JSON al GPUI.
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
            Ok(()) => log("sesión WS cerrada por el daemon"),
            Err(e) => log(&format!("sesión WS falló: {e}")),
        }
        let _ = tx.send(WsEvent::Disconnected);
        let delay = backoff_delay_ms(attempt, jitter_ms());
        attempt = attempt.saturating_add(1);
        log(&format!("reconexión WS en {} ms (intento {attempt})", delay));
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
        "payload": {
            "deviceId": cfg.device_id,
            "kind": "virtual-deck",
            "name": "Virtual Deck",
            "cols": cfg.cols,
            "rows": cfg.rows,
        }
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
                        return Err("canal GPUI cerrado".to_string());
                    }
                }
            }
            Message::Ping(data) => {
                socket.write(Message::Pong(data)).map_err(|e| format!("pong: {e}"))?;
            }
            Message::Close(_) => return Err("close del daemon".to_string()),
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Escape-hatch click-through en Windows (patrón completo del spike ítem 238):
// WS_EX_TRANSPARENT|WS_EX_LAYERED en reposo + sondeo de cursor 40 ms.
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
// Entidad GPUI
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
    tracker: PressTracker,
    pressed_key: Option<u32>,
    hovered: bool,
    opacity: f32,
    target_opacity: f32,
    animating: bool,
    last_frame_at: Instant,
    first_render: bool,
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
            tracker: PressTracker::new(500, 350),
            pressed_key: None,
            hovered: false,
            opacity: REST_OPACITY,
            target_opacity: REST_OPACITY,
            animating: false,
            last_frame_at: Instant::now(),
            first_render: true,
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
        // Tick periódico: drena el WS y expira timers del tracker.
        this._tick = Some(cx.spawn({
            async move |this, cx| {
                let bg = cx.background_executor().clone();
                loop {
                    // 100 ms: expira timers del tracker con error ≤100 ms a
                    // cambio de despertar la mitad que a 50 ms (CPU idle).
                    bg.timer(Duration::from_millis(100)).await;
                    let alive = this
                        .update(cx, |this, cx| this.on_tick(cx))
                        .is_ok();
                    if !alive {
                        break;
                    }
                }
            }
        }));
        // Escape-hatch (solo Windows, por defecto ON vía config).
        #[cfg(windows)]
        if this.cfg.clickthrough_escape {
            if let Some(h) = this.hwnd {
                win_clickthrough::set_clickthrough(win_clickthrough::hwnd_from(h as *mut _), true);
                this.ct_applied = true;
                log("escape-hatch click-through activado (reposo)");
            }
            this._escape_poll = Some(cx.spawn({
                async move |this, cx| {
                    let bg = cx.background_executor().clone();
                    loop {
                        bg.timer(Duration::from_millis(ESCAPE_POLL_MS)).await;
                        let alive = this
                            .update(cx, |this, cx| this.on_escape_poll_tick(cx))
                            .is_ok();
                        if !alive {
                            break;
                        }
                    }
                }
            }));
        }
        #[cfg(not(windows))]
        if this.cfg.clickthrough_escape {
            log("escape-hatch: solo implementado en Windows en esta fase; en este SO la ventana captura todo su rectángulo");
        }
        this
    }

    #[cfg(windows)]
    fn on_escape_poll_tick(&mut self, cx: &mut Context<Self>) {
        let Some(h) = self.hwnd else { return };
        let inside = win_clickthrough::cursor_inside(win_clickthrough::hwnd_from(h as *mut _));
        if inside && self.ct_applied {
            win_clickthrough::set_clickthrough(win_clickthrough::hwnd_from(h as *mut _), false);
            self.ct_applied = false;
            self.set_hover(true, cx);
        } else if !inside && !self.ct_applied {
            win_clickthrough::set_clickthrough(win_clickthrough::hwnd_from(h as *mut _), true);
            self.ct_applied = true;
            self.set_hover(false, cx);
        }
    }

    fn set_hover(&mut self, hovered: bool, cx: &mut Context<Self>) {
        if self.hovered != hovered {
            self.hovered = hovered;
            self.target_opacity = if hovered { 1.0 } else { REST_OPACITY };
            self.animating = true;
            self.last_frame_at = Instant::now();
            cx.notify();
        }
    }

    fn on_tick(&mut self, cx: &mut Context<Self>) {
        let mut changed = false;
        while let Ok(ev) = self.ws_rx.try_recv() {
            changed = true;
            match ev {
                WsEvent::Connected => {
                    self.connected = true;
                    log("WS conectado (esperando session.state)");
                }
                WsEvent::Disconnected => {
                    if self.connected {
                        log("WS desconectado: ventana atenuada, clics descartados");
                    }
                    self.connected = false;
                    self.pressed_key = None;
                }
                WsEvent::Message(v) => self.apply_ws_message(&v),
            }
        }
        let events = self.tracker.poll(self.now_ms());
        if !events.is_empty() {
            self.execute_events(events);
            changed = true;
        }
        if changed {
            cx.notify();
        }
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
                        self.keys.clear();
                        self.page_id = Some(p.to_string());
                    }
                }
            }
            "page.navigate" => {
                if self.targeted_for_me(payload) {
                    if let Some(p) = payload.get("pageId").and_then(|x| x.as_str()) {
                        if self.page_id.as_deref() != Some(p) {
                            self.keys.clear();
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
                            self.keys.clear();
                            self.page_id = Some(p.to_string());
                        }
                    }
                }
            }
            "virtualdeck.keys" => match decode_keys_payload(payload) {
                Ok(update) => self.apply_keys(update),
                Err(e) => log(&format!("virtualdeck.keys ignorado: {e}")),
            },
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
            self.keys.clear();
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

    fn execute_events(&mut self, events: Vec<(u32, PressType)>) {
        for (pos, press_type) in events {
            self.execute_press(pos, press_type);
        }
    }

    fn execute_press(&mut self, position: u32, press_type: PressType) {
        if !self.connected {
            return; // sin daemon: descartar, nunca encolar pulsaciones viejas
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
        // Fundido con paso proporcional al tiempo transcurrido (el intervalo
        // de frames en inactivo está limitado por WindowOptions: el paso
        // fijo del spike haría el fundido lentísimo a 500 ms/frame).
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
        // Persistencia de posición en espacio LÓGICO (window.bounds()):
        // guardar al cambiar (con throttle) — el arrastre del SO no emite
        // eventos a la app, pero sí repintados al moverse (spike ítem 238).
        let b = window.bounds();
        let moved = self.last_bounds.map(|lb| {
            (lb.origin.x - b.origin.x).abs() > px(0.5)
                || (lb.origin.y - b.origin.y).abs() > px(0.5)
                || (lb.size.width - b.size.width).abs() > px(0.5)
                || (lb.size.height - b.size.height).abs() > px(0.5)
        }) == Some(true);
        if moved && self.last_save_at.elapsed() > Duration::from_millis(500) {
            self.last_save_at = Instant::now();
            self.cfg.bounds = Some((
                b.origin.x.as_f32(),
                b.origin.y.as_f32(),
                b.size.width.as_f32(),
                b.size.height.as_f32(),
            ));
            // Display que contiene el origen (para re-clamp multi-monitor).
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

        // Linux/X11 (UNVERIFIED sin hardware): input-region a las celdas
        // cuando no hay hover; al entrar, región completa. Wayland: la API
        // también existe, pero no se toca en esta fase (toplevel normal).
        #[cfg(target_os = "linux")]
        {
            let x11 = !is_wayland_display(std::env::var("WAYLAND_DISPLAY").ok().as_deref());
            let want_region = x11 && !self.hovered;
            if want_region != self.region_applied {
                self.region_applied = want_region;
                if want_region {
                    let cells = linux_input_cells(self.cfg.cols, self.cfg.rows, b.size.width.as_f32());
                    let region: Vec<Bounds<Pixels>> = cells
                        .iter()
                        .map(|(x, y, w, h)| Bounds {
                            origin: point(px(*x), px(*y)),
                            size: size(px(*w), px(*h)),
                        })
                        .collect();
                    window.set_input_region(Some(&region));
                } else {
                    window.set_input_region(None);
                }
            }
        }

        let cols = self.cfg.cols.max(1);
        let rows = self.cfg.rows.max(1);
        let mut grid_rows: Vec<gpui::Div> = Vec::new();
        for r in 0..rows {
            let mut row = div().flex().flex_row().gap(px(GAP_PX));
            for c in 0..cols {
                let idx = r * cols + c;
                let state = self.keys.get(&idx);
                let label: SharedString = format!("tecla {}", idx + 1).into();
                let mut cell = div()
                    .id(("key", idx))
                    .w(px(KEY_PX))
                    .h(px(KEY_PX))
                    .flex_none()
                    .rounded_md()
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
                cell = match state.and_then(|s| s.image.clone()) {
                    Some(image) => cell.child(
                        img(ImageSource::Render(image))
                            .w(px(KEY_PX))
                            .h(px(KEY_PX))
                            .flex_none(),
                    ),
                    None => cell.bg(rgb(0x2d3036)),
                };
                row = row.child(cell);
            }
            grid_rows.push(row);
        }

        let status: SharedString = if self.connected {
            "BunDeck Virtual Deck".into()
        } else {
            "BunDeck Virtual Deck — sin conexión".into()
        };
        // Sin daemon: últimas imágenes atenuadas (y clics descartados).
        let eff_opacity = (self.opacity * if self.connected { 1.0 } else { 0.55 }).clamp(0.0, 1.0);

        div()
            .id("root")
            .track_focus(&self.focus_handle)
            .size_full()
            .on_key_down(cx.listener(|_this, ev: &KeyDownEvent, _w, cx| {
                if ev.keystroke.key == "escape" {
                    log("escape pressed -> quit");
                    cx.quit();
                }
            }))
            .on_hover(cx.listener(|this, hovered: &bool, _w, cx| {
                this.set_hover(*hovered, cx);
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _ev: &MouseUpEvent, _w, cx| {
                    // Soltar fuera de la tecla: resolver la pulsación en curso.
                    if let Some(pos) = this.pressed_key {
                        this.press_up(pos);
                        cx.notify();
                    }
                }),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .size_full()
                    .opacity(eff_opacity)
                    .child(
                        div()
                            .id("grab")
                            .h(px(GRAB_H_PX))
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
                                cx.listener(|_this, _ev: &MouseDownEvent, window, cx| {
                                    window.start_window_move();
                                    cx.notify();
                                }),
                            )
                            .child(status),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(GAP_PX))
                            .p(px(PAD_PX))
                            .children(grid_rows),
                    ),
            )
    }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

fn parse_cli() -> (bool, Option<String>) {
    let mut want_version = false;
    let mut data_dir: Option<String> = None;
    let args: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--version" | "-V" => want_version = true,
            "--data-dir" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    data_dir = Some(v.clone());
                }
            }
            other => log(&format!("WARN argumento desconocido {other}")),
        }
        i += 1;
    }
    (want_version, data_dir)
}

fn main() {
    let _ = T0.set(Instant::now());
    let (want_version, cli_data_dir) = parse_cli();
    if want_version {
        println!("bundeck-virtual-deck {VERSION}");
        return;
    }
    let data_dir = resolve_data_dir(cli_data_dir.as_deref());
    let cfg_dir = data_dir.join("virtual-deck");
    // Instancia única por deviceId (pidfile): un segundo arranque avisa y sale.
    let _guard = match InstanceGuard::acquire(&cfg_dir) {
        Ok(g) => g,
        Err(()) => {
            eprintln!("bundeck-virtual-deck ya está en ejecución (pidfile en {}); saliendo", cfg_dir.display());
            std::process::exit(2);
        }
    };
    let cfg_path = cfg_dir.join("config.json");
    let cfg = load_config(&cfg_path);
    // Persiste ya el deviceId generado (estable entre arranques).
    save_config(&cfg_path, &cfg);
    let (win_w, win_h) = window_size(cfg.cols, cfg.rows);
    log(&format!(
        "arranque deviceId={} cols={} rows={} kind={:?} escape_windows={} data_dir={}",
        cfg.device_id,
        cfg.cols,
        cfg.rows,
        window_kind(),
        cfg.clickthrough_escape,
        data_dir.display()
    ));

    let cfg_app = cfg.clone();
    let cfg_path_app = cfg_path.clone();
    application().run(move |cx: &mut App| {
        // Displays presentes (para clamp + displayId): primaria primero.
        let displays = cx.displays();
        let rects: Vec<Rect> = displays
            .iter()
            .map(|d| {
                let b = d.bounds();
                Rect { x: b.origin.x.as_f32(), y: b.origin.y.as_f32(), w: b.size.width.as_f32(), h: b.size.height.as_f32() }
            })
            .collect();
        let saved_origin = cfg_app.bounds.map(|(x, y, _, _)| (x, y));
        let (ox, oy) = clamp_origin(saved_origin, win_w, win_h, &rects);
        // Si hay bounds guardados con tamaño, se respeta su tamaño lógico
        // solo cuando coincide con la geometría configurada (evita drift).
        let (init_w, init_h) = match cfg_app.bounds {
            Some((_, _, w, h)) if (w - win_w).abs() < 1.0 && (h - win_h).abs() < 1.0 => (w, h),
            _ => (win_w, win_h),
        };
        let bounds = Bounds {
            origin: point(px(ox), px(oy)),
            size: size(px(init_w), px(init_h)),
        };
        let display_id = cfg_app.display_uuid.as_ref().and_then(|want| {
            displays.iter().find(|d| d.uuid().ok().map(|u| u.to_string()) == Some(want.clone())).map(|d| d.id())
        });
        let kind = window_kind();
        let cfg_move = cfg_app.clone();
        let path_move = cfg_path_app.clone();
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_background: WindowBackgroundAppearance::Transparent,
                kind,
                display_id,
                focus: false,
                show: true,
                is_movable: true,
                is_resizable: false,
                is_minimizable: false,
                // Perseguir el CPU idle medido en el spike (~1,9 % núcleo):
                // sin frames pedidos, el límite inactivo recorta presentaciones.
                inactive_frame_interval: Some(Duration::from_millis(INACTIVE_FRAME_INTERVAL_MS)),
                low_power_frame_interval: Some(Duration::from_millis(INACTIVE_FRAME_INTERVAL_MS)),
                ..Default::default()
            },
            move |window, cx| cx.new(|cx| VirtualDeck::new(window, cx, cfg_move, path_move)),
        )
        .detach_and_log_err(cx);
        log("ventana encolada (open_window)");
    });
    log("gpui run returned (app exited)");
}

// ---------------------------------------------------------------------------
// Tests (puros: tracker, decodificación, clamp, identidad, instancia).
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
        assert!(t.up(0, 100).is_empty(), "short diferido esperando doble");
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
        assert!(t.up(0, 1700).is_empty(), "tras long el up no dispara short");
    }

    #[test]
    fn tracker_double_cancels_pending_short() {
        let mut t = PressTracker::new(500, 350);
        t.set_triggers(0, trigs(&["short", "double"]));
        t.down(0, 0);
        assert!(t.up(0, 100).is_empty());
        t.down(0, 200);
        assert_eq!(t.up(0, 300), vec![(0, PressType::Double)]);
        assert!(t.poll(1000).is_empty(), "sin short residual tras el double");
    }

    #[test]
    fn tracker_triple_counts_three_taps() {
        let mut t = PressTracker::new(500, 350);
        t.set_triggers(0, trigs(&["short", "double", "triple"]));
        for (d, u) in [(0u64, 80u64), (150, 230), (300, 380)] {
            t.down(0, d);
            let out = t.up(0, u);
            if u < 380 {
                assert!(out.is_empty(), "toques 1-2 difieren la resolución");
            } else {
                assert_eq!(out, vec![(0, PressType::Triple)]);
            }
        }
        // Dos toques y espera → double (no short).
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
        // touch-end también se emite tras un long (como el driver HW).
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
                { "sin": "campos" }
            ]
        });
        let update = decode_keys_payload(&payload).expect("decode ok");
        assert_eq!(update.page_id.as_deref(), Some("p1"));
        assert_eq!(update.profile_id.as_deref(), Some("pr1"));
        assert_eq!(update.keys.len(), 2, "solo la válida y el tombstone sobreviven");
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
        // Guardada visible en la secundaria: se conserva.
        assert_eq!(clamp_origin(Some((2000.0, 100.0)), 400.0, 300.0, &displays), (2000.0, 100.0));
        // Guardada fuera de todo display: esquina inferior-derecha primaria.
        assert_eq!(clamp_origin(Some((9000.0, 9000.0)), 400.0, 300.0, &displays), (1504.0, 764.0));
        // Sin guardada: fallback primaria.
        assert_eq!(clamp_origin(None, 400.0, 300.0, &displays), (1504.0, 764.0));
        // Pegada al borde derecho de la primaria: no queda fuera de pantalla.
        let (x, y) = clamp_origin(Some((1910.0, 10.0)), 400.0, 300.0, &displays);
        assert!(x <= 1920.0 - 40.0 && y >= 0.0);
        // Sin displays (headless): primaria sintética 1280×800 → su esquina.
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
        let first = load_config(&path); // no existe: genera
        save_config(&path, &first);
        let second = load_config(&path);
        assert_eq!(first.device_id, second.device_id, "mismo deviceId tras reinicio");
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
    fn linux_region_covers_grab_and_cells_only() {
        let cells = linux_input_cells(5, 3, 408.0);
        assert_eq!(cells.len(), 1 + 15);
        assert_eq!(cells[0], (0.0, 0.0, 408.0, GRAB_H_PX));
        assert_eq!(cells[1].0, PAD_PX);
    }
}
