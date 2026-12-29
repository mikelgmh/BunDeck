/**
 * hw-press-feedback.test.ts — feedback inmediato de pulsación en HW físico.
 *
 * Al pulsar una tecla del Stream Deck, la tecla muestra el icono
 * `check-check` de Lucide sobre fondo #2B5A3A (icono en #86CBA5) durante
 * unos ms, y luego vuelve a su aspecto condicional programado. Solo HW
 * físico: móvil/remoto ya tienen su spinner (vía executingButtons).
 *
 * Cubierto aquí (driver real, HW mockeado, sin HID):
 *  1. Constantes del feedback (icono/colores/duración).
 *  2. `triggerPressFeedback` pinta la firma del feedback en esa tecla.
 *  3. El restore programado invalida la firma y repinta el aspecto
 *     condicional (la tecla vuelve a su label, no se queda en check).
 *  4. Re-pulsación rápida extiende la ventana sin re-escribir el HID.
 *  5. `handleKeyDown` da feedback en tecla con contenido, no en vacía.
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

/** Fake StreamDeck de 5×3 (15 teclas) con conteo de writes por posición. */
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
  // Tecla 0 con contenido ejecutable (short); tecla 1 vacía (sin data útil).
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
  // Sesión HW sobre la página de test (resolvePressTarget la usa).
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
    // Base: pintar la página para tener firmas condicionales.
    await streamDeckDriver.updateFromPage(pageId, { force: true });
    const baseWrites = fake.writes;
    expect(baseWrites).toBe(15);

    await (streamDeckDriver as any).triggerPressFeedback(0);
    // Un write HID más, justo en la tecla 0.
    expect(fake.writes).toBe(baseWrites + 1);
    expect(fake.byKey.get(0)).toBe(2);

    // La firma pintada es la del feedback, no la del aspecto condicional.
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

    // Restore rápido (10 ms) en vez de esperar la ventana real.
    (streamDeckDriver as any).schedulePressFeedbackRestore(0, 10);
    await sleep(350);
    // La tecla vuelve a la firma condicional (un write más en esa posición).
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

    // Segunda pulsación inmediata: solo extiende el timer, sin write extra.
    await (streamDeckDriver as any).triggerPressFeedback(0);
    expect(fake.writes).toBe(afterFirst);

    // Limpieza: restore inmediato para no dejar timers entre tests.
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

    // Tecla 0 (con acción short): el down pinta feedback (+1 write).
    await (streamDeckDriver as any).handleKeyDown(0);
    // handleKeyDown es async con render: esperar al write.
    await sleep(250);
    expect(fake.writes).toBeGreaterThan(baseWrites);

    // Drenar el restore programado por ese down (si no, su repintado caería
    // dentro de la ventana de la tecla vacía y falsearía el conteo).
    (streamDeckDriver as any).schedulePressFeedbackRestore(0, 10);
    await sleep(350);

    // Tecla 1 (vacía): el down NO pinta feedback (sin writes nuevos).
    const beforeEmpty = fake.writes;
    await (streamDeckDriver as any).handleKeyDown(1);
    await sleep(250);
    expect(fake.writes).toBe(beforeEmpty);
  });
});
