/**
 * streamdeck-detection.test.ts — Fase 1 (item 230): detección de modelos
 * Stream Deck + / + XL / Studio / Galleon y fix del bug de pulsación
 * fantasma (informe 229, B.3.2), contra los tipos reales instalados de
 * `@elgato-stream-deck/node@7.9.0` y mocks (sin hardware físico):
 *
 *  (a) `down`/`up` de un control encoder NO llega a
 *      handleKeyDown/handleKeyUp (nil postPress/resolvePressTarget);
 *      `down`/`up` de botón sigue el camino de siempre.
 *  (b) CONTROLS de un + (8 botones + 4 encoders + lcd-segment) con
 *      modelInfo → modelo `plus` (no `neo`), 4 encoders y 1 segmento
 *      en `GET /devices/streamdeck/status`; la fila HW se alinea a plus.
 *  (c) + XL con sus controles/tamaño de icono según la lib
 *      (36 botones 9×4, 112px, 6 encoders, tira 1200×100).
 *  (d) Sin modelInfo: fallback `guessDeckModel` SOLO por ausencia de id
 *      (4×2 → neo histórico); con `MODEL` deprecado se usa ese id.
 *
 * Los controles mock replican `DEVICE_MODEL_INFO` 7.9.0 verificado en el
 * paquete instalado (plus: PID 0x0084, 120px; plus-xl: PID 0x00C6, 112px).
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-sd-detection-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';
import { resolveLiveDeckModelId, DECK_MODELS } from '../devices';
import { alignHardwareRowWithLiveGeometry } from '../api/devices';
import { handleSystem } from '../api/system';

let db: DatabaseService;
let prevStreamDeck: unknown;
let prevDevice: unknown;
let prevView: { profileId: string | null; pageId: string | null };

/** Controles reales (lib 7.9) de un Stream Deck +: 8 botones, 4 encoders, 1 lcd 800×100. */
function plusControls(): any[] {
  const btns = Array.from({ length: 8 }, (_, i) => ({
    type: 'button', index: i, column: i % 4, row: Math.floor(i / 4),
    feedbackType: 'lcd', pixelSize: { width: 120, height: 120 },
  }));
  const lcd = {
    type: 'lcd-segment', index: 0, column: 0, row: 2, columnSpan: 4, rowSpan: 1,
    pixelSize: { width: 800, height: 100 },
  };
  const encs = Array.from({ length: 4 }, (_, i) => ({
    type: 'encoder', index: i, column: i, row: 3, hasLed: false, ledRingSteps: 0,
  }));
  return [...btns, lcd, ...encs];
}

/** Controles reales (lib 7.9) de un + XL: 36 botones 9×4 a 112px, 6 encoders, lcd 1200×100. */
function plusXlControls(): any[] {
  const btns = Array.from({ length: 36 }, (_, i) => ({
    type: 'button', index: i, column: i % 9, row: Math.floor(i / 9),
    feedbackType: 'lcd', pixelSize: { width: 112, height: 112 },
  }));
  const lcd = {
    type: 'lcd-segment', index: 0, column: 0, row: 4, columnSpan: 9, rowSpan: 1,
    pixelSize: { width: 1200, height: 100 },
  };
  const encs = Array.from({ length: 6 }, (_, i) => ({
    type: 'encoder', index: i, column: i, row: 5, hasLed: false, ledRingSteps: 0,
  }));
  return [...btns, lcd, ...encs];
}

function makeFakeDeck(controls: any[], opts?: { modelId?: string; viaModelFieldOnly?: boolean }) {
  const handlers = new Map<string, (...args: any[]) => void>();
  const fake: any = {
    CONTROLS: controls,
    handlers,
    on(ev: string, cb: (...args: any[]) => void) {
      handlers.set(ev, cb);
    },
    removeAllListeners() {
      handlers.clear();
    },
    async fillKeyColor() {},
    async fillKeyBuffer() {},
    async setBrightness() {},
    async close() {},
  };
  if (opts?.modelId && !opts.viaModelFieldOnly) {
    fake.modelInfo = { id: opts.modelId, name: `Fake ${opts.modelId}`, controls };
  }
  if (opts?.modelId) fake.MODEL = opts.modelId;
  return fake;
}

function injectDeck(fake: any): void {
  (streamDeckDriver as any).streamDeck = fake;
  (streamDeckDriver as any).connectedDevice = 'fake-detection-path';
}

function resetHwRow(): void {
  try {
    if (db.getDevice('streamdeck-local')) db.deleteDevice('streamdeck-local');
  } catch { /* noop */ }
  db.createDevice({
    id: 'streamdeck-local', name: 'Stream Deck', kind: 'deck',
    model: null, cols: null, rows: null, hw_path: null,
  } as any);
}

async function callStatus(): Promise<any> {
  const req = new Request('http://localhost:3001/api/v1/devices/streamdeck/status');
  const url = new URL((req as any).url);
  const res = await handleSystem(req, {
    url, method: 'GET', path: '/api/v1/devices/streamdeck/status', db,
    services: { wsManager: { broadcast() {} } } as any,
  } as any);
  return (res as any)!.json();
}

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  prevStreamDeck = (streamDeckDriver as any).streamDeck;
  prevDevice = (streamDeckDriver as any).connectedDevice;
  prevView = streamDeckDriver.getSessionView();
});

afterAll(async () => {
  delete (streamDeckDriver as any).handleKeyDown;
  delete (streamDeckDriver as any).handleKeyUp;
  (streamDeckDriver as any).streamDeck = prevStreamDeck ?? null;
  (streamDeckDriver as any).connectedDevice = prevDevice ?? null;
  try {
    await streamDeckDriver.setSessionView(prevView);
  } catch { /* mejor esfuerzo */ }
});

describe('(a) bug fantasma: encoder down/up ignorado, botón intacto', () => {
  it('down/up de encoder y lcd-segment no disparan handleKeyDown/Up; botón y payload legacy sí', async () => {
    const fake = makeFakeDeck(plusControls(), { modelId: 'plus' });
    injectDeck(fake);
    const downs: number[] = [];
    const ups: number[] = [];
    (streamDeckDriver as any).handleKeyDown = async (i: number) => { downs.push(i); };
    (streamDeckDriver as any).handleKeyUp = async (i: number) => { ups.push(i); };
    try {
      (streamDeckDriver as any).setupEventHandlers();
      const down = fake.handlers.get('down');
      const up = fake.handlers.get('up');
      expect(typeof down).toBe('function');
      expect(typeof up).toBe('function');
      // Encoder pulsado: antes ejecutaba la acción del botón en su índice.
      down({ type: 'encoder', index: 0 });
      up({ type: 'encoder', index: 0 });
      down({ type: 'encoder', index: 3 });
      down({ type: 'lcd-segment', index: 0 });
      expect(downs).toEqual([]);
      expect(ups).toEqual([]);
      // Botón real: camino de siempre.
      down({ type: 'button', index: 3 });
      up({ type: 'button', index: 3 });
      // Compat legacy: número pelado (lib antigua) y objeto sin type.
      down(5);
      down({ index: 2 });
      expect(downs).toEqual([3, 5, 2]);
      expect(ups).toEqual([3]);
    } finally {
      delete (streamDeckDriver as any).handleKeyDown;
      delete (streamDeckDriver as any).handleKeyUp;
    }
  });

  it('lcd* se suscriben desde la Fase 3 (item 233) sin tocar teclas; rotate desde Fase 2 (item 232)', () => {
    const fake = makeFakeDeck(plusControls(), { modelId: 'plus' });
    injectDeck(fake);
    const downs: number[] = [];
    (streamDeckDriver as any).handleKeyDown = async (i: number) => { downs.push(i); };
    try {
      (streamDeckDriver as any).setupEventHandlers();
      // Item 232: rotación suscrita. Item 233: tira suscrita (short/long/
      // swipe). La regresión fantasma sigue intacta: ni encoder down/up
      // ni los eventos lcd llegan jamás a handleKeyDown/Up.
      expect(fake.handlers.has('rotate')).toBe(true);
      expect(fake.handlers.has('lcdShortPress')).toBe(true);
      expect(fake.handlers.has('lcdLongPress')).toBe(true);
      expect(fake.handlers.has('lcdSwipe')).toBe(true);
      fake.handlers.get('lcdShortPress')?.({ type: 'lcd-segment', index: 0 }, { x: 50, y: 50 });
      fake.handlers.get('lcdSwipe')?.({ type: 'lcd-segment', index: 0 }, { x: 10, y: 50 }, { x: 190, y: 50 });
      expect(downs).toEqual([]);
    } finally {
      delete (streamDeckDriver as any).handleKeyDown;
    }
  });
});

describe('(b) detección Stream Deck + (modelInfo manda)', () => {
  it('driver: modelo plus, 8 teclas 4×2, 120px, 4 encoders, 1 segmento', () => {
    injectDeck(makeFakeDeck(plusControls(), { modelId: 'plus' }));
    expect(streamDeckDriver.getModelId()).toBe('plus');
    expect(streamDeckDriver.getNumEncoders()).toBe(4);
    expect(streamDeckDriver.getNumLcdSegments()).toBe(1);
    expect(streamDeckDriver.getKeyCount()).toBe(8);
    expect(streamDeckDriver.getGridGeometry()).toEqual({ cols: 4, rows: 2 });
    expect(streamDeckDriver.getIconSize()).toBe(120);
    expect(resolveLiveDeckModelId(streamDeckDriver.getModelId(), streamDeckDriver.getGridGeometry())).toBe('plus');
  });

  it('status: modelId plus (no neo), numEncoders 4, numLcdSegments 1, campos previos intactos', async () => {
    injectDeck(makeFakeDeck(plusControls(), { modelId: 'plus' }));
    const st = await callStatus();
    expect(st.isConnected).toBe(true);
    expect(st.keyCount).toBe(8);
    expect(st.grid).toEqual({ cols: 4, rows: 2 });
    expect(st.modelId).toBe('plus');
    expect(st.modelGuess).toBe('plus');
    expect(st.numEncoders).toBe(4);
    expect(st.numLcdSegments).toBe(1);
    expect(st.hid).toBeDefined();
    expect(st.conflict).toBeDefined();
  });

  it('alignHardwareRow rellena la fila HW como plus (no neo) con 4×2', () => {
    injectDeck(makeFakeDeck(plusControls(), { modelId: 'plus' }));
    resetHwRow();
    alignHardwareRowWithLiveGeometry(db);
    const row: any = db.getDevice('streamdeck-local');
    expect(row.model).toBe('plus');
    expect(row.cols).toBe(4);
    expect(row.rows).toBe(2);
  });
});

describe('(c) detección Stream Deck + XL', () => {
  it('driver/status: 36 teclas 9×4, 112px, 6 encoders, 1 segmento, modelo plus-xl', async () => {
    injectDeck(makeFakeDeck(plusXlControls(), { modelId: 'plus-xl' }));
    expect(streamDeckDriver.getModelId()).toBe('plus-xl');
    expect(streamDeckDriver.getNumEncoders()).toBe(6);
    expect(streamDeckDriver.getNumLcdSegments()).toBe(1);
    expect(streamDeckDriver.getKeyCount()).toBe(36);
    expect(streamDeckDriver.getGridGeometry()).toEqual({ cols: 9, rows: 4 });
    expect(streamDeckDriver.getIconSize()).toBe(112);
    const model = DECK_MODELS.find((m) => m.id === 'plus-xl');
    expect(model).toMatchObject({ cols: 9, rows: 4, encoders: 6, lcdSegments: 1, vid: 0x0fd9, pid: 0x00c6 });
    const st = await callStatus();
    expect(st.modelId).toBe('plus-xl');
    expect(st.modelGuess).toBe('plus-xl');
    expect(st.numEncoders).toBe(6);
    expect(st.numLcdSegments).toBe(1);
  });
});

describe('(d) fallback sin modelInfo', () => {
  it('sin modelInfo ni MODEL: getModelId null y guess por rejilla (4×2 → neo)', async () => {
    injectDeck(makeFakeDeck(plusControls()));
    expect(streamDeckDriver.getModelId()).toBeNull();
    // Los contadores salen de CONTROLS igualmente.
    expect(streamDeckDriver.getNumEncoders()).toBe(4);
    expect(streamDeckDriver.getNumLcdSegments()).toBe(1);
    expect(resolveLiveDeckModelId(streamDeckDriver.getModelId(), streamDeckDriver.getGridGeometry())).toBe('neo');
    const st = await callStatus();
    expect(st.modelId).toBeNull();
    expect(st.modelGuess).toBe('neo');
    expect(st.numEncoders).toBe(4);
    resetHwRow();
    alignHardwareRowWithLiveGeometry(db);
    const row: any = db.getDevice('streamdeck-local');
    expect(row.model).toBe('neo');
  });

  it('con MODEL deprecado (sin modelInfo) el id manda: plus, no neo', () => {
    injectDeck(makeFakeDeck(plusControls(), { modelId: 'plus', viaModelFieldOnly: true }));
    expect(streamDeckDriver.getModelId()).toBe('plus');
    expect(resolveLiveDeckModelId(streamDeckDriver.getModelId(), streamDeckDriver.getGridGeometry())).toBe('plus');
  });

  it('sin hardware: contadores a 0, modelo null, geometría null', () => {
    (streamDeckDriver as any).streamDeck = null;
    expect(streamDeckDriver.getModelId()).toBeNull();
    expect(streamDeckDriver.getNumEncoders()).toBe(0);
    expect(streamDeckDriver.getNumLcdSegments()).toBe(0);
    expect(streamDeckDriver.getGridGeometry()).toBeNull();
  });
});
