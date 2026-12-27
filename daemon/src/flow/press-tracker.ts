/**
 * press-tracker.ts — Shared down/up → short/long/double logic.
 *
 * Extracted from the StreamDeck HW driver (`hw-driver/streamdeck-driver.ts`) to
 * reuse it in the keypad-manager (external numpad/macropad keys):
 * same semantics without depending on Elgato HW.
 *
 * Rules (identical to the original driver):
 * - On release before the `longMs` threshold → `short`, unless the key
 *   distinguishes `double`: then the short is delayed by `doubleGapMs` in case
 *   the second press comes.
 * - Two `up`s with gap ≤ `doubleGapMs` (and the key with a `double` trigger) →
 *   `double` (cancels the first one's pending short).
 * - If the key is still held when `longMs` is reached → `long` (the later `up`
 *   fires nothing else).
 *
 * The tracker owns the timers (injectable for tests); the caller decides
 * `hasDouble` per key and receives each firing via `onFire`.
 */

export type PressOutcome = 'short' | 'long' | 'double' | 'triple';

export interface PressTrackerOptions {
  /** Long-press threshold in ms (default 500). */
  longMs?: number;
  /** Double-press window in ms (default 350). */
  doubleGapMs?: number;
  /** Injectable clock (tests). */
  now?: () => number;
  /** Injectable scheduler (tests with fake clocks). */
  schedule?: (fn: () => void, ms: number) => unknown;
  /** Scheduler canceller. */
  clearScheduled?: (t: unknown) => void;
  /**
   * Extended version with triple (item 232, encoder press): if it
   * returns true for a key, short taps are counted (1→short,
   * 2→double, 3→triple) waiting `doubleGapMs` between tap and tap. Without
   * this option (or returning false) the behavior is the historic
   * short/long/double, untouched for keys and keypads.
   */
  hasTriple?: (key: K) => boolean;
}

export class PressTracker<K extends string | number = number> {
  private downAt = new Map<K, number>();
  private longTimers = new Map<K, unknown>();
  private longFired = new Set<K>();
  private pendingShort = new Map<K, unknown>();
  private lastUpAt = new Map<K, number>();
  /** Short taps accumulated in triple mode (only if hasTriple). */
  private tapCount = new Map<K, number>();

  longMs: number;
  doubleGapMs: number;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly clearScheduled: (t: unknown) => void;
  private readonly onFire: (key: K, type: PressOutcome) => void;
  private readonly hasDouble: (key: K) => boolean;
  private readonly hasTriple: (key: K) => boolean;

  constructor(
    fire: (key: K, type: PressOutcome) => void,
    hasDouble: (key: K) => boolean,
    opts?: PressTrackerOptions,
  ) {
    this.onFire = fire;
    this.hasDouble = hasDouble;
    this.hasTriple = opts?.hasTriple ?? (() => false);
    this.longMs = opts?.longMs ?? 500;
    this.doubleGapMs = opts?.doubleGapMs ?? 350;
    this.now = opts?.now ?? Date.now;
    const rawSchedule = opts?.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    this.schedule = (fn, ms) => {
      const t = rawSchedule(fn, ms);
      try {
        if (t && typeof (t as any).unref === 'function') (t as any).unref();
      } catch { /* noop */ }
      return t;
    };
    this.clearScheduled = opts?.clearScheduled ?? ((t: unknown) => clearTimeout(t as any));
  }

  /** Key pressed: cancels a pending short and arms the long. */
  down(key: K): void {
    this.downAt.set(key, this.now());
    this.longFired.delete(key);
    const pending = this.pendingShort.get(key);
    if (pending !== undefined) {
      try { this.clearScheduled(pending); } catch { /* noop */ }
      this.pendingShort.delete(key);
    }
    const ms = this.longMs;
    const timer = this.schedule(() => {
      this.longTimers.delete(key);
      if (this.downAt.get(key) === undefined) return; // already released
      this.longFired.add(key);
      this.onFire(key, 'long');
    }, ms);
    this.longTimers.set(key, timer);
  }

  /** Key released: resolves short/double/nothing according to state. */
  up(key: K): void {
    const timer = this.longTimers.get(key);
    if (timer !== undefined) {
      try { this.clearScheduled(timer); } catch { /* noop */ }
      this.longTimers.delete(key);
    }
    this.downAt.delete(key);
    if (this.longFired.has(key)) {
      this.longFired.delete(key);
      this.tapCount.delete(key); // the long consumes the accumulated short taps
      return; // the long already fired when the threshold was reached
    }
    const now = this.now();
    const lastUp = this.lastUpAt.get(key) ?? 0;
    this.lastUpAt.set(key, now);
    // Triple mode (item 232): counts taps and defers resolution in
    // web engine style (useKeyEngine): 1 tap → short, 2 → double,
    // 3 → triple, waiting `doubleGapMs` after the last tap. Only
    // enters if hasTriple(key); without it, the historic logic below.
    if (this.hasTriple(key)) {
      const prevPending = this.pendingShort.get(key);
      const chained = prevPending !== undefined || (this.tapCount.get(key) ?? 0) > 0;
      const count = Math.min(3, (chained && now - lastUp <= this.doubleGapMs ? (this.tapCount.get(key) ?? 0) : 0) + 1);
      this.tapCount.set(key, count);
      if (prevPending !== undefined) {
        try { this.clearScheduled(prevPending); } catch { /* noop */ }
        this.pendingShort.delete(key);
      }
      if (count >= 3) {
        this.tapCount.delete(key);
        this.onFire(key, 'triple');
        return;
      }
      const t = this.schedule(() => {
        this.pendingShort.delete(key);
        const n = this.tapCount.get(key) ?? 1;
        this.tapCount.delete(key);
        this.onFire(key, n >= 2 ? 'double' : 'short');
      }, this.doubleGapMs);
      this.pendingShort.set(key, t);
      return;
    }
    if (now - lastUp <= this.doubleGapMs && this.hasDouble(key)) {
      const pending = this.pendingShort.get(key);
      if (pending !== undefined) {
        try { this.clearScheduled(pending); } catch { /* noop */ }
        this.pendingShort.delete(key);
      }
      this.onFire(key, 'double');
      return;
    }
    if (this.hasDouble(key)) {
      const t = this.schedule(() => {
        this.pendingShort.delete(key);
        this.onFire(key, 'short');
      }, this.doubleGapMs);
      this.pendingShort.set(key, t);
      return;
    }
    this.onFire(key, 'short');
  }

  /** Are there pending timers for this key? (tests/diagnostics only). */
  hasPending(key: K): boolean {
    return this.longTimers.has(key) || this.pendingShort.has(key);
  }

  /** Clears all state (device disconnect). */
  reset(): void {
    for (const t of [...this.longTimers.values(), ...this.pendingShort.values()]) {
      try { this.clearScheduled(t); } catch { /* noop */ }
    }
    this.longTimers.clear();
    this.pendingShort.clear();
    this.downAt.clear();
    this.longFired.clear();
    this.tapCount.clear();
    this.lastUpAt.clear();
  }
}
