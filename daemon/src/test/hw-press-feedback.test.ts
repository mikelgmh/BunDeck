/**
 * hw-press-feedback.test.ts — immediate press feedback on physical HW.
 *
 * Pressing a Stream Deck key, the key shows the Lucide
 * `check-check` icon over a #2B5A3A background (icon in #86CBA5) for
 * a few ms, then returns to its scheduled conditional look. Physical HW
 * only: phone/remote already have their spinner (via executingButtons).
 *
 * Covered here (real driver, mocked HW, no HID):
 *  1. Feedback constants (icon/colors/duration).
 *  2. `triggerPressFeedback` paints the feedback signature on that key.
 *  3. The scheduled restore invalidates the signature and repaints the
 *     conditional look (the key goes back to its label, not stuck on check).
 *  4. A quick re-press extends the window without rewriting the HID.
 *  5. `handleKeyDown` gives feedback on keys with content, not on empty ones.
 */

import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-hw-feedback-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';
import { getDaemonDisplayEnv } from '../hw-driver/key-display';

let db: DatabaseService;
let profId = '';
let pageId = '';
const tag = Date.now();

/** Fake 5×3 StreamDeck (15 keys) with per-position write counting. */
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
    byKey: new Map<number, number>(),
    failWith: null as Error | null,
    async fillKeyBuffer(idx: number, _buf: Buffer, _opts?: unknown) {
      this.writes += 1;
      this.byKey.set(idx, (this.byKey.get(idx) ?? 0) + 1);
      if (this.failWith) throw this.failWith;
    },
    async fillKeyColor(idx: number, _r: number, _g: number, _b: number) {
      this.writes += 1;
      this.byKey.set(idx, (this.byKey.get(idx) ?? 0) + 1);
      if (this.failWith) throw this.failWith;
    },
    removeAllListeners() {},
    async close() {},
  };
}

let fake: ReturnType<typeof makeFakeDeck>;
let prevStreamDeck: unknown;
let prevSession: { profileId: string | null; pageId: string | null };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  const prof = db.createProfile({ id: `prof-hwfb-${tag}`, name: 'HWFB', data: {} });
  profId = prof.id;
  pageId = `page-hwfb-${tag}`;
  db.createPage({ id: pageId, profile_id: profId, name: 'Deck', order_idx: 0, is_folder: 0, data: {} });
  // Key 0 with runnable content (short); key 1 empty (no useful data).
  db.createButton({
    id: `btn-hwfb-0-${tag}`,
    page_id: pageId,
    position: 0,
    data: {
      label: 'Play',
      icon: 'Play',
      backgroundColor: '#111111',
      textColor: '#ffffff',
      actions: [{ type: 'utility.noop' }],
    },
  } as any);

  prevStreamDeck = (streamDeckDriver as any).streamDeck;
  prevSession = streamDeckDriver.getSessionView();
  fake = makeFakeDeck();
  (streamDeckDriver as any).streamDeck = fake;
  (streamDeckDriver as any).connectedDevice = 'test-deck-feedback';
  streamDeckDriver.__resetHwPaintStateForTests();
  // HW session over the test page (resolvePressTarget uses it).
  (streamDeckDriver as any).sessionProfileId = profId;
  (streamDeckDriver as any).sessionPageId = pageId;
});

afterAll(async () => {
  streamDeckDriver.__resetHwPaintStateForTests();
  (streamDeckDriver as any).streamDeck = prevStreamDeck ?? null;
  (streamDeckDriver as any).connectedDevice = prevStreamDeck ? 'test-deck-feedback' : null;
  try {
    if (prevSession?.profileId && prevSession?.pageId) {
      (streamDeckDriver as any).sessionProfileId = prevSession.profileId;
      (streamDeckDriver as any).sessionPageId = prevSession.pageId;
    } else {
      (streamDeckDriver as any).sessionProfileId = null;
      (streamDeckDriver as any).sessionPageId = null;
    }
  } catch { /* noop */ }
});

describe('HW press feedback (check-check)', () => {
  it('1. constantes del feedback (icono check-check, #2B5A3A / #86CBA5)', () => {
    expect((streamDeckDriver.constructor as any).PRESS_FEEDBACK_ICON).toBe('CheckCheck');
    expect((streamDeckDriver.constructor as any).PRESS_FEEDBACK_BG).toBe('#2B5A3A');
    expect((streamDeckDriver.constructor as any).PRESS_FEEDBACK_FG).toBe('#86CBA5');
    const ms = (streamDeckDriver.constructor as any).PRESS_FEEDBACK_MS;
    expect(ms).toBeGreaterThanOrEqual(200);
    expect(ms).toBeLessThanOrEqual(1000);
  });

  it('2. triggerPressFeedback pinta la firma del feedback en esa tecla', async () => {
    streamDeckDriver.__resetHwPaintStateForTests();
    (streamDeckDriver as any).sessionProfileId = profId;
    (streamDeckDriver as any).sessionPageId = pageId;
    fake.writes = 0;
    fake.byKey.clear();
    fake.failWith = null;
    // Base: paint the page to have conditional signatures.
    await streamDeckDriver.updateFromPage(pageId, { force: true });
    const baseWrites = fake.writes;
    expect(baseWrites).toBe(15);

    await (streamDeckDriver as any).triggerPressFeedback(0);
    // One more HID write, right on key 0.
    expect(fake.writes).toBe(baseWrites + 1);
    expect(fake.byKey.get(0)).toBe(2);

    // The painted signature is the feedback one, not the conditional look's.
    const size = streamDeckDriver.getIconSize();
    const env = getDaemonDisplayEnv();
    const expected = (streamDeckDriver as any).keyContentSig(
      {
        icon: 'CheckCheck',
        backgroundColor: '#2B5A3A',
        textColor: '#86CBA5',
        label: '',
        textTop: '',
        textBottom: '',
        emoji: '',
        iconImage: '',
        backgroundImage: '',
        showTitle: false,
        dynamicValue: '',
        badge: '',
      },
      env,
      size,
    );
    expect((streamDeckDriver as any).paintedKeySigs.get(0)).toBe(expected);
  });

  it('3. el restore repinta el aspecto condicional (vuelve el label)', async () => {
    streamDeckDriver.__resetHwPaintStateForTests();
    (streamDeckDriver as any).sessionProfileId = profId;
    (streamDeckDriver as any).sessionPageId = pageId;
    fake.writes = 0;
    fake.byKey.clear();
    fake.failWith = null;
    await streamDeckDriver.updateFromPage(pageId, { force: true });
    const conditionalSig = (streamDeckDriver as any).paintedKeySigs.get(0);

    await (streamDeckDriver as any).triggerPressFeedback(0);
    const feedbackSig = (streamDeckDriver as any).paintedKeySigs.get(0);
    expect(feedbackSig).not.toBe(conditionalSig);

    // Fast restore (10 ms) instead of waiting out the real window.
    (streamDeckDriver as any).schedulePressFeedbackRestore(0, 10);
    await sleep(350);
    // The key returns to the conditional signature (one more write at that position).
    expect((streamDeckDriver as any).paintedKeySigs.get(0)).toBe(conditionalSig);
    expect((fake.byKey.get(0) ?? 0)).toBeGreaterThanOrEqual(2);
  });

  it('4. re-pulsación rápida extiende sin re-escribir el HID', async () => {
    streamDeckDriver.__resetHwPaintStateForTests();
    (streamDeckDriver as any).sessionProfileId = profId;
    (streamDeckDriver as any).sessionPageId = pageId;
    fake.writes = 0;
    fake.byKey.clear();
    fake.failWith = null;
    await streamDeckDriver.updateFromPage(pageId, { force: true });
    const base = fake.writes;

    await (streamDeckDriver as any).triggerPressFeedback(0);
    const afterFirst = fake.writes;
    expect(afterFirst).toBe(base + 1);

    // Second immediate press: only extends the timer, no extra write.
    await (streamDeckDriver as any).triggerPressFeedback(0);
    expect(fake.writes).toBe(afterFirst);

    // Cleanup: immediate restore so no timers leak between tests.
    (streamDeckDriver as any).schedulePressFeedbackRestore(0, 10);
    await sleep(350);
  });

  it('5. handleKeyDown da feedback con contenido, no en tecla vacía', async () => {
    streamDeckDriver.__resetHwPaintStateForTests();
    (streamDeckDriver as any).sessionProfileId = profId;
    (streamDeckDriver as any).sessionPageId = pageId;
    fake.writes = 0;
    fake.byKey.clear();
    fake.failWith = null;
    await streamDeckDriver.updateFromPage(pageId, { force: true });
    const baseWrites = fake.writes;

    // Key 0 (with a short action): down paints feedback (+1 write).
    await (streamDeckDriver as any).handleKeyDown(0);
    // handleKeyDown is async with render: wait for the write.
    await sleep(250);
    expect(fake.writes).toBeGreaterThan(baseWrites);

    // Drain that down's scheduled restore (otherwise its repaint would land
    // inside the empty key's window and skew the count).
    (streamDeckDriver as any).schedulePressFeedbackRestore(0, 10);
    await sleep(350);

    // Key 1 (empty): down does NOT paint feedback (no new writes).
    const beforeEmpty = fake.writes;
    await (streamDeckDriver as any).handleKeyDown(1);
    await sleep(250);
    expect(fake.writes).toBe(beforeEmpty);
  });
});
