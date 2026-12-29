/**
 * A3 — puertas del AutomationManager: busy → only → cooldown.
 * Orden fijado y documentado en fire(): busy primero, only después
 * (manual también respeta), cooldown al final (manual lo salta).
 */
import { describe, it, expect, afterEach } from 'bun:test';
import { AutomationManager } from '../flow/automations';

const flush = async () => { await new Promise((r) => setTimeout(r, 0)); };
const auto = (over: any) => ({ id: 'a1', name: 'A', enabled: true, trigger: { kind: 'event', event: 'go' }, nodes: [{ kind: 'log', message: 'x' }], created_at: 0, updated_at: 0, ...over });

function makeHarness(opts: { block?: boolean } = {}) {
  let now = new Date(2026, 0, 5, 10, 0, 0).getTime();
  const executed: any[] = [];
  const gates: any[] = [];
  const vars = new Map<string, any>([['x', 1]]);
  let release!: () => void;
  const gatePromise = new Promise<void>((r) => { release = r; });
  const runner: any = {
    execute: async (nodes: any, ctx: any) => {
      executed.push(ctx);
      if (opts.block) await gatePromise;
      return { success: true };
    },
    log: () => {},
    emit: () => {},
    listVars: () => [...vars.entries()].map(([name, value]) => ({ name, type: 'num', value })),
    getVar: (name: string) => (vars.has(name) ? { name, type: 'num', value: vars.get(name) } : undefined),
    recordGate: (info: any) => { gates.push(info); },
  };
  const mgr = new AutomationManager(runner, { now: () => now });
  return { mgr, executed, gates, vars, release, advance: (ms: number) => { now += ms; } };
}

let hs: any[] = [];
afterEach(() => { for (const h of hs) h.mgr.stopAll(); hs = []; });

describe('A3: only', () => {
  it('cond falsa: no ejecuta y registra gate only:false', async () => {
    const h = makeHarness(); hs.push(h);
    const a = auto({ only: { cond: 'x > 5' } });
    h.mgr.handleEvent('go', {}, [a]);
    await flush();
    expect(h.executed.length).toBe(0);
    expect(h.gates.map((g) => g.reason)).toEqual(['only:false']);
    expect(h.gates[0].automationId).toBe('a1');
  });

  it('cond inválida: no ejecuta, gate only:error y el manager sigue vivo', async () => {
    const h = makeHarness(); hs.push(h);
    const a = auto({ only: { cond: 'x >>' } });
    h.mgr.handleEvent('go', {}, [a]);
    await flush();
    expect(h.executed.length).toBe(0);
    expect(h.gates.length).toBe(1);
    expect(h.gates[0].reason.startsWith('only:error:')).toBe(true);
    // El siguiente disparo (ya válido) sí ejecuta.
    h.mgr.handleEvent('go', {}, [auto({ only: { cond: 'x == 1' } })]);
    await flush();
    expect(h.executed.length).toBe(1);
  });

  it('cond verdadera: ejecuta sin gate', async () => {
    const h = makeHarness(); hs.push(h);
    h.mgr.handleEvent('go', {}, [auto({ only: { cond: 'x == 1' } })]);
    await flush();
    expect(h.executed.length).toBe(1);
    expect(h.gates.length).toBe(0);
  });
});

describe('A3: cooldown', () => {
  it('segundo disparo dentro de cooldown: gate cooldown; pasado el plazo ejecuta', async () => {
    const h = makeHarness(); hs.push(h);
    const a = auto({ cooldown: 60 });
    h.mgr.handleEvent('go', {}, [a]);
    await flush();
    h.advance(30_000);
    h.mgr.handleEvent('go', {}, [a]);
    await flush();
    expect(h.executed.length).toBe(1);
    expect(h.gates.map((g) => g.reason)).toEqual(['cooldown']);
    h.advance(31_000);
    h.mgr.handleEvent('go', {}, [a]);
    await flush();
    expect(h.executed.length).toBe(2);
  });

  it('manual salta cooldown pero respeta only', async () => {
    const h = makeHarness(); hs.push(h);
    const a = auto({ cooldown: 600, only: { cond: 'x == 1' } });
    const fire: any = (mgr: any, au: any, ctx: any) => (mgr as any).fire(au, ctx);
    fire(h.mgr, a, { trigger: 'event:go', source: 'trigger' });
    await flush();
    // Manual inmediato (dentro de cooldown): ejecuta igualmente.
    fire(h.mgr, a, { trigger: 'manual', source: 'manual' });
    await flush();
    expect(h.executed.length).toBe(2);
    // Manual con only falsa: gate, no ejecuta.
    h.vars.set('x', 9);
    fire(h.mgr, a, { trigger: 'manual', source: 'manual' });
    await flush();
    expect(h.executed.length).toBe(2);
    expect(h.gates.map((g) => g.reason)).toEqual(['only:false']);
  });
});

describe('A3: busy y orden de gates', () => {
  it('segundo disparo mientras corre: gate busy, una sola ejecución', async () => {
    const h = makeHarness({ block: true }); hs.push(h);
    const a = auto({});
    h.mgr.handleEvent('go', {}, [a]);
    h.mgr.handleEvent('go', {}, [a]);
    await flush();
    expect(h.executed.length).toBe(1);
    expect(h.gates.map((g) => g.reason)).toEqual(['busy']);
    h.release();
    await flush();
    // Al terminar, el siguiente disparo ya ejecuta.
    h.mgr.handleEvent('go', {}, [a]);
    await flush();
    expect(h.executed.length).toBe(2);
  });

  it('only falsa + cooldown activo: un solo gate (only manda sobre cooldown)', async () => {
    const h = makeHarness(); hs.push(h);
    const a = auto({ cooldown: 600, only: { cond: 'x == 1' } });
    h.mgr.handleEvent('go', {}, [a]); // ejecuta (x==1), arranca cooldown
    await flush();
    h.vars.set('x', 9); // ahora only es falsa Y cooldown activo
    h.mgr.handleEvent('go', {}, [a]);
    await flush();
    expect(h.executed.length).toBe(1);
    expect(h.gates.map((g) => g.reason)).toEqual(['only:false']);
  });
});
