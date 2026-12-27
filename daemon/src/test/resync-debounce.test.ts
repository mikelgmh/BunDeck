/**
 * resync-debounce.test.ts — the buttons hot path (POST/PUT/DELETE/
 * reorder) must NOT rescan the DB synchronously on every write.
 *
 * `scheduleResyncButtonAutomations` coalesces a burst of N edits
 * (dragging an action onto the grid, moving/resizing in free mode, fast swaps) into
 * a single deferred rescan, so the HTTP response comes back instantly.
 * The synchronous `resyncButtonAutomations` is kept for startup and explicit
 * resync.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-resync-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { ActionRunner } from '../action-runner';

let runner: ActionRunner;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  runner = new ActionRunner({} as any);

  // Data so the rescan has something to walk (2 profiles ×
  // 2 pages × 3 buttons, one with a timer rule). Unique suffix: in the full
  // suite the action-runner.test.ts mock stores are shared.
  const suffix = Math.random().toString(36).slice(2, 8);
  const db = new DatabaseService();
  for (const p of [`p1-${suffix}`, `p2-${suffix}`]) {
    db.createProfile({ id: p, name: `P ${p}`, data: {} });
    for (const g of ['a', 'b']) {
      const pageId = `${p}-${g}`;
      db.createPage({ id: pageId, profile_id: p, name: `Pg ${pageId}`, order_idx: 0, is_folder: 0, data: {} } as any);
      for (let i = 0; i < 3; i++) {
        const data = i === 0
          ? { rules: [{ when: 'timer', every: 60, then: [{ type: 'local.toast', parameters: { text: 't' } }] }] }
          : {};
        db.createButton({ id: `${pageId}-btn${i}`, page_id: pageId, position: i, data } as any);
      }
    }
  }
});

afterAll(() => {
  try { runner.dispose(); } catch {}
});

describe('scheduleResyncButtonAutomations', () => {
  it('coalesca N llamadas rápidas en un solo resync diferido', async () => {
    let calls = 0;
    const orig = runner.resyncButtonAutomations.bind(runner);
    (runner as any).resyncButtonAutomations = () => { calls++; return orig(); };
    try {
      for (let i = 0; i < 5; i++) runner.scheduleResyncButtonAutomations(50);
      // Deferred: returns instantly, no rescan on the spot.
      expect(calls).toBe(0);
      await sleep(300);
      expect(calls).toBe(1);

      // A second wave after the flush schedules exactly one more.
      runner.scheduleResyncButtonAutomations(50);
      runner.scheduleResyncButtonAutomations(50);
      await sleep(300);
      expect(calls).toBe(2);
    } finally {
      (runner as any).resyncButtonAutomations = orig;
    }
  });

  it('resync síncrono sigue disponible (arranque / resync explícito)', () => {
    expect(() => runner.resyncButtonAutomations()).not.toThrow();
  });
});
