/**
 * A5 — historial persistido acotado de automatizaciones.
 * - Migración 14 sobre una BD con el esquema anterior (sin columnas A5):
 *   arranca, conserva runs/automatizaciones y acepta campos nuevos.
 * - Persistencia tras reabrir; poda a 500 runs de automatización.
 * - Actividad: runs desc + running[] mientras una tarea está en curso.
 *
 * NOTA de suite (patrón phase1-model): `mock.module('../db')` de
 * action-runner.test.ts es global al proceso. Con BD real (aislado) se
 * verifica la migración física; bajo el mock se verifica el mismo
 * contrato vía FlowStore (memoria/archivo), que es quien persiste los
 * campos A5 en ese entorno.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { claimDataDir, setDataDir } from './helpers/test-data-dir';

const CLAIM = claimDataDir('ld-autohistory-test-');
const TMP = CLAIM.dir;

import { Database } from 'bun:sqlite';
import { initDatabase, DatabaseService } from '../db';
import { ActionRunner } from '../action-runner';
import { FlowStore } from '../flow/store';
import type { PluginLoader } from '../plugin-loader';

const UNDER_MOCK = DatabaseService.name !== 'DatabaseService';

if (!UNDER_MOCK) {
  // BD antigua: solo las tablas que nos interesan, con el esquema pre-A5.
  const seed = new Database(path.join(TMP, 'db.sqlite'));
  seed.exec(`
    CREATE TABLE flow_automations (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE flow_runs (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL,
      status TEXT NOT NULL, started_at INTEGER NOT NULL,
      finished_at INTEGER, error TEXT
    );
  `);
  seed.prepare('INSERT INTO flow_automations VALUES (?, ?, ?, ?, ?)').run(
    'auto-old', 'Vieja',
    JSON.stringify({ enabled: true, trigger: { kind: 'timer', everySec: 5 }, nodes: [{ kind: 'log', message: 'x' }] }),
    1000, 1000,
  );
  seed.prepare('INSERT INTO flow_runs VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    'run-old', 'automation', 'automation:auto-old', 'finished', 2000, 2010, null,
  );
  seed.close();
}

let db: DatabaseService;

beforeAll(async () => {
  setDataDir(TMP);
  await initDatabase();
  db = new DatabaseService();
});

afterAll(() => {
  CLAIM.restore();
  CLAIM.cleanup();
});

const flush = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

/** Adaptador compartido en memoria (equivalente a reabrir la BD en mock). */
function sharedAdapter(state = { automations: new Map<string, any>(), runs: [] as any[] }) {
  return {
    state,
    listFlowScripts: () => [],
    getFlowScript: () => null,
    saveFlowScript: () => {},
    deleteFlowScript: () => {},
    listFlowAutomations: () => [...state.automations.values()],
    getFlowAutomation: (id: string) => state.automations.get(id) ?? null,
    saveFlowAutomation: (a: any) => { state.automations.set(a.id, { ...a }); },
    deleteFlowAutomation: (id: string) => { state.automations.delete(id); },
    listFlowVars: () => [],
    getFlowVar: () => null,
    setFlowVar: () => {},
    deleteFlowVar: () => {},
    createFlowRun: (r: any) => { state.runs.unshift({ ...r }); },
    updateFlowRun: (id: string, patch: any) => { const r = state.runs.find((x: any) => x.id === id); if (r) Object.assign(r, patch); },
    listFlowRuns: (limit = 100) => state.runs.slice(0, limit),
  };
}

describe('A5: migración / compatibilidad de datos previos', () => {
  it('conserva automatización y run previos, y acepta campos A5', () => {
    if (!UNDER_MOCK) {
      const old = db.getFlowAutomation('auto-old');
      expect(old?.name).toBe('Vieja');
      expect((old?.trigger as any)?.kind).toBe('timer');
      const oldRun = db.listFlowRuns(10).find((r: any) => r.id === 'run-old');
      expect(oldRun?.status).toBe('finished');
      expect(oldRun?.automation_id ?? null).toBeNull();

      db.createFlowRun({
        id: 'run-new', kind: 'automation', label: 'automation:auto-old', status: 'error',
        started_at: 3000, finished_at: 3010, error: 'boom',
        automation_id: 'auto-old', source: 'trigger', errors: ['boom'], times: 2,
      } as any);
      const back = db.listFlowRuns(10).find((r: any) => r.id === 'run-new') as any;
      expect(back.automation_id).toBe('auto-old');
      expect(back.source).toBe('trigger');
      expect(back.errors).toEqual(['boom']);
      expect(back.times).toBe(2);

      db.updateFlowRun('run-new', { errors: ['boom', 'otra'], times: 3 } as any);
      const back2 = db.listFlowRuns(10).find((r: any) => r.id === 'run-new') as any;
      expect(back2.errors).toEqual(['boom', 'otra']);
      expect(back2.times).toBe(3);
      return;
    }
    // Bajo el mock global de ../db: mismo contrato vía FlowStore.
    const store = new FlowStore(sharedAdapter() as any);
    store.saveAutomation({
      id: 'auto-old', name: 'Vieja', enabled: true,
      trigger: { kind: 'timer', everySec: 5 } as any,
      nodes: [{ kind: 'log', message: 'x' } as any], created_at: 1000, updated_at: 1000,
    });
    store.createRun({ id: 'run-old', kind: 'automation', label: 'automation:auto-old', status: 'finished', started_at: 2000, finished_at: 2010 });
    expect(store.getAutomation('auto-old')?.trigger).toMatchObject({ kind: 'timer' });
    expect(store.listRuns(10).find((r) => r.id === 'run-old')?.automation_id ?? null).toBeNull();

    store.createRun({
      id: 'run-new', kind: 'automation', label: 'automation:auto-old', status: 'error',
      started_at: 3000, finished_at: 3010, error: 'boom',
      automation_id: 'auto-old', source: 'trigger', errors: ['boom'], times: 2,
    });
    const back = store.listRuns(10).find((r) => r.id === 'run-new') as any;
    expect(back.automation_id).toBe('auto-old');
    expect(back.source).toBe('trigger');
    expect(back.errors).toEqual(['boom']);
    expect(back.times).toBe(2);
    store.finishRun('run-new', { errors: ['boom', 'otra'], times: 3 });
    const back2 = store.listRuns(10).find((r) => r.id === 'run-new') as any;
    expect(back2.errors).toEqual(['boom', 'otra']);
    expect(back2.times).toBe(3);
  });

  it('un run persiste tras reabrir (nueva instancia sobre el mismo almacén)', () => {
    if (!UNDER_MOCK) {
      const found = new DatabaseService().listFlowRuns(10).find((r: any) => r.id === 'run-new');
      expect(found?.automation_id).toBe('auto-old');
      return;
    }
    const adapter = sharedAdapter();
    new FlowStore(adapter as any).createRun({
      id: 'run-new', kind: 'automation', label: 'automation:auto-old', status: 'finished',
      started_at: 3000, finished_at: 3010, automation_id: 'auto-old', source: 'trigger', errors: [],
    });
    const reopened = new FlowStore(sharedAdapter(adapter.state) as any);
    expect(reopened.listRuns(10).find((r) => r.id === 'run-new')?.automation_id).toBe('auto-old');
  });
});

describe('A5: poda a 500 runs de automatización', () => {
  it('deja ≤500 runs de automatización y no toca otros kinds', () => {
    const mkAuto = (i: number) => ({
      id: `run-auto-${i}`, kind: 'automation', label: 'automation:auto-old', status: 'finished',
      started_at: 10_000 + i, finished_at: 10_001 + i,
      automation_id: 'auto-old', source: 'trigger', errors: [],
    });
    if (!UNDER_MOCK) {
      db.createFlowRun({ id: 'run-button-keep', kind: 'button', label: 'button:b1:short', status: 'finished', started_at: 1 } as any);
      for (let i = 0; i < 505; i++) db.createFlowRun(mkAuto(i) as any);
      const all = db.listFlowRuns(1000);
      const autoRuns = all.filter((r: any) => r.automation_id);
      expect(autoRuns.length).toBeLessThanOrEqual(500);
      expect(all.some((r: any) => r.id === 'run-button-keep')).toBe(true);
      expect(autoRuns[0].id).toBe('run-auto-504');
      return;
    }
    // Bajo mock: la poda vive en el MemoryAdapter del FlowStore.
    const store = new FlowStore({} as any);
    store.createRun({ id: 'run-button-keep', kind: 'button', label: 'button:b1:short', status: 'finished', started_at: 1 });
    for (let i = 0; i < 505; i++) store.createRun(mkAuto(i) as any);
    const all = store.listRuns(1000);
    const autoRuns = all.filter((r: any) => r.automation_id);
    expect(autoRuns.length).toBeLessThanOrEqual(500);
    expect(all.some((r) => r.id === 'run-button-keep')).toBe(true);
    expect(autoRuns[0].id).toBe('run-auto-504');
  });
});

describe('A5: actividad vía ActionRunner', () => {
  it('runs desc con errores/source y running[] mientras corre', async () => {
    setDataDir(TMP);
    const loader = { setActionCallbacks: () => {} } as unknown as PluginLoader;
    const runner = new ActionRunner(loader);
    let releaseBlock!: () => void;
    const blockPromise = new Promise<void>((r) => { releaseBlock = r; });
    runner.registerAction('test.echo', async (p: any) => ({ echo: p?.msg ?? 'ok' }));
    runner.registerAction('test.block', async () => { await blockPromise; return { done: true }; });
    runner.registerAction('test.fail', async () => { throw new Error('kaboom'); });
    await runner.initFlows();

    runner.saveAutomation({
      name: 'Eco', trigger: { kind: 'event', event: 'eco' },
      nodes: [{ kind: 'action', type: 'test.echo', parameters: { msg: 'hola' } }],
    } as any);
    runner.saveAutomation({
      name: 'Falla', trigger: { kind: 'event', event: 'falla' },
      nodes: [{ kind: 'action', type: 'test.fail' }],
    } as any);
    runner.emitAutomationEvent('eco', {});
    await flush();
    runner.emitAutomationEvent('falla', {});
    await flush();

    let act = runner.getAutomationActivity(10);
    const eco = act.runs.find((r: any) => r.name === 'Eco');
    const falla = act.runs.find((r: any) => r.name === 'Falla');
    expect(eco).toBeTruthy();
    expect(eco.source).toBe('trigger');
    expect(eco.errors).toEqual([]);
    expect(typeof eco.ms).toBe('number');
    expect(falla.errors.some((e: string) => String(e).includes('kaboom'))).toBe(true);
    expect(act.running).toEqual([]);

    const slow = runner.saveAutomation({
      name: 'Lenta', trigger: { kind: 'event', event: 'lenta' },
      nodes: [{ kind: 'action', type: 'test.block' }],
    } as any);
    runner.emitAutomationEvent('lenta', {});
    await flush(2);
    act = runner.getAutomationActivity(10);
    expect(act.running).toContain(slow.id);
    releaseBlock();
    await flush();
    act = runner.getAutomationActivity(10);
    expect(act.running).toEqual([]);
    runner.dispose();
  });
});
