/**
 * variable-store-singleton.test.ts — runner, API and WS share ONE SINGLE
 * VariableStore (same in-memory cache).
 *
 * Real regression: ActionRunner built its own `new VariableStore(db)`
 * with a cache independent from the singleton (`setVariableStore` in the server).
 * After a runner write, `GET /variables/:name` (singleton) served
 * the stale value from ITS cache indefinitely; and if the value matched
 * the stale cache, the later `set` computed changed=false and was lost
 * until the `variable.changed` WS broadcast (the remote icon did not change).
 *
 * It runs isolated (real DB in tmp) and in the full suite (shared mock).
 */
import { describe, it, expect, beforeAll, beforeEach } from 'bun:test';
import { join } from 'path';
import { tmpdir } from 'os';
import { initDatabase } from '../db';
import {
  getVariableStore,
  resetVariableStore,
  setVariableStore,
  VariableStore,
} from '../variables/store';
import { ActionRunner } from '../action-runner';
import type { PluginLoader } from '../plugin-loader';

function makeFakeLoader(): PluginLoader {
  return { setActionCallbacks: () => {} } as unknown as PluginLoader;
}

function captureBroadcast() {
  const sent: Array<[string, any, string?]> = [];
  (globalThis as any).__bundeckWs = {
    broadcast: (e: string, p: any, t?: string) => sent.push([e, p, t]),
  };
  return {
    sent,
    done() {
      delete (globalThis as any).__bundeckWs;
    },
  };
}

const ctx: any = { buttonId: 'b1', profileId: 'p1', pageId: 'pg1', position: 0, timestamp: Date.now() };

beforeAll(async () => {
  try {
    process.env.BUNDECK_DATA_DIR = join(tmpdir(), `bundeck-test-varsingleton-${process.pid}`);
    await initDatabase();
  } catch { /* full suite: the shared mock governs */ }
});

beforeEach(() => {
  resetVariableStore();
});

describe('store único compartido', () => {
  it('1. el runner usa el mismo store que la API/WS (misma instancia)', () => {
    const runner = new ActionRunner(makeFakeLoader());
    expect(runner.getVariableStore()).toBe(getVariableStore());
  });

  it('2. toggle vía runner se lee igual vía singleton y emite broadcast con tipo', async () => {
    const cap = captureBroadcast();
    try {
      const runner = new ActionRunner(makeFakeLoader());
      getVariableStore().define({ name: 'vsShared', type: 'bool', value: false });
      const r = await runner.executeAction(
        { id: 'x1', type: 'local.toggle-var', parameters: { name: 'vsShared' } } as any,
        ctx,
      );
      expect(r.success).toBe(true);
      // "API" read (singleton): must see the runner's true.
      expect(getVariableStore().get('vsShared')?.value).toBe(true);
      const changed = cap.sent.filter(([e]) => e === 'variable.changed');
      expect(changed.length).toBe(1);
      expect(changed[0][2]).toBe('variables');
      expect(changed[0][1]).toMatchObject({ name: 'vsShared', value: true, type: 'bool' });
    } finally {
      cap.done();
    }
  });

  it('3. ida y vuelta cruzada sin valores rancios', async () => {
    const runner = new ActionRunner(makeFakeLoader());
    const api = getVariableStore();
    api.define({ name: 'vsPing', type: 'bool', value: false });
    // The API reads first (fills ITS cache with false).
    expect(api.get('vsPing')?.value).toBe(false);
    // The runner changes to true...
    await runner.executeAction(
      { id: 'x2', type: 'local.toggle-var', parameters: { name: 'vsPing' } } as any,
      ctx,
    );
    // ...and the API must see true, not the old stale false.
    expect(getVariableStore().get('vsPing')?.value).toBe(true);
    // And vice versa: the API writes and the runner reads the new value.
    api.set('vsPing', false, { source: 'test' });
    await runner.executeAction(
      { id: 'x3', type: 'local.toggle-var', parameters: { name: 'vsPing' } } as any,
      ctx,
    );
    expect(getVariableStore().get('vsPing')?.value).toBe(true);
  });

  it('4. setVariableStore reemplaza la instancia que ve el runner', () => {
    const runner = new ActionRunner(makeFakeLoader());
    const fresh = new VariableStore(undefined as any);
    setVariableStore(fresh);
    try {
      expect(runner.getVariableStore()).toBe(fresh);
    } finally {
      resetVariableStore();
    }
  });
});
