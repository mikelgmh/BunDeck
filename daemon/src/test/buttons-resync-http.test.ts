/**
 * buttons-resync-http.test.ts — POST /api/v1/buttons responds WITHOUT
 * synchronously rescanning the DB.
 *
 * Regression: every button write called `resyncButtonAutomations`
 * (a full profiles→pages→buttons sweep) inside the handler, delaying
 * the response — in free mode "Añadir tecla" and dropping actions hung
 * and the browser sometimes aborted (failed to fetch). The handler now
 * uses `scheduleResyncButtonAutomations` (deferred and coalesced).
 *
 * Hermetic in isolation (real DB) and in the full suite (global mock from
 * action-runner.test.ts): it seeds its own profile/page.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-btnhttp-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { PluginLoader } from '../plugin-loader';
import { ActionRunner } from '../action-runner';
import { setupAPIRoutes } from '../api/routes';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let loader: PluginLoader;
let runner: ActionRunner;
let pageId: string;

const noopWs = {
  broadcast: () => {},
  broadcastButtonsReordered: () => {},
  broadcastButtonUpdate: () => {},
  broadcastButtonDeleted: () => {},
};

function req(method: string, url: string, body?: unknown): Request {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  const suffix = Math.random().toString(36).slice(2, 8);
  const db = new DatabaseService();
  const profileId = `prof-${suffix}`;
  pageId = `page-${suffix}`;
  db.createProfile({ id: profileId, name: 'P', data: {} });
  db.createPage({ id: pageId, profile_id: profileId, name: 'Pg', order_idx: 0, is_folder: 0, data: {} } as any);

  loader = new PluginLoader();
  const anyLoader = loader as any;
  try { await anyLoader.watcher?.close(); } catch {}
  anyLoader.watcher = undefined;
  runner = new ActionRunner({} as any);
});

afterAll(() => {
  try { runner.dispose(); } catch {}
  try { (loader as any).dispose?.(); } catch {}
});

describe('POST /api/v1/buttons difiere el resync', () => {
  it('responde 201 sin reescanear en el acto; el resync llega después y una sola vez', async () => {
    let syncCalls = 0;
    let scheduledCalls = 0;
    const origSync = runner.resyncButtonAutomations.bind(runner);
    const origSchedule = runner.scheduleResyncButtonAutomations.bind(runner);
    (runner as any).resyncButtonAutomations = () => { syncCalls++; return origSync(); };
    (runner as any).scheduleResyncButtonAutomations = (...a: any[]) => { scheduledCalls++; return (origSchedule as any)(...a); };
    try {
      const services: any = { wsManager: noopWs, pluginLoader: loader, actionRunner: runner, windowWatcher: {} };
      // Burst like dragging/creating several keys in a row.
      for (let i = 0; i < 3; i++) {
        const res = await setupAPIRoutes(
          req('POST', '/api/v1/buttons', { page_id: pageId, position: 100 + i, data: {} }),
          services,
        );
        expect(res.status).toBe(201);
      }
      // At response time there has been no synchronous rescan yet...
      expect(syncCalls).toBe(0);
      // ...but the deferred rescan was scheduled (coalesced: may be < 3).
      expect(scheduledCalls).toBeGreaterThanOrEqual(1);
      expect(scheduledCalls).toBeLessThanOrEqual(3);
      // And after the delay the rescan happens exactly once.
      await sleep(600);
      expect(syncCalls).toBe(1);
    } finally {
      (runner as any).resyncButtonAutomations = origSync;
      (runner as any).scheduleResyncButtonAutomations = origSchedule;
    }
  });
});
