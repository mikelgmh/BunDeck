/**
 * A5 — historial persistido acotado de automatizaciones.
 * - Migración 14 sobre una BD con el esquema anterior (sin columnas A5):
 *   arranca, conserva runs/automatizaciones y acepta campos nuevos.
 * - Persistencia tras reabrir (nueva DatabaseService, misma BD).
 * - Poda a 500 runs de automatización (los de otros kinds no se purgan).
 * - Actividad: runs desc + running[] mientras una tarea está en curso.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Database } from 'bun:sqlite';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-autohistory-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

// BD antigua: solo las tablas que nos interesan, con el esquema pre-A5.
{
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

import { initDatabase, DatabaseService } from '../db';
import { ActionRunner } from '../action-runner';
import type { PluginLoader } from '../plugin-loader';

let db: DatabaseService;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
});

const flush = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

describe('A5: migración sobre BD antigua', () => {
  it('conserva automatización y run previos, y acepta campos A5', () => {
    const old = db.getFlowAutomation('auto-old');
    expect(old?.name).toBe('Vieja');
    expect((old?.trigger as any)?.kind).toBe('timer');
    const runs = db.listFlowRuns(10);
    const oldRun = runs.find((r: any) => r.id === 'run-old');
    expect(oldRun?.status).toBe('finished');
    expect(oldRun?.automation_id ?? null).toBeNull();

    // Campos nuevos persisten y se leen de vuelta (errors como lista).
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

    // updateFlowRun también acepta los campos nuevos.
    db.updateFlowRun('run-new', { errors: ['boom', 'otra'], times: 3 } as any);
    const back2 = db.listFlowRuns(10).find((r: any) => r.id === 'run-new') as any;
    expect(back2.errors).toEqual(['boom', 'otra']);
    expect(back2.times).toBe(3);
  });

  it('un run persiste tras reabrir la BD (nueva instancia)', () => {
    const db2 = new DatabaseService();
    const found = db2.listFlowRuns(10).find((r: any) => r.id === 'run-new');
    expect(found?.automation_id).toBe('auto-old');
  });
});

describe('A5: poda a 500 runs de automatización', () => {
  it('deja ≤500 runs de automatización y no toca otros kinds', () => {
    db.createFlowRun({
      id: 'run-button-keep', kind: 'button', label: 'button:b1:short', status: 'finished',
      started_at: 1,
    } as any);
    for (let i = 0; i < 505; i++) {
      db.createFlowRun({
        id: `run-auto-${i}`, kind: 'automation', label: 'automation:auto-old', status: 'finished',
        started_at: 10_000 + i, finished_at: 10_001 + i,
        automation_id: 'auto-old', source: 'trigger', errors: [],
      } as any);
    }
    const all = db.listFlowRuns(1000);
    const autoRuns = all.filter((r: any) => r.automation_id);
    // 505 nuevos + run-new previo = 506 protestas antes de podar al insertar.
    expect(autoRuns.length).toBeLessThanOrEqual(500);
    expect(all.some((r: any) => r.id === 'run-button-keep')).toBe(true);
    // Los más recientes quedan (orden desc por started_at).
    expect(autoRuns[0].id).toBe('run-auto-504');
  });
});

describe('A5: actividad vía ActionRunner', () => {
  it('runs desc con errores/source y running[] mientras corre', async () => {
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

    // Run en curso: running[] lo incluye hasta que termina.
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
