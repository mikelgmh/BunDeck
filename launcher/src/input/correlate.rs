//! Raw Input + `WH_KEYBOARD_LL` hook correlation (Windows).
//!
//! On Windows per-device attribution comes from Raw Input (`hDevice`,
//! works in the background with `RIDEV_INPUTSINK`) but Raw Input cannot
//! swallow keys. The global `WH_KEYBOARD_LL` hook swallows, and it does
//! not say which device the key came from. Correlation joins both streams:
//!
//! - Each Raw Input event stores `(vk, extended, down, tick, dev)`.
//! - When the hook sees a key, it looks for recent Raw candidates with the same
//!   `(vk, extended, down)` inside the window: hook up to +50 ms after
//!   the Raw, with a small tolerance for a Raw that lands after the hook
//!   (see `CORR_EARLY_MS`).
//! - Exactly 1 candidate → swallow and attribute to its `dev`.
//! - 0 or >1 candidates → **pass and log to stderr**; never
//!   swallow blindly (a false positive would block the user's keys in another
//!   app).
//!
//! This module is pure logic (testable on all 3 OSes); the Win32 wiring lives
//! in `backend_windows`.

use std::collections::VecDeque;

/// Correlation window in ms (contract): the hook may arrive up to this
/// long AFTER the Raw.
pub const CORR_WINDOW_MS: u64 = 50;

/// Tolerance in ms for a "future" Raw: the Raw tick is stamped when processing
/// `WM_INPUT` on the raw thread (`GetTickCount64` in `handle_wm_input`), while
/// the hook tick is the event time (`KBDLLHOOKSTRUCT.time`). The
/// Raw is always ≥ event due to delivery/processing delay, so without
/// this tolerance correlation only matched when both landed in the same
/// ms: a quick tap (a single down) was silently lost and only a hold
/// (auto-repeat = N tries) ended up binding. 15 ms covers scheduling
/// jitter without approaching ambiguity risk (two distinct physical
/// presses with the same vk still yield >1 candidate → Pass).
pub const CORR_EARLY_MS: u64 = 15;

/// Capacity of the recent-Raw-event ring.
pub const RING_CAP: usize = 512;

/// Deferred-retry window in ms: a hook with no matching Raw is not
/// discarded at once (a tap —down+up in <10 ms— may be processed on the
/// main thread before the `WM_INPUT` reaches the raw thread through queueing or
/// scheduling, beyond `CORR_EARLY_MS`). It is re-evaluated when new
/// Raw arrives and expires after this deadline. 40 ms covers delivery
/// jitter without approaching the risk of attributing distinct presses (the ring
/// only correlates same vk/extended/down within +50 ms).
pub const PENDING_RETRY_MS: u64 = 40;

/// Cap on hooks pending retry (anti-loop under bursts).
pub const PENDING_CAP: usize = 32;

/// Hook pending re-correlation: it arrived before its Raw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingHook {
    pub hook: HookKey,
    /// `GetTickCount64` when processing the hook (same clock as `RawKey.tick`).
    pub first_tick: u64,
}

/// Queue of hooks pending deferred retry (pure logic, testable
/// on all 3 OSes; the Win32 wiring lives in `backend_windows`).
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

    /// Enqueues a Raw-less hook to re-evaluate it when new Raw arrives.
    /// Only for "sin raw coincidente": ambiguity (several raws) is not
    /// resolved by waiting longer and is discarded at once.
    pub fn push(&mut self, hook: HookKey, now: u64) {
        if self.inner.len() >= PENDING_CAP {
            self.inner.pop_front();
        }
        self.inner.push_back(PendingHook {
            hook,
            first_tick: now,
        });
    }

    /// Re-evaluates the pending hooks against the current ring. Returns those that
    /// now correlate `(hook, dev)`; drops expired ones
    /// (`now - first_tick > PENDING_RETRY_MS`) and ambiguous ones.
    ///
    /// Unlike [`correlate`], the window here does NOT compare against
    /// `hook.tick` (event time, before both were processed) but
    /// against `first_tick` (when the hook was processed): the Raw is stamped when
    /// processing `WM_INPUT`, so `raw.tick - first_tick` measures the
    /// cross-thread delivery delay (0..40 ms typical when the hook won the
    /// race). Without this the retry would re-evaluate the same
    /// `hook±50/−15 ms` window and rescue nothing beyond `CORR_EARLY_MS`.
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
                // The Raw is processed after the hook (it won the race):
                // 0..+40 ms after hook processing. −5 ms is tolerated in case
                // the Raw was stamped just before hook processing
                // (it arrived between correlate and the pending push).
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
                    i += 1; // still waiting for its Raw (until expiry)
                }
                _ => {
                    // More waiting only adds candidates: never attribute.
                    self.inner.remove(i);
                }
            }
        }
        out
    }
}

/// Keyboard event seen by Raw Input (attributed).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawKey {
    pub vk: u16,
    /// Set-1 scancode (MakeCode). Kept for the selective-swallow decision
    /// (HID via `scancode_to_canonical`); correlation stays
    /// by (vk, extended, down) with a +50/−15 ms window.
    pub scancode: u8,
    pub extended: bool,
    pub down: bool,
    /// `GetTickCount64` tick (ms since boot).
    pub tick: u64,
    /// Device id (`stable_id`).
    pub dev: String,
}

/// Event seen by the `WH_KEYBOARD_LL` hook (unattributed).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HookKey {
    pub vk: u16,
    /// Set-1 scancode (`KBDLLHOOKSTRUCT.scanCode`, low byte). The hook decides
    /// the HID here (VK fallback when the scancode is unknown).
    pub scancode: u8,
    pub extended: bool,
    pub down: bool,
    /// `time` field of `KBDLLHOOKSTRUCT` (32-bit tick of the same clock).
    pub tick: u64,
}

/// Hook verdict: swallow (with attributed device) or pass.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Swallow { dev: String },
    Pass { reason: &'static str },
}

/// Signed distance in ms between two ticks (wrap arithmetic: the hook
/// tick is 32-bit and wraps every ~49 days). Positive = hook
/// after the Raw (normal case); small negative = Raw stamped when
/// processing, slightly after the hook event time (see
/// `CORR_EARLY_MS`). Valid while the real |delta| is < 2^31 ms.
fn signed_dist(a: u64, b: u64) -> i64 {
    (a as u32).wrapping_sub(b as u32) as i32 as i64
}

/// Distance in ms between two ticks with wrap arithmetic (the hook tick
/// is 32-bit and wraps every ~49 days).
fn tick_dist(a: u64, b: u64) -> u64 {
    // Compare in 32 bits (the hook's real clock) with wrap subtraction.
    let d = (a as u32).wrapping_sub(b as u32);
    // Minimal circular distance… but only recent past is accepted: the hook
    // always arrives AFTER the raw, so measure hook - raw in [0, window].
    if d <= (u32::MAX / 2) {
        d as u64
    } else {
        u64::MAX // "future" raw: no correlation
    }
}

/// Correlates a hook event with the ring of recent Raw events.
pub fn correlate(ring: &VecDeque<RawKey>, hook: &HookKey) -> Verdict {
    let mut best: Option<&RawKey> = None;
    let mut count = 0;
    for r in ring.iter() {
        if r.vk != hook.vk || r.extended != hook.extended || r.down != hook.down {
            continue;
        }
        // Asymmetric window: hook up to +50 ms after the Raw, Raw up to +15 ms
        // after the hook (raw-thread processing delay, not reordering).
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

/// Raw-event ring with age-based pruning.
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

    /// Drops events older than `2 * window` relative to `now`.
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

    /// Iterator over recent Raw events (for the deferred retry,
    /// which compares against hook processing time instead of
    /// event time).
    pub fn iter(&self) -> impl Iterator<Item = &RawKey> {
        self.inner.iter()
    }

    /// Number of recent Raw events (≤100 ms). Diagnostics only: lets you
    /// distinguish "sin raw coincidente" in the log with an empty ring (the Raw
    /// never arrives: mapping/delivery) from a ring with events (flag mismatch).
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
        // Two identical numpads pressed at once: impossible to attribute.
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
        // +51 ms: outside the ±50 ms window.
        assert!(matches!(
            correlate(&r, &hook(0x61, true, 1051)),
            Verdict::Pass { .. }
        ));
        // At the edge (+50 ms) it does correlate.
        assert!(matches!(
            correlate(&r, &hook(0x61, true, 1050)),
            Verdict::Swallow { .. }
        ));
    }

    #[test]
    fn extended_flag_splits_enter() {
        let r = ring(vec![raw(0x0D, true, 1000, "devA")]);
        let mut h = hook(0x0D, true, 1020);
        h.extended = true; // hook says NumpadEnter, raw says Enter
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
        // Raw after the hook (reordering): does not count.
        let r = ring(vec![raw(0x61, true, 2000, "devA")]);
        assert!(matches!(
            correlate(&r, &hook(0x61, true, 1020)),
            Verdict::Pass { .. }
        ));
    }

    #[test]
    fn slightly_future_raw_still_correlates() {
        // The Raw tick is stamped when processing WM_INPUT (after the hook
        // event time): correlates up to +15 ms. Without this, a
        // tap (a single down) is lost when processing crosses a ms boundary.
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
        // +16 ms: outside the tolerance.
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
        // Correlation stays (vk, extended, down) ±50 ms: the
        // scancode only feeds the later HID decision.
        let mut r = raw(0x61, true, 1000, "devA");
        r.scancode = 0x4F; // Numpad1
        let ring = ring(vec![r]);
        let mut h = hook(0x61, true, 1020);
        h.scancode = 0x00; // different scancode, same vk → still correlates
        assert_eq!(
            correlate(&ring, &h),
            Verdict::Swallow { dev: "devA".into() }
        );
    }

    #[test]
    fn pending_retry_resolves_hook_before_raw() {
        // Fast tap: the hook is processed before the WM_INPUT arrives.
        // Without the retry it was silently lost as Pass (with swallow=true the Raw
        // emits nothing and the wizard did not bind); with the pending queue the late
        // Raw (within PENDING_RETRY_MS) is rescued.
        use super::PendingQueue;
        let mut ring = RawRing::new();
        let h = hook(0x61, true, 1020);
        assert!(matches!(
            ring.correlate(&h),
            Verdict::Pass { .. }
        ));
        let mut q = PendingQueue::new();
        q.push(h.clone(), 1020);
        // The Raw arrives 25 ms later (beyond CORR_EARLY_MS=15).
        ring.push(raw(0x61, true, 1045, "devA"));
        let resolved = q.resolve(&ring, 1045);
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].1, "devA");
        assert!(q.is_empty());
    }

    #[test]
    fn pending_retry_expires_and_drops_ambiguity() {
        use super::PendingQueue;
        // Expiry: a too-late Raw no longer attributes.
        let mut ring = RawRing::new();
        let mut q = PendingQueue::new();
        q.push(hook(0x61, true, 1000), 1000);
        ring.push(raw(0x61, true, 2000, "devA"));
        assert!(q.resolve(&ring, 2000).is_empty());
        assert!(q.is_empty());
        // Ambiguity: two matching raws are never attributed, even waiting.
        let mut ring2 = RawRing::new();
        ring2.push(raw(0x61, true, 1021, "devA"));
        ring2.push(raw(0x61, true, 1025, "devB"));
        let mut q2 = PendingQueue::new();
        q2.push(hook(0x61, true, 1020), 1020);
        assert!(q2.resolve(&ring2, 1025).is_empty());
        assert!(q2.is_empty());
    }
}
