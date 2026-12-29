/**
 * A4 — repeat envolvente again/until del AutomationManager.
 * Reloj falso: `sleep` inyectado avanza el reloj y registra las pausas.
 */
import { describe, it, expect, afterEach } from 'bun:test';
import { AutomationManager } from '../flow/automations';

const flush = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const auto = (over: any) => ({ id: 'a1', name: 'A', enabled: true, trigger: { kind: 'event', event: 'go' }, nodes: [{ kind: 'log', message: 'x' }], created_at: 0, updated_at: 0, ...over });

function makeHarness(opts: {
  onExecute?: (round: number, h: any) => any;
  onSleep?: (ms: number, h: any) => void;
  blockFirst?: boolean;
} = {}) {
  let now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const calls: any[] = [];
  const sleeps: number[] = [];
  const cancelled: string[] = [];
  const vars = new Map<string, any>();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const h: any = { vars };
  const runner: any = {
    execute: async (nodes: any, ctx: any, o: any) => {
      const round = calls.length + 1;
      calls.push({ ctx, opts: o });
      if (opts.blockFirst && round === 1) await gate;
      vars.set('rounds', round);
      if (opts.onExecute) {
        const custom = opts.onExecute(round, h);
        if (custom !== undefined) return custom;
      }
      return { success: true, runId: o?.runId };
    },
    log: () => {},
    emit: () => {},
    listVars: () => [...vars.entries()].map(([name, value]) => ({ name, type: 'num', value })),
    getVar: (name: string) => (vars.has(name) ? { name, type: 'num', value: vars.get(name) } : undefined),
    cancel: (runId: string) => { cancelled.push(runId); return true; },
  };
  h.mgr = new AutomationManager(runner, {
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      if (opts.onSleep) opts.onSleep(ms, h);
      now += ms;
    },
  });
  Object.assign(h, { calls, sleeps, cancelled, release, advance: (ms: number) => { now += ms; } });
  return h;
}

let hs: any[] = [];
afterEach(() => { for (const h of hs) h.mgr.stopAll(); hs = []; });

describe('A4: until times', () => {
  it('ejecuta exactamente N rondas con pausa ≥50ms entre rondas', async () => {
    const h = makeHarness(); hs.push(h);
    h.mgr.handleEvent('go', {}, [auto({ repeat: { mode: 'until', times: 3, pauseSec: 0.05 } })]);
    await flush();
    expect(h.calls.length).toBe(3);
    expect(h.sleeps).toEqual([50, 50]); // sin pausa tras la última ronda
    expect(h.calls.map((c: any) => c.opts.times)).toEqual([1, 2, 3]);
    expect(h.calls.every((c: any) => typeof c.opts.runId === 'string')).toBe(true);
  });

  it('until seconds corta por duración total', async () => {
    const h = makeHarness(); hs.push(h);
    // sleep avanza el reloj 50ms por pausa: rondas en 0,50,100,150ms;
    // al terminar la de 150ms ya van 150 ≥ 120ms => para. Total: 4.
    h.mgr.handleEvent('go', {}, [auto({ repeat: { mode: 'until', seconds: 0.12, pauseSec: 0.05 } })]);
    await flush(10);
    expect(h.calls.length).toBe(4);
  });

  it('until cond se evalúa entre rondas', async () => {
    const h = makeHarness(); hs.push(h);
    h.mgr.handleEvent('go', {}, [auto({ repeat: { mode: 'until', cond: 'rounds >= 3', pauseSec: 0.05 } })]);
    await flush();
    expect(h.calls.length).toBe(3);
  });
});

describe('A4: again y errores', () => {
  it('un error en la ronda 2 corta el bucle again', async () => {
    const h = makeHarness({ onExecute: (round) => (round === 2 ? { success: false, error: 'boom' } : undefined) });
    hs.push(h);
    h.mgr.handleEvent('go', {}, [auto({ repeat: { mode: 'again', pauseSec: 0.05 } })]);
    await flush();
    expect(h.calls.length).toBe(2);
    expect(h.mgr.runningIds()).toEqual([]);
  });

  it('sin repeat: una sola ronda y sin pausas', async () => {
    const h = makeHarness(); hs.push(h);
    h.mgr.handleEvent('go', {}, [auto({})]);
    await flush();
    expect(h.calls.length).toBe(1);
    expect(h.sleeps).toEqual([]);
    expect(h.calls[0].opts.times).toBeUndefined();
  });
});

describe('A4: stop', () => {
  it('stop durante la pausa corta el bucle sin otra ronda', async () => {
    const h = makeHarness({
      onSleep: (_ms, hh) => { hh.mgr.requestStop('a1'); },
    });
    hs.push(h);
    h.mgr.handleEvent('go', {}, [auto({ repeat: { mode: 'again', pauseSec: 0.05 } })]);
    await flush(10);
    expect(h.calls.length).toBe(1);
    expect(h.sleeps.length).toBe(1);
    expect(h.mgr.runningIds()).toEqual([]);
  });

  it('re-disparar un loop again en curso lo para y cancela el run vivo', async () => {
    const h = makeHarness({ blockFirst: true }); hs.push(h);
    const a = auto({ repeat: { mode: 'again', pauseSec: 0.05 } });
    h.mgr.handleEvent('go', {}, [a]);
    await flush(2);
    expect(h.calls.length).toBe(1);
    const liveRunId = h.calls[0].opts.runId;
    h.mgr.handleEvent('go', {}, [a]); // re-disparo = stop
    await flush(2);
    expect(h.cancelled).toEqual([liveRunId]);
    h.release();
    await flush(10);
    expect(h.calls.length).toBe(1); // no hubo segunda ronda
    expect(h.mgr.runningIds()).toEqual([]);
  });

  it('requestStop sin nada corriendo devuelve false', async () => {
    const h = makeHarness(); hs.push(h);
    expect(h.mgr.requestStop('a1')).toBe(false);
  });
});
