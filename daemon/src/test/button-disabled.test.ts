/**
 * Modo mantenimiento en executeButtonFlow (button-disabled).
 *
 * Una tecla con `data.disabled === true` no ejecuta nada (ni acciones ni
 * reglas) ni escribe press logs: es un dry-run reversible sin borrar la
 * tecla. La UI la atenúa y el llamante distingue por `disabled: true`.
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
    process.env.BUNDECK_DATA_DIR = mkdtempSync(join(tmpdir(), 'button-disabled-'));
    await dbMod.initDatabase();
  }
}

const CTX = (pressType = 'short') =>
  ({ buttonId: 'b1', pageId: 'p1', position: 0, pressType, timestamp: Date.now() }) as any;

describe('executeButtonFlow maintenance (disabled)', () => {
  let runner: ActionRunner;
  let ran: number;

  beforeEach(async () => {
    await ensureDb();
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    runner = new ActionRunner(makeFakeLoader());
    ran = 0;
    runner.registerAction(
      'test.nop',
      mock(async () => {
        ran++;
        return { ok: true };
      }),
    );
    await runner.initFlows();
    try {
      delete (globalThis as any).__bundeckWs;
    } catch { /* noop */ }
  });

  it('la tecla en mantenimiento no ejecuta y devuelve disabled:true', async () => {
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    try {
      const btn = {
        id: 'b1',
        page_id: 'p1',
        position: 0,
        data: { disabled: true, mode: 'seq', actions: [{ type: 'test.nop' }], rules: [] },
      };
      const res = await runner.executeButtonFlow(btn, CTX());
      expect(res.success).toBe(true);
      expect((res as any).disabled).toBe(true);
      expect(ran).toBe(0);
    } finally {
      delete (globalThis as any).__bundeckWs;
    }
  });

  it('la tecla sin flag ejecuta con normalidad', async () => {
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    try {
      const btn = {
        id: 'b1',
        page_id: 'p1',
        position: 0,
        data: { mode: 'seq', actions: [{ type: 'test.nop' }], rules: [] },
      };
      const res = await runner.executeButtonFlow(btn, CTX());
      expect(res.success).toBe(true);
      expect((res as any).disabled).toBeUndefined();
      expect(ran).toBe(1);
    } finally {
      delete (globalThis as any).__bundeckWs;
    }
  });

  it('disabled:false explícito ejecuta con normalidad', async () => {
    (globalThis as any).__bundeckWs = { broadcast: () => {} };
    try {
      const btn = {
        id: 'b1',
        page_id: 'p1',
        position: 0,
        data: { disabled: false, mode: 'seq', actions: [{ type: 'test.nop' }], rules: [] },
      };
      const res = await runner.executeButtonFlow(btn, CTX());
      expect(res.success).toBe(true);
      expect(ran).toBe(1);
    } finally {
      delete (globalThis as any).__bundeckWs;
    }
  });
});
