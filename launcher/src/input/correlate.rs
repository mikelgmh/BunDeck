//! Correlación Raw Input + hook `WH_KEYBOARD_LL` (Windows).
//!
//! En Windows la atribución por dispositivo viene de Raw Input (`hDevice`,
//! funciona en segundo plano con `RIDEV_INPUTSINK`) pero Raw Input no puede
//! tragar teclas. El que traga es el hook global `WH_KEYBOARD_LL`, que no
//! dice de qué dispositivo vino la tecla. La correlación une ambos flujos:
//!
//! - Cada evento Raw Input guarda `(vk, extended, down, tick, dev)`.
//! - Cuando el hook ve una tecla, busca candidatos Raw recientes con el mismo
//!   `(vk, extended, down)` dentro de la ventana: hook hasta +50 ms después
//!   del Raw, con una pequeña tolerancia si el Raw es posterior al hook
//!   (ver `CORR_EARLY_MS`).
//! - Exactamente 1 candidato → se traga y se atribuye a su `dev`.
//! - 0 o >1 candidatos → **se deja pasar y se registra en stderr**; jamás se
//!   traga a ciegas (un falso positivo bloquearía teclas del usuario en otra
//!   app).
//!
//! Este módulo es lógica pura (testeable en los 3 SO); el cableado Win32 vive
//! en `backend_windows`.

use std::collections::VecDeque;

/// Ventana de correlación en ms (contrato): el hook puede llegar hasta esto
/// DESPUÉS del Raw.
pub const CORR_WINDOW_MS: u64 = 50;

/// Tolerancia en ms para Raw "del futuro": el tick Raw se estampa al procesar
/// `WM_INPUT` en el hilo raw (`GetTickCount64` en `handle_wm_input`), mientras
/// que el tick del hook es el tiempo del evento (`KBDLLHOOKSTRUCT.time`). El
/// Raw siempre es ≥ evento por el retardo de entrega/procesado, así que sin
/// esta tolerancia la correlación solo acertaba si ambos caían en el mismo
/// ms: un tap rápido (un único down) se perdía en silencio y solo un hold
/// (auto-repetición = N ensayos) acababa bindeando. 15 ms cubre el jitter de
/// planificación sin acercarse al riesgo de ambigüedad (dos pulsaciones
/// físicas distintas con mismo vk siguen dando >1 candidato → Pass).
pub const CORR_EARLY_MS: u64 = 15;

/// Capacidad del anillo de eventos Raw recientes.
pub const RING_CAP: usize = 512;

/// Ventana de reintento diferido en ms: un hook sin Raw coincidente no se
/// descarta de inmediato (un tap —down+up en <10 ms— puede procesarse en el
/// hilo main antes de que el `WM_INPUT` llegue al hilo raw por cola o
/// planificación, más allá de `CORR_EARLY_MS`). Se re-evalúa cuando llega
/// Raw nuevo y caduca pasado este plazo. 40 ms cubre el jitter de entrega
/// sin acercarse al riesgo de atribuir pulsaciones distintas (el anillo
/// solo correlaciona mismo vk/extended/down dentro de +50 ms).
pub const PENDING_RETRY_MS: u64 = 40;

/// Tope de hooks pendientes de reintento (anti-bucle ante ráfagas).
pub const PENDING_CAP: usize = 32;

/// Hook pendiente de re-correlación: llegó antes que su Raw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingHook {
    pub hook: HookKey,
    /// `GetTickCount64` al procesar el hook (mismo reloj que `RawKey.tick`).
    pub first_tick: u64,
}

/// Cola de hooks pendientes de reintento diferido (lógica pura, testeable
/// en los 3 SO; el cableado Win32 vive en `backend_windows`).
#[derive(Debug, Default)]
pub struct PendingQueue {
    inner: VecDeque<PendingHook>,
}

impl PendingQueue {
    pub fn new() -> Self {
        Self {
            inner: VecDeque::new(),
        }
    }

    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.inner.len()
    }

    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    /// Encola un hook sin Raw para re-evaluarlo al llegar Raw nuevo.
    /// Solo para "sin raw coincidente": la ambigüedad (varios raw) no se
    /// resuelve con más espera y se descarta en el acto.
    pub fn push(&mut self, hook: HookKey, now: u64) {
        if self.inner.len() >= PENDING_CAP {
            self.inner.pop_front();
        }
        self.inner.push_back(PendingHook {
            hook,
            first_tick: now,
        });
    }

    /// Re-evalúa los pendientes contra el anillo actual. Devuelve los que
    /// ahora correlacionan `(hook, dev)`; expulsa caducados
    /// (`now - first_tick > PENDING_RETRY_MS`) y ambiguos.
    ///
    /// A diferencia de [`correlate`], la ventana aquí NO compara contra
    /// `hook.tick` (tiempo del evento, anterior a ambos procesados) sino
    /// contra `first_tick` (cuando se procesó el hook): el Raw se estampa al
    /// procesar `WM_INPUT`, así que `raw.tick - first_tick` mide el retardo
    /// de entrega entre hilos (0..40 ms típico cuando el hook ganó la
    /// carrera). Sin esto el reintento re-evaluaría la misma ventana
    /// `hook±50/−15 ms` y no rescataría nada más allá de `CORR_EARLY_MS`.
    pub fn resolve(&mut self, ring: &RawRing, now: u64) -> Vec<(HookKey, String)> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < self.inner.len() {
            let expired = signed_dist(now, self.inner[i].first_tick) > PENDING_RETRY_MS as i64;
            if expired {
                self.inner.remove(i);
                continue;
            }
            let hook = &self.inner[i].hook;
            let first = self.inner[i].first_tick;
            let mut count = 0;
            let mut best: Option<&RawKey> = None;
            for r in ring.iter() {
                if r.vk != hook.vk || r.extended != hook.extended || r.down != hook.down {
                    continue;
                }
                // El Raw se procesa después que el hook (ganó la carrera):
                // 0..+40 ms tras el proceso del hook. Se toleran −5 ms por
                // si el Raw se estampó justo antes del proceso del hook
                // (llegó entre el correlate y el push a pendientes).
                let d = signed_dist(r.tick, first);
                if d < -5 || d > PENDING_RETRY_MS as i64 {
                    continue;
                }
                count += 1;
                best = Some(r);
            }
            match (count, best) {
                (1, Some(r)) => {
                    let dev = r.dev.clone();
                    let p = self.inner.remove(i).expect("índice válido");
                    out.push((p.hook, dev));
                }
                (0, _) => {
                    i += 1; // sigue esperando Raw (hasta caducar)
                }
                _ => {
                    // Más espera solo añade candidatos: jamás atribuir.
                    self.inner.remove(i);
                }
            }
        }
        out
    }
}

/// Evento de teclado visto por Raw Input (con atribución).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawKey {
    pub vk: u16,
    /// Scancode set-1 (MakeCode). Se conserva para la decisión de tragado
    /// selectivo (HID via `scancode_to_canonical`); la correlación sigue
    /// siendo por (vk, extended, down) con ventana +50/−15 ms.
    pub scancode: u8,
    pub extended: bool,
    pub down: bool,
    /// Tick de `GetTickCount64` (ms desde arranque).
    pub tick: u64,
    /// Id de dispositivo (`stable_id`).
    pub dev: String,
}

/// Evento visto por el hook `WH_KEYBOARD_LL` (sin atribución).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HookKey {
    pub vk: u16,
    /// Scancode set-1 (`KBDLLHOOKSTRUCT.scanCode`, byte bajo). El hook decide
    /// el HID por aquí (fallback a VK si el scancode es desconocido).
    pub scancode: u8,
    pub extended: bool,
    pub down: bool,
    /// Campo `time` de `KBDLLHOOKSTRUCT` (tick de 32 bits del mismo reloj).
    pub tick: u64,
}

/// Veredicto del hook: tragar (con dispositivo atribuido) o dejar pasar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Swallow { dev: String },
    Pass { reason: &'static str },
}

/// Distancia con signo en ms entre dos ticks (aritmética con wrap: el tick
/// del hook es de 32 bits y da la vuelta cada ~49 días). Positiva = hook
/// posterior al Raw (caso normal); negativa pequeña = Raw estampado al
/// procesar, ligeramente posterior al tiempo del evento del hook (ver
/// `CORR_EARLY_MS`). Válida mientras el |delta| real sea < 2^31 ms.
fn signed_dist(a: u64, b: u64) -> i64 {
    (a as u32).wrapping_sub(b as u32) as i32 as i64
}

/// Distancia en ms entre dos ticks con aritmética con wrap (el tick del hook
/// es de 32 bits y da la vuelta cada ~49 días).
fn tick_dist(a: u64, b: u64) -> u64 {
    // Compara en 32 bits (el reloj real del hook) con resta con wrap.
    let d = (a as u32).wrapping_sub(b as u32);
    // Distancia circular mínima… pero solo aceptamos pasado reciente: el hook
    // siempre llega DESPUÉS del raw, así que medimos hook - raw en [0, ventana].
    if d <= (u32::MAX / 2) {
        d as u64
    } else {
        u64::MAX // raw "del futuro": no correlaciona
    }
}

/// Correlaciona un evento del hook con el anillo de eventos Raw recientes.
pub fn correlate(ring: &VecDeque<RawKey>, hook: &HookKey) -> Verdict {
    let mut best: Option<&RawKey> = None;
    let mut count = 0;
    for r in ring.iter() {
        if r.vk != hook.vk || r.extended != hook.extended || r.down != hook.down {
            continue;
        }
        // Ventana asimétrica: hook hasta +50 ms tras el Raw, Raw hasta +15 ms
        // tras el hook (retardo de procesado del hilo raw, no reordenación).
        let d = signed_dist(hook.tick, r.tick);
        if d < -(CORR_EARLY_MS as i64) || d > CORR_WINDOW_MS as i64 {
            continue;
        }
        count += 1;
        best = Some(r);
    }
    match (count, best) {
        (1, Some(r)) => Verdict::Swallow { dev: r.dev.clone() },
        (0, _) => Verdict::Pass {
            reason: "sin raw coincidente",
        },
        _ => Verdict::Pass {
            reason: "ambiguo: varios raw coinciden",
        },
    }
}

/// Anillo de eventos Raw con poda por antigüedad.
#[derive(Debug, Default)]
pub struct RawRing {
    inner: VecDeque<RawKey>,
}

impl RawRing {
    pub fn new() -> Self {
        Self {
            inner: VecDeque::with_capacity(RING_CAP),
        }
    }

    pub fn push(&mut self, ev: RawKey) {
        let tick = ev.tick;
        if self.inner.len() >= RING_CAP {
            self.inner.pop_front();
        }
        self.inner.push_back(ev);
        self.prune(tick);
    }

    /// Expulsa eventos con más de `2 * ventana` de antigüedad respecto a `now`.
    pub fn prune(&mut self, now: u64) {
        while let Some(front) = self.inner.front() {
            if tick_dist(now, front.tick) > 2 * CORR_WINDOW_MS {
                self.inner.pop_front();
            } else {
                break;
            }
        }
    }

    pub fn correlate(&self, hook: &HookKey) -> Verdict {
        correlate(&self.inner, hook)
    }

    /// Iterador sobre los eventos Raw recientes (para el reintento diferido,
    /// que compara contra el tiempo de proceso del hook en vez de contra el
    /// tiempo del evento).
    pub fn iter(&self) -> impl Iterator<Item = &RawKey> {
        self.inner.iter()
    }

    /// Nº de eventos Raw recientes (≤100 ms). Solo diagnóstico: permite
    /// distinguir en el log "sin raw coincidente" con anillo vacío (el Raw
    /// no llega: mapeo/entrega) de anillo con eventos (desajuste de flags).
    pub fn len(&self) -> usize {
        self.inner.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(vk: u16, down: bool, tick: u64, dev: &str) -> RawKey {
        RawKey {
            vk,
            scancode: 0,
            extended: false,
            down,
            tick,
            dev: dev.into(),
        }
    }

    fn hook(vk: u16, down: bool, tick: u64) -> HookKey {
        HookKey {
            vk,
            scancode: 0,
            extended: false,
            down,
            tick,
        }
    }

    fn ring(evs: Vec<RawKey>) -> VecDeque<RawKey> {
        evs.into_iter().collect()
    }

    #[test]
    fn exact_match_swallows_with_device() {
        let r = ring(vec![raw(0x61, true, 1000, "devA")]);
        assert_eq!(
            correlate(&r, &hook(0x61, true, 1020)),
            Verdict::Swallow { dev: "devA".into() }
        );
    }

    #[test]
    fn no_raw_passes() {
        let r = ring(vec![]);
        assert_eq!(
            correlate(&r, &hook(0x61, true, 1020)),
            Verdict::Pass {
                reason: "sin raw coincidente"
            }
        );
    }

    #[test]
    fn ambiguity_never_swallows() {
        // Dos numpads idénticos pulsados a la vez: imposible atribuir.
        let r = ring(vec![
            raw(0x61, true, 1000, "devA"),
            raw(0x61, true, 1010, "devB"),
        ]);
        assert!(matches!(
            correlate(&r, &hook(0x61, true, 1020)),
            Verdict::Pass { .. }
        ));
    }

    #[test]
    fn down_up_mismatch_passes() {
        let r = ring(vec![raw(0x61, true, 1000, "devA")]);
        assert!(matches!(
            correlate(&r, &hook(0x61, false, 1020)),
            Verdict::Pass { .. }
        ));
    }

    #[test]
    fn outside_window_passes() {
        let r = ring(vec![raw(0x61, true, 1000, "devA")]);
        // +51 ms: fuera de la ventana de ±50 ms.
        assert!(matches!(
            correlate(&r, &hook(0x61, true, 1051)),
            Verdict::Pass { .. }
        ));
        // En el borde (+50 ms) sí correlaciona.
        assert!(matches!(
            correlate(&r, &hook(0x61, true, 1050)),
            Verdict::Swallow { .. }
        ));
    }

    #[test]
    fn extended_flag_splits_enter() {
        let r = ring(vec![raw(0x0D, true, 1000, "devA")]);
        let mut h = hook(0x0D, true, 1020);
        h.extended = true; // hook dice NumpadEnter, raw dice Enter
        assert!(matches!(correlate(&r, &h), Verdict::Pass { .. }));
        let mut raw_ext = raw(0x0D, true, 1000, "devA");
        raw_ext.extended = true;
        let r2 = ring(vec![raw_ext]);
        assert_eq!(
            correlate(&r2, &h),
            Verdict::Swallow { dev: "devA".into() }
        );
    }

    #[test]
    fn future_raw_does_not_correlate() {
        // Raw posterior al hook (reordenación): no vale.
        let r = ring(vec![raw(0x61, true, 2000, "devA")]);
        assert!(matches!(
            correlate(&r, &hook(0x61, true, 1020)),
            Verdict::Pass { .. }
        ));
    }

    #[test]
    fn slightly_future_raw_still_correlates() {
        // El tick Raw se estampa al procesar WM_INPUT (posterior al tiempo del
        // evento del hook): hasta +15 ms sigue correlacionando. Sin esto, un
        // tap (un único down) se pierde si el procesado cruza de ms.
        let r = ring(vec![raw(0x61, true, 1021, "devA")]);
        assert_eq!(
            correlate(&r, &hook(0x61, true, 1020)),
            Verdict::Swallow { dev: "devA".into() }
        );
        let r = ring(vec![raw(0x61, true, 1035, "devA")]);
        assert_eq!(
            correlate(&r, &hook(0x61, true, 1020)),
            Verdict::Swallow { dev: "devA".into() }
        );
        // +16 ms: fuera de la tolerancia.
        let r = ring(vec![raw(0x61, true, 1036, "devA")]);
        assert!(matches!(
            correlate(&r, &hook(0x61, true, 1020)),
            Verdict::Pass { .. }
        ));
    }

    #[test]
    fn ring_prunes_old_events() {
        let mut rr = RawRing::new();
        rr.push(raw(0x61, true, 1000, "devA"));
        rr.push(raw(0x61, true, 5000, "devB"));
        assert_eq!(rr.len(), 1);
        assert_eq!(
            rr.correlate(&hook(0x61, true, 5020)),
            Verdict::Swallow { dev: "devB".into() }
        );
    }

    #[test]
    fn scancode_does_not_affect_correlation() {
        // La correlación sigue siendo (vk, extended, down) ±50 ms: el
        // scancode solo alimenta la decisión HID posterior.
        let mut r = raw(0x61, true, 1000, "devA");
        r.scancode = 0x4F; // Numpad1
        let ring = ring(vec![r]);
        let mut h = hook(0x61, true, 1020);
        h.scancode = 0x00; // distinto scancode, mismo vk → correlaciona igual
        assert_eq!(
            correlate(&ring, &h),
            Verdict::Swallow { dev: "devA".into() }
        );
    }

    #[test]
    fn pending_retry_resolves_hook_before_raw() {
        // Tap rápido: el hook se procesa antes de que llegue el WM_INPUT.
        // Sin reintento se perdía en Pass mudo (con swallow=true el Raw no
        // emite y el wizard no bindeaba); con la cola pendiente el Raw
        // tardío (dentro de PENDING_RETRY_MS) lo rescata.
        use super::PendingQueue;
        let mut ring = RawRing::new();
        let h = hook(0x61, true, 1020);
        assert!(matches!(
            ring.correlate(&h),
            Verdict::Pass { .. }
        ));
        let mut q = PendingQueue::new();
        q.push(h.clone(), 1020);
        // El Raw llega 25 ms después (más allá de CORR_EARLY_MS=15).
        ring.push(raw(0x61, true, 1045, "devA"));
        let resolved = q.resolve(&ring, 1045);
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].1, "devA");
        assert!(q.is_empty());
    }

    #[test]
    fn pending_retry_expires_and_drops_ambiguity() {
        use super::PendingQueue;
        // Caducidad: Raw demasiado tardío ya no atribuye.
        let mut ring = RawRing::new();
        let mut q = PendingQueue::new();
        q.push(hook(0x61, true, 1000), 1000);
        ring.push(raw(0x61, true, 2000, "devA"));
        assert!(q.resolve(&ring, 2000).is_empty());
        assert!(q.is_empty());
        // Ambigüedad: dos raws coincidentes jamás se atribuyen, ni esperando.
        let mut ring2 = RawRing::new();
        ring2.push(raw(0x61, true, 1021, "devA"));
        ring2.push(raw(0x61, true, 1025, "devB"));
        let mut q2 = PendingQueue::new();
        q2.push(hook(0x61, true, 1020), 1020);
        assert!(q2.resolve(&ring2, 1025).is_empty());
        assert!(q2.is_empty());
    }
}
