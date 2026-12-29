/**
 * A2 — reloj de triggers del AutomationManager (time/interval/when/change/start)
 * con reloj falso inyectable (`deps.now`) y `tick()` manual.
 */
import { describe, it, expect, afterEach } from 'bun:test';
import { AutomationManager } from '../flow/automations';

const flush = async () => { await new Promise((r) => setTimeout(r, 0)); };

function makeHarness(startMs: number) {
  let now = startMs;
  const fired: any[] = [];
  const vars = new Map<string, any>();
  const runner: any = {
    execute: async (nodes: any, ctx: any) => { fired.push(ctx); return { success: true }; },
    log: () => {},
    emit: () => {},
    getVar: (name: string) => (vars.has(name) ? { name, type: 'num', value: vars.get(name) } : undefined),
    listVars: () => [...vars.entries()].map(([name, value]) => ({ name, type: 'num', value })),
  };
  const mgr = new AutomationManager(runner, { now: () => now });
  return {
    mgr, fired, vars,
    setNow: (ms: number) => { now = ms; },
    advance: (ms: number) => { now += ms; },
  };
}

const auto = (over: any) => ({ id: 'a1', name: 'A', enabled: true, nodes: [{ kind: 'log', message: 'x' }], created_at: 0, updated_at: 0, ...over });
const triggers = (fired: any[]) => fired.map((f) => f.trigger);

let harnesses: any[] = [];
afterEach(() => { for (const h of harnesses) h.mgr.stopAll(); harnesses = []; });

describe('A2: time', () => {
  it('dispara una vez por minuto y respeta days ISO', async () => {
    const monday9 = new Date(2026, 0, 5, 9, 0, 0).getTime(); // lunes
    const h = makeHarness(monday9); harnesses.push(h);
    const a = auto({ trigger: { kind: 'time', at: '09:00', days: [1] } });
    h.mgr.startGlobal([a]);
    h.mgr.tick();
    h.advance(50_000); h.mgr.tick(); // mismo minuto: no re-dispara
    h.advance(20_000); h.mgr.tick(); // 09:01: ya pasó
    await flush();
    expect(triggers(h.fired)).toEqual(['time']);
    // Martes 09:00 con days=[1]: no dispara.
    h.setNow(new Date(2026, 0, 6, 9, 0, 0).getTime()); h.mgr.tick();
    // Miércoles: tampoco. Lunes siguiente: sí.
    h.setNow(new Date(2026, 0, 12, 9, 0, 0).getTime()); h.mgr.tick();
    await flush();
    expect(triggers(h.fired)).toEqual(['time', 'time']);
  });

  it('sin days dispara cualquier día', async () => {
    const h = makeHarness(new Date(2026, 0, 7, 18, 30, 0).getTime()); harnesses.push(h);
    h.mgr.startGlobal([auto({ trigger: { kind: 'time', at: '18:30' } })]);
    h.mgr.tick();
    await flush();
    expect(h.fired.length).toBe(1);
  });
});

describe('A2: interval', () => {
  it('no dispara antes de plazo, dispara al vencer y rearma al cambiar everyMin', async () => {
    const t0 = new Date(2026, 0, 5, 10, 0, 0).getTime();
    const h = makeHarness(t0); harnesses.push(h);
    const a = auto({ trigger: { kind: 'interval', everyMin: 2 } });
    h.mgr.startGlobal([a]);
    h.mgr.tick(); // arma: vence en t0+2min
    h.advance(60_000); h.mgr.tick();
    await flush();
    expect(h.fired.length).toBe(0);
    h.advance(60_000); h.mgr.tick(); // t0+2min: dispara y rearma
    await flush();
    expect(triggers(h.fired)).toEqual(['interval']);
    h.mgr.tick(); // mismo instante: no re-dispara
    // Cambia everyMin a 5 vía reload: el tick rearma sin disparar.
    const a5 = auto({ trigger: { kind: 'interval', everyMin: 5 } });
    h.mgr.reload([a5]);
    h.advance(120_000); h.mgr.tick(); // viejo plazo (2min): ya no vale
    await flush();
    expect(h.fired.length).toBe(1);
    h.advance(180_000); h.mgr.tick(); // aún no: el rearme fue en el tick de +4min, vence a los 5
    await flush();
    expect(h.fired.length).toBe(1);
    h.advance(120_000); h.mgr.tick(); // +5min desde el rearme: vence
    await flush();
    expect(h.fired.length).toBe(2);
  });
});

describe('A2: when', () => {
  it('hold: no dispara antes, dispara una vez y rearma al caer a falso', async () => {
    const t0 = new Date(2026, 0, 5, 10, 0, 0).getTime();
    const h = makeHarness(t0); harnesses.push(h);
    h.vars.set('x', 5);
    h.mgr.startGlobal([auto({ trigger: { kind: 'when', cond: 'x > 3', holdSec: 10 } })]);
    h.mgr.tick(); // cierta desde t0
    h.advance(5_000); h.mgr.tick();
    await flush();
    expect(h.fired.length).toBe(0);
    h.advance(5_000); h.mgr.tick(); // 10s de hold: dispara
    h.advance(20_000); h.mgr.tick(); // sigue cierta: no re-dispara
    await flush();
    expect(triggers(h.fired)).toEqual(['when']);
    h.vars.set('x', 1); h.mgr.tick(); // cae: rearma
    h.vars.set('x', 9); h.mgr.tick(); // cierta de nuevo: since=ahora
    h.advance(9_000); h.mgr.tick();
    await flush();
    expect(h.fired.length).toBe(1);
    h.advance(1_000); h.mgr.tick();
    await flush();
    expect(h.fired.length).toBe(2);
  });

  it('cond inválida no dispara ni tumba el tick', async () => {
    const h = makeHarness(new Date(2026, 0, 5, 10, 0, 0).getTime()); harnesses.push(h);
    h.mgr.startGlobal([auto({ trigger: { kind: 'when', cond: 'x >>' } })]);
    expect(() => h.mgr.tick()).not.toThrow();
    await flush();
    expect(h.fired.length).toBe(0);
  });
});

describe('A2: change', () => {
  it('la primera lectura solo memoriza; dispara solo si el valor difiere', async () => {
    const h = makeHarness(new Date(2026, 0, 5, 10, 0, 0).getTime()); harnesses.push(h);
    const a = auto({ trigger: { kind: 'change', varName: 'temp' } });
    h.vars.set('temp', 20);
    h.mgr.startGlobal([a]);
    h.mgr.handleVariableChange('temp', [a]); // primera lectura: memoriza
    await flush();
    expect(h.fired.length).toBe(0);
    h.vars.set('temp', 21);
    h.mgr.handleVariableChange('temp', [a]); // difiere: dispara
    h.mgr.handleVariableChange('temp', [a]); // mismo valor: no
    await flush();
    expect(triggers(h.fired)).toEqual(['change']);
    h.vars.set('temp', 22);
    h.mgr.handleVariableChange('temp', [a]);
    await flush();
    expect(h.fired.length).toBe(2);
    // `var` legado sigue disparando en cada aviso, aunque el valor no cambie
    // (A3: una ejecución por automatización; entre avisos se espera a que acabe).
    const v = auto({ id: 'v1', trigger: { kind: 'var', varName: 'temp' } });
    h.mgr.handleVariableChange('temp', [v]);
    await flush();
    h.mgr.handleVariableChange('temp', [v]);
    await flush();
    expect(h.fired.length).toBe(4);
  });
});

describe('A2: start y also', () => {
  it('start dispara solo en el primer startGlobal (reload no re-dispara)', async () => {
    const h = makeHarness(new Date(2026, 0, 5, 10, 0, 0).getTime()); harnesses.push(h);
    const a = auto({ trigger: { kind: 'start' } });
    h.mgr.startGlobal([a]);
    h.mgr.reload([a]);
    h.mgr.reload([a]);
    await flush();
    expect(triggers(h.fired)).toEqual(['start']);
  });

  it('also: el segundo trigger también arranca la automatización', async () => {
    const h = makeHarness(new Date(2026, 0, 5, 10, 0, 0).getTime()); harnesses.push(h);
    const a = auto({ trigger: { kind: 'var', varName: 'x' }, also: [{ kind: 'event', event: 'ping' }] });
    h.mgr.handleEvent('ping', {}, [a]);
    await flush(); // A3: mismo automation_id no se solapa consigo mismo
    h.mgr.handleVariableChange('x', [a]);
    await flush();
    expect(triggers(h.fired)).toEqual(['event:ping', 'var']);
  });
});
