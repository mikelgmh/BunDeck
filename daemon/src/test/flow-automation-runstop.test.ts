/**
 * A6 — run now / stop por automatización sobre la API real de flows.
 * Manual: respeta only, salta cooldown; busy si ya corre; loop => started.
 */
import { describe, it, expect, beforeEach, mock } from 'bun:test';
import { ActionRunner } from '../action-runner';
import type { PluginLoader } from '../plugin-loader';
import { setupAPIRoutes } from '../api/routes';

function makeFakeLoader(): PluginLoader {
  return { setActionCallbacks: () => {} } as unknown as PluginLoader;
}

async function ensureDb(): Promise<void> {
  const dbMod: any = await import('../db');
  try {
    new dbMod.DatabaseService();
  } catch {
    const { mkdtempSync } = await import('fs');
    const { tmpdir } = await import('os');
    const { join } = await import('path');
    process.env.BUNDECK_DATA_DIR = mkdtempSync(join(tmpdir(), 'flow-runstop-'));
    await dbMod.initDatabase();
  }
}

const flush = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

describe('A6: run/stop por automatización (API)', () => {
  let runner: ActionRunner;
  let releaseBlock: () => void = () => {};
  let loopTicks = 0;

  const post = (path: string) =>
    setupAPIRoutes(
      new Request(`http://localhost${path}`, { method: 'POST', body: JSON.stringify({}) }),
      { wsManager: { broadcast: () => {} }, pluginLoader: null, actionRunner: runner, windowWatcher: {} } as any,
    );

  beforeEach(async () => {
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    await ensureDb();
    runner = new ActionRunner(makeFakeLoader());
    loopTicks = 0;
    const blockPromise = new Promise<void>((r) => { releaseBlock = r; });
    runner.registerAction('test.echo', mock(async (p: any) => ({ echo: p?.msg ?? 'ok' })));
    runner.registerAction('test.block', mock(async () => { await blockPromise; return { done: true }; }));
    runner.registerAction('test.tickloop', mock(async () => { loopTicks += 1; return { loopTicks }; }));
    await runner.initFlows();
  });

  it('run de 1 acción: ok y deja run en el historial', async () => {
    const a = runner.saveAutomation({
      name: 'Manual eco', trigger: { kind: 'event', event: 'eco6' },
      nodes: [{ kind: 'action', type: 'test.echo', parameters: { msg: 'hola' } }],
    } as any);
    const res = await post(`/api/v1/flow-automations/${a.id}/run`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.runId).toBeString();
    const act = runner.getAutomationActivity(10);
    const mine = act.runs.find((r: any) => r.id === a.id);
    expect(mine).toBeTruthy();
    expect(mine.source).toBe('manual');
    expect(mine.errors).toEqual([]);
    runner.dispose();
  });

  it('run concurrente: el segundo devuelve skipped busy', async () => {
    const a = runner.saveAutomation({
      name: 'Bloqueante', trigger: { kind: 'event', event: 'bloq6' },
      nodes: [{ kind: 'action', type: 'test.block' }],
    } as any);
    const first = post(`/api/v1/flow-automations/${a.id}/run`);
    await flush(3);
    const second = await post(`/api/v1/flow-automations/${a.id}/run`);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ skipped: 'busy' });
    releaseBlock();
    const firstRes = await first;
    expect(firstRes.status).toBe(200);
    expect(await firstRes.json()).toMatchObject({ success: true });
    runner.dispose();
  });

  it('loop again: run devuelve started y stop lo corta', async () => {
    const a = runner.saveAutomation({
      name: 'Loop', trigger: { kind: 'event', event: 'loop6' },
      repeat: { mode: 'again', pauseSec: 0.05 },
      nodes: [{ kind: 'action', type: 'test.tickloop' }],
    } as any);
    const res = await post(`/api/v1/flow-automations/${a.id}/run`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.started).toBe(true);
    expect(body.runId).toBeString();
    await flush(8);
    expect(runner.getAutomationActivity(10).running).toContain(a.id);
    const stop = await post(`/api/v1/flow-automations/${a.id}/stop`);
    expect(stop.status).toBe(200);
    expect(await stop.json()).toMatchObject({ stopped: true });
    await new Promise((r) => setTimeout(r, 160)); // la pausa real entre rondas es 50ms
    expect(runner.getAutomationActivity(10).running).not.toContain(a.id);
    const ticksAtStop = loopTicks;
    await new Promise((r) => setTimeout(r, 150));
    expect(loopTicks).toBe(ticksAtStop);
    expect(ticksAtStop).toBeGreaterThanOrEqual(1);
    runner.dispose();
  });

  it('manual salta cooldown pero respeta only', async () => {
    runner.setFlowVar('flag6', 0);
    const a = runner.saveAutomation({
      name: 'Con cooldown', trigger: { kind: 'event', event: 'cd6' },
      cooldown: 600, only: { cond: 'flag6 == 0' },
      nodes: [{ kind: 'action', type: 'test.echo', parameters: { msg: 'x' } }],
    } as any);
    // Disparo por trigger: ejecuta y arranca el cooldown.
    runner.emitAutomationEvent('cd6', {});
    await flush();
    // Manual inmediato: salta cooldown.
    const okRes = await post(`/api/v1/flow-automations/${a.id}/run`);
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ success: true });
    // Manual con only falsa: skipped conditions.
    runner.setFlowVar('flag6', 1);
    const noRes = await post(`/api/v1/flow-automations/${a.id}/run`);
    expect(noRes.status).toBe(200);
    const noBody = await noRes.json();
    expect(noBody.skipped).toBe('conditions');
    runner.dispose();
  });

  it('run/stop sobre id desconocido: 404', async () => {
    const r1 = await post('/api/v1/flow-automations/no-existe/run');
    expect(r1.status).toBe(404);
    const r2 = await post('/api/v1/flow-automations/no-existe/stop');
    expect(r2.status).toBe(404);
    runner.dispose();
  });
});
