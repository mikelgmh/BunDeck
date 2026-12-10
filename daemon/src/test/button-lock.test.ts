/**
 * Bloqueo por (tecla + pressType) en executeButtonFlow (button-lock).
 *
 * Usa el mock compartido de '../db' (registrado por action-runner.test.ts,
 * global a la run de `bun test`); en ejecución aislada se inicializa SQLite
 * real en un directorio temporal.
 */
import { describe, it, expect, beforeEach, mock } from 'bun:test';

import { ActionRunner } from '../action-runner';
import type { PluginLoader } from '../plugin-loader';

function makeFakeLoader(): PluginLoader {
  return { setActionCallbacks: () => {} } as unknown as PluginLoader;
}

async function ensureDb(): Promise<void> {
  const dbMod: any = await import('../db');
  try {
    // eslint-disable-next-line no-new
    new dbMod.DatabaseService();
  } catch {
    const { mkdtempSync } = await import('fs');
    const { tmpdir } = await import('os');
    const { join } = await import('path');
    process.env.BUNDECK_DATA_DIR = mkdtempSync(join(tmpdir(), 'button-lock-'));
    await dbMod.initDatabase();
  }
}

const BTN = (id = 'b1') => ({
  id,
  page_id: 'p1',
  position: 0,
  data: { mode: 'seq', actions: [{ type: 'test.slow' }], rules: [] },
});
const CTX = (pressType = 'short') =>
  ({ buttonId: 'b1', pageId: 'p1', position: 0, pressType, timestamp: Date.now() }) as any;

describe('executeButtonFlow button-lock', () => {
  let runner: ActionRunner;

  beforeEach(async () => {
    await ensureDb();
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    runner = new ActionRunner(makeFakeLoader());
    runner.registerAction(
      'test.slow',
      mock(async () => {
        await new Promise((r) => setTimeout(r, 50));
        return { ok: true };
      }),
    );
    await runner.initFlows();
    try {
      delete (globalThis as any).__bundeckWs;
    } catch { /* noop */ }
  });

  it('la segunda pulsación concurrente se ignora con busy:true', async () => {
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    try {
      const [first, second] = await Promise.all([
        runner.executeButtonFlow(BTN(), CTX()),
        runner.executeButtonFlow(BTN(), CTX()),
      ]);
      expect(first.success).toBe(true);
      expect(first.busy).toBeUndefined();
      expect(second.success).toBe(false);
      expect(second.busy).toBe(true);
      expect(second.error).toMatch(/busy/i);
    } finally {
      delete (globalThis as any).__bundeckWs;
    }
  });

  it('tras completar, la tecla vuelve a responder', async () => {
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    try {
      const first = await runner.executeButtonFlow(BTN(), CTX());
      expect(first.success).toBe(true);
      const retry = await runner.executeButtonFlow(BTN(), CTX());
      expect(retry.success).toBe(true);
      expect(retry.busy).toBeUndefined();
    } finally {
      delete (globalThis as any).__bundeckWs;
    }
  });

  it('otro pressType no queda bloqueado (multi-tap a salvo)', async () => {
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    try {
      const data = {
        mode: 'seq',
        actions: [{ type: 'test.slow' }],
        pressActions: { double: [{ type: 'test.slow' }] },
        rules: [],
      };
      const btn = { id: 'b1', page_id: 'p1', position: 0, data };
      const [shortRes, doubleRes] = await Promise.all([
        runner.executeButtonFlow(btn, CTX('short')),
        runner.executeButtonFlow(btn, CTX('double')),
      ]);
      expect(shortRes.success).toBe(true);
      expect(doubleRes.success).toBe(true);
      expect(doubleRes.busy).toBeUndefined();
    } finally {
      delete (globalThis as any).__bundeckWs;
    }
  });

  it('otra tecla no queda bloqueada', async () => {
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    try {
      const other = { ...BTN('b2'), position: 1 };
      const otherCtx = { ...CTX(), buttonId: 'b2' };
      const [a, b] = await Promise.all([
        runner.executeButtonFlow(BTN(), CTX()),
        runner.executeButtonFlow(other, otherCtx),
      ]);
      expect(a.success).toBe(true);
      expect(b.success).toBe(true);
    } finally {
      delete (globalThis as any).__bundeckWs;
    }
  });
});
