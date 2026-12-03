/**
 * press-tracker.test.ts — Temporizado compartido down/up → short/long/double.
 *
 * Misma semántica que el driver StreamDeck original (ver streamdeck-driver):
 * long al cumplirse el umbral, double con gap corto, short retrasado solo
 * cuando la tecla distingue double. Reloj y timers inyectados (determinista).
 */
import { describe, it, expect } from 'bun:test';
import { PressTracker, type PressOutcome } from '../flow/press-tracker';

function makeClock() {
  let t = 1_000_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const fired: Array<{ key: string; type: PressOutcome }> = [];
  const clock = {
    now: () => t,
    schedule: (fn: () => void, ms: number): unknown => {
      seq += 1;
      timers.set(seq, { at: t + ms, fn });
      return seq;
    },
    clearScheduled: (h: unknown) => {
      timers.delete(h as number);
    },
    advance: (ms: number) => {
      t += ms;
      const due = [...timers.entries()]
        .filter(([, x]) => x.at <= t)
        .sort((a, b) => a[1].at - b[1].at);
      for (const [k, x] of due) {
        timers.delete(k);
        x.fn();
      }
    },
    pending: () => timers.size,
    fired,
  };
  return clock;
}

function makeTracker(doubleKeys: Set<string> = new Set(), opts?: { longMs?: number; doubleGapMs?: number }) {
  const clock = makeClock();
  const tracker = new PressTracker<string>(
    (key, type) => {
      clock.fired.push({ key, type });
    },
    (key) => doubleKeys.has(key),
    { now: clock.now, schedule: clock.schedule, clearScheduled: clock.clearScheduled, ...opts },
  );
  return { tracker, clock };
}

describe('PressTracker', () => {
  it('short inmediato cuando la tecla no distingue double', () => {
    const { tracker, clock } = makeTracker();
    tracker.down('a');
    clock.advance(100);
    tracker.up('a');
    expect(clock.fired).toEqual([{ key: 'a', type: 'short' }]);
    expect(clock.pending()).toBe(0);
  });

  it('long cuando sigue pulsada al cumplirse el umbral (el up no repite)', () => {
    const { tracker, clock } = makeTracker();
    tracker.down('a');
    clock.advance(500);
    expect(clock.fired).toEqual([{ key: 'a', type: 'long' }]);
    tracker.up('a');
    expect(clock.fired).toHaveLength(1);
  });

  it('up antes del umbral no dispara long', () => {
    const { tracker, clock } = makeTracker();
    tracker.down('a');
    clock.advance(499);
    tracker.up('a');
    clock.advance(1000);
    expect(clock.fired).toEqual([{ key: 'a', type: 'short' }]);
  });

  it('double con gap corto cancela el short pendiente de la primera', () => {
    const { tracker, clock } = makeTracker(new Set(['a']));
    tracker.down('a');
    tracker.up('a'); // arma short retrasado
    expect(clock.fired).toEqual([]);
    clock.advance(100);
    tracker.down('a'); // segunda: cancela el pendiente
    tracker.up('a');
    expect(clock.fired).toEqual([{ key: 'a', type: 'double' }]);
  });

  it('dos pulsaciones separadas son dos shorts', () => {
    const { tracker, clock } = makeTracker(new Set(['a']));
    tracker.down('a');
    tracker.up('a');
    clock.advance(350); // se cumple el retraso → short de la primera
    expect(clock.fired).toEqual([{ key: 'a', type: 'short' }]);
    clock.advance(100); // gap desde el último up > 350
    tracker.down('a');
    tracker.up('a');
    clock.advance(350);
    expect(clock.fired).toEqual([
      { key: 'a', type: 'short' },
      { key: 'a', type: 'short' },
    ]);
  });

  it('teclas independientes no se mezclan', () => {
    const { tracker, clock } = makeTracker(new Set(['b']));
    tracker.down('a');
    tracker.down('b');
    tracker.up('a');
    expect(clock.fired).toEqual([{ key: 'a', type: 'short' }]);
    tracker.up('b');
    clock.advance(400);
    expect(clock.fired).toEqual([
      { key: 'a', type: 'short' },
      { key: 'b', type: 'short' },
    ]);
  });

  it('umbrales configurables', () => {
    const { tracker, clock } = makeTracker(new Set(), { longMs: 200, doubleGapMs: 100 });
    tracker.down('a');
    clock.advance(200);
    expect(clock.fired).toEqual([{ key: 'a', type: 'long' }]);
  });

  it('reset limpia timers y estado', () => {
    const { tracker, clock } = makeTracker(new Set(['a']));
    tracker.down('a');
    tracker.up('a');
    expect(clock.pending()).toBeGreaterThan(0);
    tracker.reset();
    expect(clock.pending()).toBe(0);
    clock.advance(1000);
    expect(clock.fired).toEqual([]);
  });
});
