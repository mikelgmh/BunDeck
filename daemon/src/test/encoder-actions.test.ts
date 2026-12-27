/**
 * encoder-actions.test.ts — Fase 2 (item 232): acciones de dial.
 *
 * Cubre, con el mismo patrón de mocks de CONTROLS/eventos de la Fase 1
 * (streamdeck-detection.test.ts, sin hardware físico):
 * - rotate horario → cw UNA vez con ticks=+n en contexto; antihorario
 *   → ccw con ticks=-n; |n|>1 = una sola ejecución por report con el
 *   total; amount 0 = nada; sin config/sin flujo para la dirección =
 *   nada; índice fuera del modelo = ignorado.
 * - `pressed: true` en contexto cuando se gira con el dial pulsado.
 * - push de encoder: short/long/double/triple resuelven SU pressType y
 *   ejecutan solo el flujo push correspondiente (owner: pulsación
 *   completa tipo tecla; triple vía PressTracker extendido).
 * - Regresión Fase 1: encoder down/up JAMÁS ejecuta botones y las
 *   teclas siguen intactas (button position 0 sembrada a propósito).
 * - Helpers de triggers (forma legacy UI y forma FlowNode de Fase 4),
 *   endpoint POST /api/v1/encoders/press y runner.executeEncoderFlow
 *   con ticks/pressed interpolables en expresiones.
 *
 * El driver se prueba capturando `postEncoderTrigger`/`postPress`
 * (sustituciones de instancia, mismo seam que handleKeyDown en Fase 1):
 * lo que se aserta es la resolución por gesto + contexto que el driver
 * enviaría al camino canónico.
 */
import { describe, it, expect, beforeAll, afterAll, mock } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-encoder-actions-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';
import { encoderDataToNodes, encoderHasTrigger } from '../flow/migrate';
import { handleEncoders } from '../api/encoders';
import { ActionRunner } from '../action-runner';
import type { PluginLoader } from '../plugin-loader';

const PROF = 'enc232-prof';
const PAGE = 'enc232-page';
const BTN0 = 'enc232-btn0';
const ENC0 = 'enc232-enc0';
const ENC1 = 'enc232-enc1';

let db: DatabaseService;
const encPosts: any[] = [];
const btnPosts: any[] = [];
const prev: any = {};

const act = (type: string) => ({ type, parameters: {} });

/** Controles reales (lib 7.9) de un Stream Deck +: 8 botones, 4 encoders, 1 lcd. */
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

function makeFakeDeck(controls: any[]) {
  const handlers = new Map<string, (...args: any[]) => void>();
  const fake: any = {
    CONTROLS: controls,
    modelInfo: { id: 'plus', name: 'Fake plus', controls },
    handlers,
    on(ev: string, cb: (...args: any[]) => void) { handlers.set(ev, cb); },
    removeAllListeners() { handlers.clear(); },
    async fillKeyColor() {},
    async fillKeyBuffer() {},
    async setBrightness() {},
    async close() {},
  };
  return fake;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function seed() {
  if (!db.getProfile(PROF)) {
    db.createProfile({ id: PROF, name: 'Enc232', data: {} } as any);
  }
  if (!db.getPage(PAGE)) {
    db.createPage({
      id: PAGE, profile_id: PROF, name: 'Enc232 Page', order_idx: 0, is_folder: 0,
      parent_id: null, grid_cols: 4, grid_rows: 2, data: {},
    } as any);
  }
  if (!db.getButton(BTN0)) {
    db.createButton({
      id: BTN0, page_id: PAGE, position: 0,
      data: { actions: [act('btn.zero')], pressActions: { click: [act('btn.zero')] }, rules: [] },
    } as any);
  }
  db.upsertEncoder({
    id: ENC0, page_id: PAGE, encoder_index: 0,
    data: {
      label: 'Volumen',
      triggers: {
        cw: [act('enc.cw')],
        ccw: [act('enc.ccw')],
        push: {
          short: [act('enc.push.short')],
          long: [act('enc.push.long')],
          double: [act('enc.push.double')],
          triple: [act('enc.push.triple')],
        },
        touch: [], longTouch: [], swipe: [],
      },
    },
  });
  db.upsertEncoder({
    id: ENC1, page_id: PAGE, encoder_index: 1,
    data: { triggers: { cw: [act('enc1.cw')] } },
  });
}

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  seed();
  const d: any = streamDeckDriver as any;
  prev.streamDeck = d.streamDeck;
  prev.connectedDevice = d.connectedDevice;
  prev.profileId = d.sessionProfileId;
  prev.pageId = d.sessionPageId;
  const fake = makeFakeDeck(plusControls());
  d.streamDeck = fake;
  d.connectedDevice = 'fake-enc232-path';
  d.sessionProfileId = PROF;
  d.sessionPageId = PAGE;
  try {
    db.upsertDeviceSession({
      device_id: 'streamdeck-local', name: 'StreamDeck', kind: 'hardware',
      profile_id: PROF, page_id: PAGE,
    } as any);
  } catch { /* el mock/real ya tienen sesión: manda la memoria del driver */ }
  // Umbrales cortos y deterministas para los tests de temporizado.
  d.getLongPressMs = () => 40;
  d.noteHwActivity = async () => {};
  d.postEncoderTrigger = async (target: any, trigger: string, extra: any) => {
    encPosts.push({
      trigger, pressType: extra?.pressType, ticks: extra?.ticks, pressed: extra?.pressed,
      encoderIndex: target.encoder.encoder_index, pageId: target.page.id,
    });
  };
  d.postPress = async (target: any, pressType: string) => {
    btnPosts.push({ pressType, position: target.button.position });
  };
  d.setupEventHandlers();
  // Tracker recién creado por el primer down: gap corto para la suite.
  d.getEncoderPressTracker().doubleGapMs = 30;
});

afterAll(async () => {
  const d: any = streamDeckDriver as any;
  try { d.encoderPressTracker?.reset(); } catch { /* noop */ }
  try { d.encoderPressed?.clear(); } catch { /* noop */ }
  delete d.postEncoderTrigger;
  delete d.postPress;
  delete d.getLongPressMs;
  delete d.noteHwActivity;
  d.streamDeck = prev.streamDeck ?? null;
  d.connectedDevice = prev.connectedDevice ?? null;
  d.sessionProfileId = prev.profileId ?? null;
  d.sessionPageId = prev.pageId ?? null;
});

function handlers() {
  const fake: any = (streamDeckDriver as any).streamDeck;
  return {
    down: fake.handlers.get('down') as (c: any) => void,
    up: fake.handlers.get('up') as (c: any) => void,
    rotate: fake.handlers.get('rotate') as (c: any, a: number) => void,
  };
}

describe('rotate discreto por report (item 232)', () => {
  it('horario ejecuta cw UNA vez con ticks=+3 (amount>1 no multiplica ejecuciones)', async () => {
    encPosts.length = 0; btnPosts.length = 0;
    handlers().rotate({ type: 'encoder', index: 0 }, 3);
    await sleep(0);
    expect(encPosts).toHaveLength(1);
    expect(encPosts[0]).toMatchObject({ trigger: 'cw', ticks: 3, pressed: false, encoderIndex: 0, pageId: PAGE });
    expect(btnPosts).toEqual([]);
  });

  it('antihorario ejecuta ccw con ticks=-2', async () => {
    encPosts.length = 0;
    handlers().rotate({ type: 'encoder', index: 0 }, -2);
    await sleep(0);
    expect(encPosts).toHaveLength(1);
    expect(encPosts[0]).toMatchObject({ trigger: 'ccw', ticks: -2, pressed: false, encoderIndex: 0 });
  });

  it('amount 0 no ejecuta nada', async () => {
    encPosts.length = 0;
    handlers().rotate({ type: 'encoder', index: 0 }, 0);
    await sleep(0);
    expect(encPosts).toEqual([]);
  });

  it('sin flujo para esa dirección (encoder 1 solo cw): ccw es no-op silencioso', async () => {
    encPosts.length = 0;
    handlers().rotate({ type: 'encoder', index: 1 }, -1);
    await sleep(0);
    expect(encPosts).toEqual([]);
    handlers().rotate({ type: 'encoder', index: 1 }, 1);
    await sleep(0);
    expect(encPosts).toHaveLength(1);
    expect(encPosts[0]).toMatchObject({ trigger: 'cw', encoderIndex: 1 });
  });

  it('encoder sin config (índice 2, en rango) no ejecuta nada ni toca botones', async () => {
    encPosts.length = 0; btnPosts.length = 0;
    handlers().rotate({ type: 'encoder', index: 2 }, 5);
    await sleep(0);
    expect(encPosts).toEqual([]);
    expect(btnPosts).toEqual([]);
  });

  it('índice fuera del modelo conectado (9 de 4) ignorado en rotate y en down/up', async () => {
    encPosts.length = 0; btnPosts.length = 0;
    handlers().rotate({ type: 'encoder', index: 9 }, 1);
    handlers().down({ type: 'encoder', index: 9 });
    handlers().up({ type: 'encoder', index: 9 });
    await sleep(20);
    expect(encPosts).toEqual([]);
    expect(btnPosts).toEqual([]);
  });

  it('pressed=true llega en contexto cuando gira con el dial pulsado', async () => {
    encPosts.length = 0;
    const { down, up, rotate } = handlers();
    down({ type: 'encoder', index: 0 });
    rotate({ type: 'encoder', index: 0 }, 1);
    await sleep(0);
    expect(encPosts).toHaveLength(1);
    expect(encPosts[0]).toMatchObject({ trigger: 'cw', ticks: 1, pressed: true });
    up({ type: 'encoder', index: 0 });
    await sleep(60); // deja resolver el short pendiente: no debe quedar residuo
    encPosts.length = 0;
  });
});

describe('push de encoder: pressType completa sin tocar botones', () => {
  it('short ejecuta solo push.short y jamás el botón en position 0', async () => {
    encPosts.length = 0; btnPosts.length = 0;
    const { down, up } = handlers();
    down({ type: 'encoder', index: 0 });
    up({ type: 'encoder', index: 0 });
    await sleep(80);
    expect(encPosts).toHaveLength(1);
    expect(encPosts[0]).toMatchObject({ trigger: 'push', pressType: 'short', ticks: 0, pressed: false, encoderIndex: 0 });
    expect(btnPosts).toEqual([]);
  });

  it('long ejecuta push.long con pressed=true y el up posterior no repite', async () => {
    encPosts.length = 0; btnPosts.length = 0;
    const { down, up } = handlers();
    down({ type: 'encoder', index: 0 });
    await sleep(90); // > longMs stub (40): dispara con el dial aún pulsado
    up({ type: 'encoder', index: 0 });
    await sleep(20);
    expect(encPosts).toHaveLength(1);
    expect(encPosts[0]).toMatchObject({ trigger: 'push', pressType: 'long', pressed: true });
    expect(btnPosts).toEqual([]);
  });

  it('double ejecuta solo push.double', async () => {
    encPosts.length = 0; btnPosts.length = 0;
    const { down, up } = handlers();
    down({ type: 'encoder', index: 0 }); up({ type: 'encoder', index: 0 });
    down({ type: 'encoder', index: 0 }); up({ type: 'encoder', index: 0 });
    await sleep(80);
    expect(encPosts).toHaveLength(1);
    expect(encPosts[0]).toMatchObject({ trigger: 'push', pressType: 'double', pressed: false });
    expect(btnPosts).toEqual([]);
  });

  it('triple ejecuta solo push.triple', async () => {
    encPosts.length = 0; btnPosts.length = 0;
    const { down, up } = handlers();
    for (let i = 0; i < 3; i++) {
      down({ type: 'encoder', index: 0 });
      up({ type: 'encoder', index: 0 });
    }
    await sleep(30);
    expect(encPosts).toHaveLength(1);
    expect(encPosts[0]).toMatchObject({ trigger: 'push', pressType: 'triple', pressed: false });
    expect(btnPosts).toEqual([]);
  });

  it('regresión: la tecla real en position 0 sigue su camino de siempre', async () => {
    encPosts.length = 0; btnPosts.length = 0;
    const { down, up } = handlers();
    down({ type: 'button', index: 0 });
    up({ type: 'button', index: 0 });
    await sleep(30);
    // Botón sin double/triple configurado: short inmediato por su tracker.
    expect(btnPosts).toEqual([{ pressType: 'short', position: 0 }]);
    expect(encPosts).toEqual([]);
  });
});

describe('helpers de triggers de encoder (migrate)', () => {
  it('acepta forma legacy de UI y forma FlowNode de la Fase 4; filtra enabled=false', () => {
    const data = {
      triggers: {
        cw: [{ type: 'multimedia', parameters: { action: 'volumeup' } }, { type: 'off', enabled: false }],
        ccw: [{ kind: 'action', type: 'multimedia', parameters: { action: 'volumedown' } }],
        push: { triple: [{ type: 'x.y' }] },
      },
    };
    expect(encoderDataToNodes(data, 'cw').nodes).toEqual([
      { kind: 'action', type: 'multimedia', parameters: { action: 'volumeup' } },
    ]);
    expect(encoderDataToNodes(data, 'ccw').nodes).toEqual([
      { kind: 'action', type: 'multimedia', parameters: { action: 'volumedown' } },
    ]);
    expect(encoderHasTrigger(data, { push: 'triple' })).toBe(true);
    expect(encoderHasTrigger(data, { push: 'long' })).toBe(false);
    expect(encoderHasTrigger({}, 'cw')).toBe(false);
    expect(encoderHasTrigger(null, 'cw')).toBe(false);
  });
});

describe('POST /api/v1/encoders/press', () => {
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

  it('cw con ticks/pressed: ejecuta UNA vez con el contexto continuo', async () => {
    const seen: any[] = [];
    const runner = {
      executeEncoderFlow: mock(async (encoder: any, ctx: any) => {
        seen.push({ encoder, ctx });
        return { success: true, runId: 'run-1', cancelled: false, results: [], duration: 1 };
      }),
    };
    const { status, json } = await callPress({
      pageId: PAGE, encoderIndex: 0, trigger: 'cw',
      context: { ticks: 5, pressed: true, source: 'streamdeck', deviceId: 'streamdeck-local' },
    }, runner);
    expect(status).toBe(200);
    expect(json).toMatchObject({ success: true, trigger: 'cw', encoderIndex: 0 });
    expect(seen).toHaveLength(1);
    expect(seen[0].encoder.id).toBe(ENC0);
    expect(seen[0].ctx).toMatchObject({
      encoderIndex: 0, ticks: 5, pressed: true, trigger: 'cw', source: 'streamdeck', pageId: PAGE,
    });
  });

  it('push resuelve pressType; encoder inexistente por página+índice = empty; trigger inválido = 400', async () => {
    const seen: any[] = [];
    const runner = {
      executeEncoderFlow: async (_e: any, ctx: any) => {
        seen.push(ctx);
        return { success: true, runId: 'r', cancelled: false, results: [], duration: 0 };
      },
    };
    const ok = await callPress({ encoderId: ENC0, trigger: 'push', pressType: 'double', context: {} }, runner);
    expect(ok.json).toMatchObject({ trigger: 'push', pressType: 'double' });
    expect(seen[0]).toMatchObject({ pressType: 'double', trigger: 'push', ticks: 0, pressed: false });

    const missing = await callPress({ pageId: PAGE, encoderIndex: 3, trigger: 'ccw', context: { ticks: -1 } }, runner);
    expect(missing.json).toMatchObject({ success: true, empty: true, trigger: 'ccw', encoderIndex: 3 });
    expect(seen).toHaveLength(1); // no ejecutó nada más

    const bad = await callPress({ pageId: PAGE, encoderIndex: 0, trigger: 'spin' }, runner);
    expect(bad.status).toBe(400);
  });
});

describe('runner.executeEncoderFlow (contexto continuo a expresiones)', () => {
  it('cw interpola ticks/pressed/encoderIndex; gesto sin flujo = empty', async () => {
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
          cw: [{ type: 'test.echo', parameters: { msg: 'ticks={{ticks}} pressed={{pressed}} idx={{encoderIndex}}' } }],
          push: { short: [{ kind: 'action', type: 'test.echo', parameters: { msg: 'push-short' } }] },
        },
      },
    };
    const cw = await runner.executeEncoderFlow(encoder, {
      trigger: 'cw', ticks: 3, pressed: true, encoderIndex: 0, pageId: PAGE, source: 'streamdeck', timestamp: Date.now(),
    } as any);
    expect(cw.success).toBe(true);
    // El motor formatea booleanos como sí/no (comportamiento previo).
    expect(echoes).toEqual(['ticks=3 pressed=sí idx=0']);

    const push = await runner.executeEncoderFlow(encoder, {
      trigger: 'push', pressType: 'short', ticks: 0, pressed: false, encoderIndex: 0, pageId: PAGE, timestamp: Date.now(),
    } as any);
    expect(push.success).toBe(true);
    expect(echoes).toEqual(['ticks=3 pressed=sí idx=0', 'push-short']);

    const empty = await runner.executeEncoderFlow(encoder, {
      trigger: 'ccw', ticks: -1, pressed: false, encoderIndex: 0, pageId: PAGE, timestamp: Date.now(),
    } as any);
    expect(empty).toMatchObject({ success: true, empty: true });
    expect(echoes).toHaveLength(2);
  });
});
