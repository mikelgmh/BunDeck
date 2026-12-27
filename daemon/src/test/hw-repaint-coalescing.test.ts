/**
 * hw-repaint-coalescing.test.ts — anti event-loop-blocking for HID repaints.
 *
 * Culprit (daemon/src/hw-driver/streamdeck-driver.ts + ws.ts):
 *  - Every WS `hello` called `refreshHardwareToAssignment` →
 *    `applyProfileAssignment` → `setSessionView` → `updateFromPage`:
 *    a FULL repaint (15 synchronous HID writes; node-hid blocks Bun's
 *    thread) even when the page was already the visible one. With the device failing
 *    (`Cannot write to hid device`), each write is slow → /health (trivial)
 *    took 0.5–2.7 s in bursts → timeouts → reconnection → another hello →
 *    another repaint (spiral).
 *
 * Fix covered here (real driver, mocked HW, no HID):
 *  1. skip-if-same: `applyProfileAssignment` does not repaint when the assigned page
 *     is already painted on this connection (`lastPaintedPageId`).
 *  2. backoff: on `Cannot write to hid device` enter cooldown
 *     (2 s → 4 s → … max 30 s); repaints in cooldown are skipped (counted)
 *     and ONE retry is scheduled, not N hot ones. The repaint aborts
 *     after 2 consecutive HID failures (not 15 serial timeouts).
 *  3. coalescing: N back-to-back `scheduleUpdateFromPage` calls collapse into 1 repaint;
 *     concurrent ones queue at most 1 (already existed, regression-tested here).
 *  4. instrumentation: writes >50 ms and repaints >500 ms → `console.warn`
 *     (the only new spam); counters in `getRepaintStats()`.
 */

import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { claimDataDir, setDataDir } from './helpers/test-data-dir';

// Data-dir isolation between files (see helpers/test-data-dir.ts):
// pinning BUNDECK_DATA_DIR without restoring it redirects other
// files' getDataDir() (e.g. plugin-loader.test.ts, which only pinned the deprecated var)
// while their assertions look at their own TMP → CI-only failures.
const CLAIM = claimDataDir('ld-hw-coalesce-test-');
const TMP = CLAIM.dir;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';
import { WebSocketManager } from '../ws';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Waits for `cond()` to be true (50 ms poll) with a generous timeout.
 * HW repaints render with canvas and the first CI render takes
 * ~2 s (font loading); a fixed `sleep` is racy: if the repaint was still
 * in flight at assert time, `writes` came up short and the remaining writes
 * contaminated the next test (16 instead of 15).
 */
async function waitFor(cond: () => boolean, timeoutMs: number, what: string) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout esperando ${what}`);
    await sleep(50);
  }
}

let db: DatabaseService;
let profId = '';
let pageId = '';

/** Fake 5×3 StreamDeck (15 keys, like the real model). */
function makeFakeDeck() {
  const keyCount = 15;
  const controls = Array.from({ length: keyCount }, (_, i) => ({
    type: 'button',
    column: i % 5,
    row: Math.floor(i / 5),
    pixelSize: { width: 72, height: 72 },
  }));
  return {
    CONTROLS: controls,
    writes: 0,
    failWith: null as Error | null,
    async fillKeyBuffer(_idx: number, _buf: Buffer, _opts?: unknown) {
      this.writes += 1;
      if (this.failWith) throw this.failWith;
    },
    async fillKeyColor(_idx: number, _r: number, _g: number, _b: number) {
      this.writes += 1;
      if (this.failWith) throw this.failWith;
    },
    removeAllListeners() {},
    async close() {},
  };
}

let fake: ReturnType<typeof makeFakeDeck>;
let prevStreamDeck: unknown;
let prevSession: { profileId: string | null; pageId: string | null };

beforeAll(async () => {
  setDataDir(TMP);
  await initDatabase();
  db = new DatabaseService();
  const prof = db.createProfile({ id: `prof-hw-${Date.now()}`, name: 'HW', data: {} });
  profId = prof.id;
  pageId = `page-hw-${Date.now()}`;
  db.createPage({ id: pageId, profile_id: profId, name: 'Deck', order_idx: 0, is_folder: 0, data: {} });
  db.createButton({
    id: `btn-hw-${Date.now()}`,
    page_id: pageId,
    position: 0,
    data: { label: 'A', backgroundColor: '#111111', textColor: '#ffffff' },
  } as any);

  prevStreamDeck = (streamDeckDriver as any).streamDeck;
  prevSession = streamDeckDriver.getSessionView();
  fake = makeFakeDeck();
  (streamDeckDriver as any).streamDeck = fake;
  (streamDeckDriver as any).connectedDevice = 'test-deck';
  streamDeckDriver.__resetHwPaintStateForTests();
});

afterAll(async () => {
  streamDeckDriver.__resetHwPaintStateForTests();
  (streamDeckDriver as any).streamDeck = prevStreamDeck ?? null;
  (streamDeckDriver as any).connectedDevice = prevStreamDeck ? 'test-deck' : null;
  // Restores the previous session so other files are not poisoned (shared process).
  try {
    if (prevSession?.profileId && prevSession?.pageId) {
      (streamDeckDriver as any).sessionProfileId = prevSession.profileId;
      (streamDeckDriver as any).sessionPageId = prevSession.pageId;
    } else {
      (streamDeckDriver as any).sessionProfileId = null;
      (streamDeckDriver as any).sessionPageId = null;
    }
  } catch { /* noop */ }
  // No live intervals: buttons without pc-vitals nor {{vars}} → no polling.
  CLAIM.restore();
  CLAIM.cleanup();
});

describe('HW repaint anti-bloqueo', () => {
  it('1. ráfaga de scheduleUpdateFromPage colapsa en UN repaint', async () => {
    streamDeckDriver.__resetHwPaintStateForTests();
    fake.writes = 0;
    fake.failWith = null;
    for (let i = 0; i < 5; i++) streamDeckDriver.scheduleUpdateFromPage(pageId, 20);
    // No fixed sleep: the first canvas render on CI takes ~2 s.
    // Wait for the repaint to complete (15 writes) before asserting, or the
    // pending writes contaminate test 2. totalRepaints is useless here:
    // it increments when the repaint STARTS, not when it ends.
    await waitFor(() => fake.writes >= 15, 20000, '15 writes del repaint colapsado');
    await sleep(300); // margin to detect a spurious 2nd repaint
    // 15 keys × 1 repaint = 15 writes (not 5×15).
    expect(fake.writes).toBe(15);
    expect(streamDeckDriver.getRepaintStats().totalRepaints).toBe(1);
  }, 30000);

  it('2. applyProfileAssignment no repinta si la página ya es la visible', async () => {
    streamDeckDriver.__resetHwPaintStateForTests();
    fake.writes = 0;
    fake.failWith = null;
    db.setCurrentProfile(profId);
    const first = await streamDeckDriver.applyProfileAssignment(profId, db);
    expect(first).toBe(pageId);
    expect(fake.writes).toBe(15); // painted ("new" connection: lastPainted=null)
    const second = await streamDeckDriver.applyProfileAssignment(profId, db);
    expect(second).toBe(pageId);
    expect(fake.writes).toBe(15); // skipped: same page already painted
    expect(streamDeckDriver.getRepaintStats().skippedSamePage).toBeGreaterThanOrEqual(1);
  }, 30000);

  it('3. ante "Cannot write to hid device": backoff, aborta pronto y reintenta una vez', async () => {
    streamDeckDriver.__resetHwPaintStateForTests();
    fake.writes = 0;
    fake.failWith = new Error('Cannot write to hid device');
    // Repaint with a dead device: aborts after 2 failures (not 3 slow writes)…
    await streamDeckDriver.updateFromPage(pageId, { force: true });
    expect(fake.writes).toBe(2);
    const stats = streamDeckDriver.getRepaintStats();
    expect(stats.coolingDown).toBe(true);
    expect(stats.lastPaintedPageId).toBeNull(); // not counted as painted
    // …subsequent repaints are skipped while hot (fast, no writes)…
    const writesAfterFail = fake.writes;
    await streamDeckDriver.updateFromPage(pageId);
    await streamDeckDriver.updateFromPage(pageId);
    expect(fake.writes).toBe(writesAfterFail);
    expect(streamDeckDriver.getRepaintStats().skippedCooldown).toBeGreaterThanOrEqual(2);
    // …and once it recovers (cooldown over) it paints again.
    fake.failWith = null;
    streamDeckDriver.__resetHwPaintStateForTests(); // simulates the end of the cooldown
    await streamDeckDriver.updateFromPage(pageId, { force: true });
    expect(fake.writes).toBeGreaterThan(writesAfterFail);
    expect(streamDeckDriver.getRepaintStats().lastPaintedPageId).toBe(pageId);
  });

  it('4. refreshHardwareToAssignment limita hellos en ráfaga (throttle WS)', async () => {
    const mgr = Object.create(WebSocketManager.prototype) as WebSocketManager;
    (mgr as any).clients = new Map();
    (mgr as any).db = new DatabaseService();
    (mgr as any).lastHwRefreshAt = 0;
    (mgr as any).lastHwRefreshTarget = null;
    let calls = 0;
    const orig = (streamDeckDriver as any).applyProfileAssignment;
    (streamDeckDriver as any).applyProfileAssignment = async () => { calls += 1; return pageId; };
    try {
      db.setCurrentProfile(profId);
      mgr.refreshHardwareToAssignment(profId);
      mgr.refreshHardwareToAssignment(profId);
      mgr.refreshHardwareToAssignment(profId);
      await sleep(50);
      expect(calls).toBe(1); // 3 back-to-back hellos → a single assignment
    } finally {
      (streamDeckDriver as any).applyProfileAssignment = orig;
    }
  });
});
