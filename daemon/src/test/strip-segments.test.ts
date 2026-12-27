/**
 * strip-segments.test.ts — Fase 3 (item 233): tira táctil por segmentos.
 *
 * Cubre, con mocks de eventos Julusian como en Fases 1-2 (sin hardware):
 * - lcdShortPress/lcdLongPress/lcdSwipe ejecutan UNA vez el flujo
 *   touch/longTouch/swipe del encoder del segmento (contexto con
 *   encoderIndex, trigger, position y from/to en swipe).
 * - Resolución de segmento por x en los bordes (primero/último/fuera
 *   de rango); sin flujo configurado = no-op.
 * - Contenido del segmento: titleTemplate > label > resumen de
 *   trigger; valueVar crudo o percent con mini-barra (clamp 0..100).
 * - Pintado: fillLcdRegion solo del segmento afectado; caché por
 *   firma (sin cambio = sin write); ráfaga dentro de la ventana de
 *   coalescing = una sola escritura con el último valor; cambio de
 *   página = repintado de todos los segmentos.
 * - Modelos sin tira (sin lcd / pantalla no-tira): ni pintan ni
 *   ejecutan.
 * - API /encoders/press y runner para triggers de tira.
 *
 * `generateStripSegmentImage` se sustituye en la instancia por un
 * buffer RGB del tamaño correcto (la composición canvas real se
 * prueba aparte vía renderStripSegmentCanvas con canvas falso).
 */
import { describe, it, expect, beforeAll, afterAll, mock } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-strip233-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';
import { encoderHasTrigger, encoderDataToNodes } from '../flow/migrate';
import { handleEncoders } from '../api/encoders';
import { ActionRunner } from '../action-runner';
import { getVariableStore } from '../variables/store';
import type { PluginLoader } from '../plugin-loader';

const PROF = 'strip233-prof';
const PAGE = 'strip233-page';
const PAGE2 = 'strip233-page2';
const ENC0 = 'strip233-enc0';
const ENC1 = 'strip233-enc1';

let db: DatabaseService;
const encPosts: any[] = [];
const lcdRegionCalls: any[] = [];
const lcdCalls: any[] = [];
const renderedContents: any[] = [];
const prev: any = {};

const act = (type: string) => ({ type, parameters: {} });

/** Controles reales (lib 7.9) de un Stream Deck +: 8 botones, 4 encoders, 1 lcd. */
function plusControls(): any[] {
  const btns = Array.from({ length: 8 }, (_, i) => ({
    type: 'button', index: i, column: i % 4, row: Math.floor(i / 4),
    feedbackType: 'lcd', pixelSize: { width: 120, height: 120 },
  }));
  const lcd = {
    type: 'lcd-segment', index: 0, id: 0, column: 0, row: 2, columnSpan: 4, rowSpan: 1,
    pixelSize: { width: 800, height: 100 }, drawRegions: true,
  };
  const encs = Array.from({ length: 4 }, (_, i) => ({
    type: 'encoder', index: i, column: i, row: 3, hasLed: false, ledRingSteps: 0,
  }));
  return [...btns, lcd, ...encs];
}

function makeFakeDeck(controls: any[], modelId = 'plus') {
  const handlers = new Map<string, (...args: any[]) => void>();
  const fake: any = {
    CONTROLS: controls,
    modelInfo: { id: modelId, name: `Fake ${modelId}`, controls },
    handlers,
    on(ev: string, cb: (...args: any[]) => void) { handlers.set(ev, cb); },
    removeAllListeners() { handlers.clear(); },
    async fillKeyColor() {},
    async fillKeyBuffer(index: number, buf: any) { return buf; },
    async fillLcdRegion(lcdIndex: number, x: number, y: number, buf: any, opts: any) {
      lcdRegionCalls.push({ lcdIndex, x, y, len: buf?.length, width: opts?.width, height: opts?.height, format: opts?.format });
    },
    async fillLcd(lcdIndex: number, buf: any, opts: any) {
      lcdCalls.push({ lcdIndex, len: buf?.length, format: opts?.format });
    },
    async setBrightness() {},
    async close() {},
  };
  return fake;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const d: any = streamDeckDriver as any;

function seed() {
  if (!db.getProfile(PROF)) db.createProfile({ id: PROF, name: 'Strip233', data: {} } as any);
  for (const [id, name] of [[PAGE, 'Strip Page'], [PAGE2, 'Strip Page 2']] as const) {
    if (!db.getPage(id)) {
      db.createPage({
        id, profile_id: PROF, name, order_idx: 0, is_folder: 0,
        parent_id: null, grid_cols: 4, grid_rows: 2, data: {},
      } as any);
    }
  }
  db.upsertEncoder({
    id: ENC0, page_id: PAGE, encoder_index: 0,
    data: {
      label: 'Volumen',
      triggers: {
        cw: [act('enc.cw')],
        touch: [act('enc.touch')],
        longTouch: [act('enc.longTouch')],
        swipe: [act('enc.swipe')],
      },
      feedback: { titleTemplate: 'Volumen {{vol}}', valueVar: 'vol', format: 'percent' },
    },
  });
  db.upsertEncoder({
    id: ENC1, page_id: PAGE, encoder_index: 1,
    data: {
      label: 'Brillo',
      triggers: { touch: [act('enc1.touch')], swipe: [act('enc1.swipe')] },
      feedback: { valueVar: 'vol', format: 'raw' },
    },
  });
  // Página 2: encoders distintos para el repintado completo.
  for (let i = 0; i < 4; i++) {
    db.upsertEncoder({
      page_id: PAGE2, encoder_index: i,
      data: { label: `P2-${i}`, triggers: { touch: [act('p2.touch')] }, feedback: { valueVar: 'vol' } },
    });
  }
}

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  seed();
  getVariableStore().setSync('vol', 42, {});
  prev.streamDeck = d.streamDeck;
  prev.connectedDevice = d.connectedDevice;
  prev.profileId = d.sessionProfileId;
  prev.pageId = d.sessionPageId;
  const fake = makeFakeDeck(plusControls());
  d.streamDeck = fake;
  d.connectedDevice = 'fake-strip233-path';
  d.sessionProfileId = PROF;
  d.sessionPageId = PAGE;
  try {
    db.upsertDeviceSession({
      device_id: 'streamdeck-local', name: 'StreamDeck', kind: 'hardware',
      profile_id: PROF, page_id: PAGE,
    } as any);
  } catch { /* manda la memoria del driver */ }
  d.noteHwActivity = async () => {};
  d.stripCoalesceMs = 50;
  d.postEncoderTrigger = async (target: any, trigger: string, extra: any) => {
    encPosts.push({
      trigger,
      encoderIndex: target.encoder.encoder_index,
      pageId: target.page.id,
      position: extra?.position,
      from: extra?.from,
      to: extra?.to,
      ticks: extra?.ticks,
    });
  };
  // Render sustituido: buffer correcto sin depender de canvas nativo.
  d.generateStripSegmentImage = async (content: any, w: number, h: number) => {
    renderedContents.push(content);
    return Buffer.alloc(w * h * 3, 7);
  };
  d.setupEventHandlers();
});

afterAll(async () => {
  try { d.__resetHwPaintStateForTests(); } catch { /* noop */ }
  delete d.postEncoderTrigger;
  delete d.noteHwActivity;
  delete d.generateStripSegmentImage;
  d.stripCoalesceMs = 120;
  d.streamDeck = prev.streamDeck ?? null;
  d.connectedDevice = prev.connectedDevice ?? null;
  d.sessionProfileId = prev.profileId ?? null;
  d.sessionPageId = prev.pageId ?? null;
});

function handlers() {
  const fake: any = d.streamDeck;
  return {
    lcdShortPress: fake.handlers.get('lcdShortPress') as (c: any, p: any) => void,
    lcdLongPress: fake.handlers.get('lcdLongPress') as (c: any, p: any) => void,
    lcdSwipe: fake.handlers.get('lcdSwipe') as (c: any, f: any, t: any) => void,
  };
}

describe('resolución de segmento por x (borde/fuera de rango)', () => {
  it('primero, último y fuera de rango', () => {
    expect(d.resolveStripEncoderIndex(0)).toBe(0);
    expect(d.resolveStripEncoderIndex(199)).toBe(0);
    expect(d.resolveStripEncoderIndex(200)).toBe(1);
    expect(d.resolveStripEncoderIndex(799)).toBe(3);
    expect(d.resolveStripEncoderIndex(800)).toBeNull();
    expect(d.resolveStripEncoderIndex(-1)).toBeNull();
    expect(d.resolveStripEncoderIndex(Number.NaN)).toBeNull();
  });

  it('geometría del +: ventana 800×100, segmentos de 200', () => {
    expect(d.getStripGeometry()).toMatchObject({
      lcdIndex: 0, numEncoders: 4, windowWidth: 800, windowHeight: 100,
      segmentWidth: 200, segmentHeight: 100, drawRegions: true,
    });
  });
});

describe('eventos de tira → flujos del encoder del segmento', () => {
  it('lcdShortPress ejecuta touch del encoder correcto con posición', async () => {
    encPosts.length = 0;
    handlers().lcdShortPress({ type: 'lcd-segment', index: 0 }, { x: 250, y: 40 });
    await sleep(10);
    expect(encPosts).toEqual([expect.objectContaining({
      trigger: 'touch', encoderIndex: 1, position: { x: 250, y: 40 }, pageId: PAGE,
    })]);
  });

  it('lcdLongPress ejecuta longTouch con posición', async () => {
    encPosts.length = 0;
    handlers().lcdLongPress({ type: 'lcd-segment', index: 0 }, { x: 50, y: 30 });
    await sleep(10);
    expect(encPosts).toEqual([expect.objectContaining({
      trigger: 'longTouch', encoderIndex: 0, position: { x: 50, y: 30 },
    })]);
  });

  it('lcdSwipe ejecuta swipe con from/to limpios de la lib', async () => {
    encPosts.length = 0;
    handlers().lcdSwipe({ type: 'lcd-segment', index: 0 }, { x: 210, y: 40 }, { x: 390, y: 45 });
    await sleep(10);
    expect(encPosts).toEqual([expect.objectContaining({
      trigger: 'swipe', encoderIndex: 1,
      position: { x: 210, y: 40 }, from: { x: 210, y: 40 }, to: { x: 390, y: 45 },
    })]);
  });

  it('swipe sin posiciones útiles (sin to / from inválido) no ejecuta ni simula desde taps', async () => {
    encPosts.length = 0;
    handlers().lcdSwipe({ type: 'lcd-segment', index: 0 }, { x: 210, y: 40 }, undefined);
    handlers().lcdSwipe({ type: 'lcd-segment', index: 0 }, { x: 'x' }, { x: 390, y: 45 });
    await sleep(10);
    expect(encPosts).toEqual([]);
  });

  it('sin flujo configurado = no-op (encoder 1 sin longTouch; encoder 2 sin config)', async () => {
    encPosts.length = 0;
    handlers().lcdLongPress({ type: 'lcd-segment', index: 0 }, { x: 250, y: 40 });
    handlers().lcdShortPress({ type: 'lcd-segment', index: 0 }, { x: 450, y: 40 });
    await sleep(10);
    expect(encPosts).toEqual([]);
  });

  it('x fuera de rango no ejecuta nada', async () => {
    encPosts.length = 0;
    handlers().lcdShortPress({ type: 'lcd-segment', index: 0 }, { x: 800, y: 40 });
    handlers().lcdShortPress({ type: 'lcd-segment', index: 0 }, { x: -10, y: 40 });
    await sleep(10);
    expect(encPosts).toEqual([]);
  });

  it('control que no es lcd-segment se ignora', async () => {
    encPosts.length = 0;
    handlers().lcdShortPress({ type: 'button', index: 0 }, { x: 50, y: 40 });
    await sleep(10);
    expect(encPosts).toEqual([]);
  });
});

describe('contenido del segmento (resolución pura)', () => {
  const env: any = { vol: 42, vars: { vol: 42 } };

  it('titleTemplate con vars manda; valueVar percent → mini-barra 0..1', () => {
    const c = d.resolveStripSegmentContent(
      { label: 'Volumen', feedback: { titleTemplate: 'Volumen {{vol}}', valueVar: 'vol', format: 'percent' } },
      0, env,
    );
    expect(c.title).toBe('Volumen 42');
    expect(c.valueText).toBe('42');
    expect(c.percent).toBeCloseTo(0.42);
  });

  it('percent se clampea a 0..100; formato crudo sin barra', () => {
    const over = d.resolveStripSegmentContent({ feedback: { valueVar: 'vol', format: 'pct' } }, 0, { vol: 250, vars: {} });
    expect(over.percent).toBe(1);
    const under = d.resolveStripSegmentContent({ feedback: { valueVar: 'vol', format: 'percent' } }, 0, { vol: -5, vars: {} });
    expect(under.percent).toBe(0);
    const raw = d.resolveStripSegmentContent({ feedback: { valueVar: 'vol', format: 'raw' } }, 0, env);
    expect(raw.percent).toBeNull();
    expect(raw.valueText).toBe('42');
  });

  it('fallback de título: label > resumen del primer trigger > Dial N', () => {
    expect(d.resolveStripSegmentContent({ label: 'Brillo' }, 1, env).title).toBe('Brillo');
    expect(d.resolveStripSegmentContent(
      { triggers: { cw: [{ type: 'multimedia.multimedia', parameters: {} }] } }, 2, env,
    ).title).toBe('Multimedia');
    expect(d.resolveStripSegmentContent({}, 3, env).title).toBe('Dial 4');
  });

  it('helpers de triggers aceptan touch/longTouch/swipe (legacy y nodos)', () => {
    const data = {
      triggers: {
        touch: [{ type: 'a.b', parameters: {} }],
        longTouch: [{ kind: 'action', type: 'c.d', parameters: {} }],
        swipe: [{ type: 'off', enabled: false }],
      },
    };
    expect(encoderHasTrigger(data, 'touch')).toBe(true);
    expect(encoderHasTrigger(data, 'longTouch')).toBe(true);
    expect(encoderHasTrigger(data, 'swipe')).toBe(false);
    expect(encoderDataToNodes(data, 'touch').nodes).toEqual([
      { kind: 'action', type: 'a.b', parameters: {} },
    ]);
  });
});

describe('pintado por segmento: región, firma y coalescing', () => {
  it('primera muestra: fillLcdRegion solo del segmento afectado', async () => {
    d.__resetHwPaintStateForTests();
    lcdRegionCalls.length = 0;
    getVariableStore().setSync('vol', 42, {});
    await d.paintStripSegment(1);
    expect(lcdRegionCalls).toHaveLength(1);
    expect(lcdRegionCalls[0]).toMatchObject({
      lcdIndex: 0, x: 200, y: 0, width: 200, height: 100, format: 'rgb', len: 200 * 100 * 3,
    });
    expect(lcdCalls).toEqual([]);
  });

  it('valor sin cambio: no repinta (caché por firma)', async () => {
    const before = lcdRegionCalls.length;
    const wrote = await d.paintStripSegment(1);
    expect(wrote).toBe(0);
    expect(lcdRegionCalls.length).toBe(before);
  });

  it('cambios rápidos dentro de la ventana: UNA escritura con el último valor', async () => {
    // Pinta enc0 una vez (fija lastStripPaintAt), luego ráfaga de vars:
    // las peticiones colapsan y al disparar se resuelve el último valor.
    await d.paintStripSegment(0);
    const before0 = lcdRegionCalls.filter((c: any) => c.x === 0).length;
    renderedContents.length = 0;
    getVariableStore().setSync('vol', 60, {});
    getVariableStore().setSync('vol', 61, {});
    getVariableStore().setSync('vol', 62, {});
    await sleep(140); // > coalesce (50 ms) + margen
    // enc0 escribe UNA vez pese a la ráfaga (enc1 también referencia
    // `vol` en crudo y escribe la suya: x=200 no se cuenta aquí).
    expect(lcdRegionCalls.filter((c: any) => c.x === 0).length).toBe(before0 + 1);
    const lastEnc0 = [...renderedContents].reverse().find((c: any) => String(c.title).startsWith('Volumen'));
    expect(lastEnc0.valueText).toBe('62');
    expect(lastEnc0.title).toBe('Volumen 62');
  });

  it('cambio de variable fuera de ventana repinta solo su segmento', async () => {
    await sleep(80);
    const before = lcdRegionCalls.length;
    getVariableStore().setSync('vol', 63, {});
    await sleep(140);
    const news = lcdRegionCalls.slice(before);
    // enc0 (titleTemplate) y enc1 (valueVar raw) referencian `vol`.
    expect(news.map((c) => c.x).sort()).toEqual([0, 200]);
  });

  it('cambio de página repinta LOS CUATRO segmentos', async () => {
    lcdRegionCalls.length = 0;
    await d.updateFromPage(PAGE2);
    const xs = lcdRegionCalls.map((c) => c.x).sort((a: number, b: number) => a - b);
    expect(xs).toEqual([0, 200, 400, 600]);
    // Restaurar la sesión a PAGE sin repintar (para el resto de suites).
    d.sessionPageId = PAGE;
    d.sessionProfileId = PROF;
    try {
      db.upsertDeviceSession({
        device_id: 'streamdeck-local', name: 'StreamDeck', kind: 'hardware',
        profile_id: PROF, page_id: PAGE,
      } as any);
    } catch { /* noop */ }
    d.__resetHwPaintStateForTests();
    lcdRegionCalls.length = 0;
  });
});

describe('modelos sin tira: ni pintan ni ejecutan', () => {
  it('deck solo-botones (sin lcd ni encoders): geometría null, sin posts ni writes', async () => {
    const fake = makeFakeDeck([
      ...Array.from({ length: 15 }, (_, i) => ({
        type: 'button', index: i, column: i % 5, row: Math.floor(i / 5),
        feedbackType: 'lcd', pixelSize: { width: 72, height: 72 },
      })),
    ], 'original-mk2');
    const realDeck = d.streamDeck;
    d.streamDeck = fake;
    try {
      expect(d.getStripGeometry()).toBeNull();
      expect(d.resolveStripEncoderIndex(100)).toBeNull();
      expect(await d.paintStripSegment(0)).toBe(0);
      d.setupEventHandlers();
      encPosts.length = 0;
      lcdRegionCalls.length = 0;
      fake.handlers.get('lcdShortPress')?.({ type: 'lcd-segment', index: 0 }, { x: 100, y: 50 });
      await sleep(10);
      expect(encPosts).toEqual([]);
      expect(lcdRegionCalls).toEqual([]);
    } finally {
      d.streamDeck = realDeck;
      d.setupEventHandlers();
      d.__resetHwPaintStateForTests();
    }
  });

  it('pantalla no-tira (Galleon 720×384 con encoders): no es segmento-por-encoder', async () => {
    const fake = makeFakeDeck([
      { type: 'encoder', index: 0, column: 0, row: 0 },
      { type: 'encoder', index: 1, column: 2, row: 0 },
      {
        type: 'lcd-segment', index: 0, id: 0, column: 0, row: 1, columnSpan: 3, rowSpan: 1,
        pixelSize: { width: 720, height: 384 }, drawRegions: true,
      },
    ]);
    const realDeck = d.streamDeck;
    d.streamDeck = fake;
    try {
      expect(d.getStripGeometry()).toBeNull();
      expect(await d.paintStripSegment(0)).toBe(0);
    } finally {
      d.streamDeck = realDeck;
    }
  });
});

describe('POST /encoders/press y runner para la tira', () => {
  async function callPress(body: any, runner: any) {
    const req = new Request('http://localhost:3001/api/v1/encoders/press', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const url = new URL(req.url);
    const res = await handleEncoders(req, {
      url, method: 'POST', path: '/api/v1/encoders/press', db,
      services: { actionRunner: runner, wsManager: { broadcast() {} } } as any,
    } as any);
    return { status: (res as any)?.status ?? 200, json: await (res as any)!.json() };
  }

  it('touch pasa position al runner; swipe pasa from/to; trigger inválido 400', async () => {
    const seen: any[] = [];
    const runner = {
      executeEncoderFlow: mock(async (encoder: any, ctx: any) => {
        seen.push({ encoder, ctx });
        return { success: true, runId: 'run-s', cancelled: false, results: [], duration: 1 };
      }),
    };
    const touch = await callPress({
      pageId: PAGE, encoderIndex: 0, trigger: 'touch',
      context: { position: { x: 50, y: 30 }, source: 'streamdeck', deviceId: 'streamdeck-local' },
    }, runner);
    expect(touch.status).toBe(200);
    expect(seen[0].ctx).toMatchObject({
      trigger: 'touch', encoderIndex: 0, position: { x: 50, y: 30 }, source: 'streamdeck',
    });

    const swipe = await callPress({
      pageId: PAGE, encoderIndex: 0, trigger: 'swipe',
      context: { position: { x: 10, y: 50 }, from: { x: 10, y: 50 }, to: { x: 190, y: 50 }, source: 'streamdeck' },
    }, runner);
    expect(swipe.status).toBe(200);
    expect(seen[1].ctx).toMatchObject({
      trigger: 'swipe', from: { x: 10, y: 50 }, to: { x: 190, y: 50 },
    });

    const bad = await callPress({ pageId: PAGE, encoderIndex: 0, trigger: 'pinch' }, runner);
    expect(bad.status).toBe(400);
    expect(seen).toHaveLength(2);
  });

  it('executeEncoderFlow corre touch y swipe una vez; sin flujo = empty', async () => {
    const runner = new ActionRunner({ setActionCallbacks: () => {} } as unknown as PluginLoader);
    const echoes: any[] = [];
    runner.registerAction('test.echo', mock(async (params: any) => {
      echoes.push(params?.msg);
      return { echo: params?.msg ?? 'ok' };
    }));
    await runner.initFlows();
    const encoder = {
      id: ENC0, page_id: PAGE, encoder_index: 0,
      data: {
        triggers: {
          touch: [{ type: 'test.echo', parameters: { msg: 'touch-{{trigger}}' } }],
          swipe: [{ type: 'test.echo', parameters: { msg: 'swipe-{{trigger}}' } }],
        },
      },
    };
    const t = await runner.executeEncoderFlow(encoder, {
      trigger: 'touch', ticks: 0, pressed: false, encoderIndex: 0, pageId: PAGE,
      position: { x: 100, y: 50 }, source: 'streamdeck', timestamp: Date.now(),
    } as any);
    expect(t.success).toBe(true);
    const s = await runner.executeEncoderFlow(encoder, {
      trigger: 'swipe', ticks: 0, pressed: false, encoderIndex: 0, pageId: PAGE,
      from: { x: 0, y: 50 }, to: { x: 200, y: 50 }, source: 'streamdeck', timestamp: Date.now(),
    } as any);
    expect(s.success).toBe(true);
    const empty = await runner.executeEncoderFlow(encoder, {
      trigger: 'longTouch', ticks: 0, pressed: false, encoderIndex: 0, pageId: PAGE, timestamp: Date.now(),
    } as any);
    expect(empty).toMatchObject({ success: true, empty: true });
    expect(echoes).toEqual(['touch-touch', 'swipe-swipe']);
  });

  it('composición canvas del segmento: título, valor y mini-barra (canvas falso)', async () => {
    const texts: Array<{ t: string; x: number; y: number }> = [];
    const fillRects: any[] = [];
    const ctx: any = {
      fillStyle: '', font: '', textAlign: '', textBaseline: '',
      measureText: (t: string) => ({ width: String(t).length * 6 }),
      fillRect: (...a: any[]) => fillRects.push(a),
      fillText: (t: string, x: number, y: number) => texts.push({ t, x, y }),
      beginPath() {}, roundRect() {}, rect() {}, fill() {},
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
      }),
    };
    const fakeCanvasLib = {
      createCanvas: (w: number, h: number) => ({
        width: w, height: h,
        getContext: () => ctx,
      }),
    };
    // renderStripSegmentCanvas es privado: se ejerce vía generateStripSegmentImage
    // sustituyendo el módulo canvas solo si está disponible; la composición
    // en sí se valida llamando al método privado con el canvas falso.
    const canvas = d.renderStripSegmentCanvas(fakeCanvasLib, {
      title: 'Volumen 42', valueText: '42', percent: 0.42, sig: 'x',
    }, 200, 100);
    expect(canvas.width).toBe(200);
    expect(texts.map((t) => t.t)).toEqual(['Volumen 42', '42']);
    expect(fillRects.length).toBeGreaterThan(0);
  });
});
