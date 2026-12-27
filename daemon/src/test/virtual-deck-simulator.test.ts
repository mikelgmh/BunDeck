/**
 * virtual-deck-simulator.test.ts — item 234: multi-deck + Virtual Deck dev.
 *
 * Covers:
 * - Physical (mock) + virtual coexistence: a press/rotation/tap on each
 *   resolves ITS page/session (deviceId in the execution context) and
 *   painting only happens on ITS connection (physical fake vs virtual capture).
 * - Page isolation between sessions: navigating the virtual one (ws.ts)
 *   does not move the physical session, and vice versa by assignment.
 * - Flag off: no virtual deck (disabled state, connect 404,
 *   leftover cleanup, row out of the unified home).
 * - fillKeyBuffer/fillLcdRegion/fillKeyColor capture (signatures,
 *   minimal content, correct segment) and plus/plus-xl geometry from CONTROLS.
 * - Deterministic script ×2: the same sequence of executions (fetch to the
 *   canonical endpoints captured) and of captured paintings.
 * - LAN guard: an `invite` guest gets 403 on the dev routes.
 *
 * The executed path is the REAL one (driver → PressTracker → postPress/
 * postEncoderTrigger → canonical fetch, captured by a global fetch
 * stub; the canvas render is replaced with right-sized buffers
 * on the virtual instance, same seam as strip-segments.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-virtual234-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { streamDeckDriver, listDeckConnections } from '../hw-driver/streamdeck-driver';
import { VirtualStreamDeck } from '../hw-driver/virtual-streamdeck';
import {
  virtualDeckManager,
  virtualDeckEnabled,
} from '../hw-driver/virtual-deck-manager';
import { handleVirtualDeck } from '../api/virtual-deck';
import { buildUnifiedDevices } from '../api/devices';
import { WebSocketManager } from '../ws';
import { markLanContext } from '../http/lan-guard';

const PROF = 'virt234-prof';
const PAGE_PHYS = 'virt234-page-phys';
const PAGE_VIRT = 'virt234-page-virt';
const PAGE_VIRT2 = 'virt234-page-virt2';

let db: DatabaseService;
const phys = streamDeckDriver as any;
const prevState: any = {};
const fetchCalls: any[] = [];
const physFills = { keys: 0, segments: 0 };
let prevFetch: any;
let prevVirtualFlag: string | undefined;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const act = (type: string) => ({ type, parameters: {} });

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

function makePhysFake() {
  const handlers = new Map<string, (...args: any[]) => void>();
  return {
    CONTROLS: plusControls(),
    modelInfo: { id: 'plus', name: 'Fake plus', controls: plusControls() },
    handlers,
    on(ev: string, cb: (...args: any[]) => void) { handlers.set(ev, cb); },
    removeAllListeners() { handlers.clear(); },
    async fillKeyColor() { physFills.keys++; },
    async fillKeyBuffer() { physFills.keys++; },
    async fillLcdRegion() { physFills.segments++; },
    async fillLcd() { physFills.segments++; },
    async clearPanel() {},
    async setBrightness() {},
    async close() {},
  } as any;
}

function seedEncoder(pageId: string, idx: number, id: string, data: any) {
  db.upsertEncoder({ id, page_id: pageId, encoder_index: idx, data });
}

function seed() {
  if (!db.getProfile(PROF)) db.createProfile({ id: PROF, name: 'Virt234', data: {} } as any);
  for (const [id, name] of [[PAGE_PHYS, 'Phys'], [PAGE_VIRT, 'Virt'], [PAGE_VIRT2, 'Virt2']] as const) {
    if (!db.getPage(id)) {
      db.createPage({
        id, profile_id: PROF, name, order_idx: 0, is_folder: 0,
        parent_id: null, grid_cols: 4, grid_rows: 2, data: {},
      } as any);
    }
  }
  if (!db.getButton('virt234-btn-phys0')) {
    db.createButton({
      id: 'virt234-btn-phys0', page_id: PAGE_PHYS, position: 0,
      data: { actions: [act('phys.zero')], pressActions: { click: [act('phys.zero')] }, rules: [] },
    } as any);
  }
  if (!db.getButton('virt234-btn-virt0')) {
    db.createButton({
      id: 'virt234-btn-virt0', page_id: PAGE_VIRT, position: 0,
      data: { actions: [act('virt.zero')], pressActions: { click: [act('virt.zero')] }, rules: [] },
    } as any);
  }
  if (!db.getButton('virt234-btn-virt1')) {
    db.createButton({
      id: 'virt234-btn-virt1', page_id: PAGE_VIRT, position: 1,
      data: { actions: [act('virt.one')], pressActions: { click: [act('virt.one')] }, rules: [] },
    } as any);
  }
  seedEncoder(PAGE_PHYS, 0, 'virt234-enc-phys0', {
    label: 'PhysVol',
    triggers: { cw: [act('phys.cw')], ccw: [act('phys.ccw')], touch: [act('phys.touch')] },
  });
  seedEncoder(PAGE_VIRT, 0, 'virt234-enc-virt0', {
    label: 'VirtVol',
    triggers: {
      cw: [act('virt.cw')], ccw: [act('virt.ccw')],
      push: { short: [act('virt.push.short')] },
      touch: [act('virt.touch')],
    },
  });
  seedEncoder(PAGE_VIRT, 1, 'virt234-enc-virt1', {
    label: 'Virt1',
    triggers: { touch: [act('virt1.touch')] },
  });
  seedEncoder(PAGE_VIRT2, 0, 'virt234-enc-virt2-0', {
    label: 'Virt2Vol',
    triggers: { cw: [act('virt2.cw')], touch: [act('virt2.touch')] },
  });
  db.setAssignment(PROF, 'streamdeck-local', PAGE_PHYS);
  db.setAssignment(PROF, 'virtual-plus-1', PAGE_VIRT);
  db.setCurrentProfile(PROF);
}

function execSummary(): any[] {
  return fetchCalls.map((c) => {
    const body = c.body ?? {};
    const ctx = body.context ?? {};
    if (String(c.url).includes('/encoders/press')) {
      return {
        kind: 'encoder', trigger: body.trigger, pressType: body.pressType ?? null,
        encoderIndex: body.encoderIndex, ticks: ctx.ticks ?? null,
        pageId: ctx.pageId, deviceId: ctx.deviceId, position: ctx.position ?? null,
      };
    }
    return {
      kind: 'button', pressType: body.pressType ?? null,
      pageId: ctx.pageId, deviceId: ctx.deviceId, position: ctx.position,
    };
  });
}

beforeAll(async () => {
  prevVirtualFlag = process.env.BUNDECK_VIRTUAL_DECK;
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  seed();
  // Previous state of the physical singleton (restored at the end).
  prevState.streamDeck = phys.streamDeck;
  prevState.connectedDevice = phys.connectedDevice;
  prevState.profileId = phys.sessionProfileId;
  prevState.pageId = phys.sessionPageId;
  // Captured canonical fetch (real postPress/postEncoderTrigger).
  prevFetch = (globalThis as any).fetch;
  (globalThis as any).fetch = async (url: string, init: any) => {
    let parsed: any = null;
    try { parsed = JSON.parse(String(init?.body ?? 'null')); } catch { parsed = null; }
    fetchCalls.push({ url: String(url), body: parsed });
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' } as any;
  };
});

afterAll(async () => {
  try { await virtualDeckManager.disconnect(); } catch { /* noop */ }
  try { phys.__resetHwPaintStateForTests(); } catch { /* noop */ }
  delete phys.postPress;
  delete phys.postEncoderTrigger;
  delete phys.noteHwActivity;
  delete phys.getLongPressMs;
  delete phys.generateButtonImage;
  phys.stripCoalesceMs = 120;
  phys.streamDeck = prevState.streamDeck ?? null;
  phys.connectedDevice = prevState.connectedDevice ?? null;
  phys.sessionProfileId = prevState.profileId ?? null;
  phys.sessionPageId = prevState.pageId ?? null;
  process.env.BUNDECK_VIRTUAL_DECK = prevVirtualFlag;
  if (prevFetch) (globalThis as any).fetch = prevFetch;
});

async function setupCoexistence() {
  process.env.BUNDECK_VIRTUAL_DECK = '1';
  expect(virtualDeckEnabled()).toBe(true);
  // Physical: fake injected into the primary (Phase 1-3 pattern).
  const fake = makePhysFake();
  phys.streamDeck = fake;
  phys.connectedDevice = 'fake-phys234-path';
  phys.sessionProfileId = PROF;
  phys.sessionPageId = PAGE_PHYS;
  phys.noteHwActivity = async () => {};
  phys.getLongPressMs = () => 40;
  phys.generateButtonImage = async (_d: any, size: number) => Buffer.alloc((size || 120) * (size || 120) * 3, 3);
  phys.__resetHwPaintStateForTests();
  phys.sessionProfileId = PROF;
  phys.sessionPageId = PAGE_PHYS;
  phys.stripCoalesceMs = 30;
  try {
    db.upsertDeviceSession({
      device_id: 'streamdeck-local', name: 'StreamDeck', kind: 'hardware',
      profile_id: PROF, page_id: PAGE_PHYS,
    } as any);
  } catch { /* noop */ }
  phys.setupEventHandlers();
  // Virtual: real manager with the flag; render replaced with buffers.
  await virtualDeckManager.disconnect().catch(() => {});
  await virtualDeckManager.connect('plus');
  const vdrv: any = virtualDeckManager.getDriver();
  const vdeck = virtualDeckManager.getDeck()!;
  vdrv.noteHwActivity = async () => {};
  vdrv.getLongPressMs = () => 40;
  vdrv.generateButtonImage = async (_d: any, size: number) => Buffer.alloc((size || 120) * (size || 120) * 3, 9);
  vdrv.generateStripSegmentImage = async (_c: any, w = 200, h = 100) => Buffer.alloc(w * h * 3, 7);
  vdrv.stripCoalesceMs = 30;
  vdrv.__resetHwPaintStateForTests();
  await vdrv.setSessionView({ profileId: PROF, pageId: PAGE_VIRT });
  return { fake, vdrv, vdeck };
}

describe('flag apagado: sin virtual', () => {
  it('enabled=false, connect lanza, API mutante 404 y state enabled:false', async () => {
    delete process.env.BUNDECK_VIRTUAL_DECK;
    expect(virtualDeckEnabled()).toBe(false);
    expect(virtualDeckManager.isConnected()).toBe(false);
    await expect(virtualDeckManager.connect('plus')).rejects.toThrow(/disabled/);
    const mkCtx = (p: string, m: string) => ({
      url: new URL(`http://localhost:3001${p}`), method: m, path: p, db,
      services: { wsManager: { broadcast() {} } } as any,
    });
    const st = await handleVirtualDeck(new Request('http://localhost:3001/api/v1/devices/virtual-deck/state'), mkCtx('/api/v1/devices/virtual-deck/state', 'GET') as any);
    const stJson: any = await st!.json();
    expect(stJson.enabled).toBe(false);
    expect(stJson.connected).toBe(false);
    const conn = await handleVirtualDeck(
      new Request('http://localhost:3001/api/v1/devices/virtual-deck/connect', { method: 'POST', body: '{}' }),
      mkCtx('/api/v1/devices/virtual-deck/connect', 'POST') as any,
    );
    expect(conn!.status).toBe(404);
  });

  it('restos stale se limpian y la home unificada no muestra el virtual sin flag', async () => {
    delete process.env.BUNDECK_VIRTUAL_DECK;
    try { db.createDevice({ id: 'virtual-plus-1', name: 'Virtual Deck + (dev)', kind: 'deck', model: 'plus', cols: 4, rows: 2, hw_path: null } as any); } catch { /* already exists */ }
    db.upsertDeviceSession({ device_id: 'virtual-plus-1', name: 'Virtual Deck + (dev)', kind: 'virtual', profile_id: PROF, page_id: PAGE_VIRT } as any);
    const unified = buildUnifiedDevices(db, { wsManager: { getSessions: () => [] } } as any);
    expect(unified.some((d: any) => d.id === 'virtual-plus-1')).toBe(false);
    const removed = virtualDeckManager.cleanupStaleWithoutFlag(db);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(db.getDevice('virtual-plus-1')).toBeFalsy();
    expect(db.getDeviceSession('virtual-plus-1')).toBeFalsy();
  });

  it('invitado LAN (via invite) recibe 403 aunque la feature esté activa', async () => {
    process.env.BUNDECK_VIRTUAL_DECK = '1';
    const req = new Request('http://localhost:3001/api/v1/devices/virtual-deck/state');
    markLanContext(req, { via: 'invite', peerIp: '192.168.1.50' });
    const res = await handleVirtualDeck(req, {
      url: new URL(req.url), method: 'GET', path: '/api/v1/devices/virtual-deck/state', db,
      services: { wsManager: { broadcast() {} } } as any,
    } as any);
    expect(res!.status).toBe(403);
  });
});

describe('VirtualStreamDeck: superficie y captura (sin driver)', () => {
  it('plus: CONTROLS de la librería (8 botones, 4 encoders, tira 800×100) y eventos tipados', async () => {
    const deck = await VirtualStreamDeck.create('plus');
    expect(deck.deviceId).toBe('virtual-plus-1');
    expect(deck.modelInfo.id).toBe('plus');
    expect(deck.buttons).toHaveLength(8);
    expect(deck.encoders).toHaveLength(4);
    expect(deck.getStripGeometry()).toMatchObject({ windowWidth: 800, windowHeight: 100, segmentWidth: 200, numEncoders: 4 });
    const seen: any[] = [];
    deck.on('down', (c: any) => seen.push(['down', c.type, c.index]));
    deck.on('rotate', (c: any, a: number) => seen.push(['rotate', c.type, c.index, a]));
    deck.on('lcdShortPress', (c: any, p: any) => seen.push(['lcdShortPress', c.type, p]));
    deck.buttonDown(3);
    deck.encoderDown(1);
    deck.rotate(2, -3);
    deck.lcdShortPress({ x: 250, y: 40 });
    expect(seen).toEqual([
      ['down', 'button', 3],
      ['down', 'encoder', 1],
      ['rotate', 'encoder', 2, -3],
      ['lcdShortPress', 'lcd-segment', { x: 250, y: 40 }],
    ]);
    expect(deck.encoderIndexAtX(199)).toBe(0);
    expect(deck.encoderIndexAtX(200)).toBe(1);
    expect(deck.encoderIndexAtX(800)).toBeNull();
    await deck.close();
    expect(() => deck.buttonDown(0)).toThrow(/closed/);
  });

  it('plus-xl: 36 botones 9×4, 6 encoders, tira 1200×100 (mismas CONTROLS)', async () => {
    const deck = await VirtualStreamDeck.create('plus-xl');
    expect(deck.deviceId).toBe('virtual-plus-xl-1');
    expect(deck.buttons).toHaveLength(36);
    expect(deck.encoders).toHaveLength(6);
    expect(deck.getGrid()).toEqual({ cols: 9, rows: 4 });
    expect(deck.getStripGeometry()).toMatchObject({ windowWidth: 1200, segmentWidth: 200, numEncoders: 6 });
    await deck.close();
  });

  it('captura: fillKeyBuffer firma+contenido, fillLcdRegion segmento correcto, fillKeyColor y clear', async () => {
    const deck = await VirtualStreamDeck.create('plus');
    const keyBuf = Buffer.alloc(120 * 120 * 3, 5);
    await deck.fillKeyBuffer(2, keyBuf, { format: 'rgb' });
    const k2 = deck.getCapturedKey(2)!;
    expect(k2.len).toBe(120 * 120 * 3);
    expect(k2.buffer![0]).toBe(5);
    expect(k2.buffer![k2.buffer!.length - 1]).toBe(5);
    expect(k2.sig).toMatch(/^[0-9a-f]{16}$/);
    expect(k2.format).toBe('rgb');

    const segBuf = Buffer.alloc(200 * 100 * 3, 7);
    await deck.fillLcdRegion(0, 400, 0, segBuf, { width: 200, height: 100, format: 'rgb' });
    const s2 = deck.getCapturedSegment(2)!;
    expect(s2.x).toBe(400);
    expect(s2.width).toBe(200);
    expect(s2.len).toBe(200 * 100 * 3);
    expect(s2.buffer![0]).toBe(7);
    expect(deck.getCapturedSegment(0)!.sig).toBe('');

    await deck.fillKeyColor(0, 255, 128, 0);
    expect(deck.getCapturedKey(0)!.color).toEqual([255, 128, 0]);
    expect(deck.getCapturedKey(0)!.sig).toBe('color:255,128,0');

    await deck.clearLcdSegment(0);
    expect(deck.getCapturedSegment(2)!.sig).toBe('');
    expect(deck.getCapturedSegment(2)!.buffer).toBeNull();
    await deck.close();
  });
});

describe('coexistencia físico + virtual (multi-deck)', () => {
  let ctx: Awaited<ReturnType<typeof setupCoexistence>>;

  beforeAll(async () => {
    ctx = await setupCoexistence();
  });

  beforeEach(() => {
    fetchCalls.length = 0;
    physFills.keys = 0;
    physFills.segments = 0;
    // No leftover feedback timers between tests (they would repaint on firing).
    try { phys.__resetHwPaintStateForTests(); } catch { /* noop */ }
    phys.sessionProfileId = PROF;
    phys.sessionPageId = PAGE_PHYS;
  });

  it('registro multi-deck: dos conexiones con deviceId/sesión propios', async () => {
    const ids = listDeckConnections().map((d: any) => `${d.getDeviceId()}:${d.deckKind}`);
    expect(ids).toContain('streamdeck-local:physical');
    expect(ids).toContain('virtual-plus-1:virtual');
    expect(ctx.vdrv.getSessionView()).toEqual({ profileId: PROF, pageId: PAGE_VIRT });
    expect(phys.sessionPageId).toBe(PAGE_PHYS);
    expect(db.getDeviceSession('virtual-plus-1')?.page_id).toBe(PAGE_VIRT);
    expect(db.getDeviceSession('streamdeck-local')?.page_id).toBe(PAGE_PHYS);
    // The virtual row exists ONLY with the feature on and marked dev.
    const unified = buildUnifiedDevices(db, { wsManager: { getSessions: () => [] } } as any);
    const vrow = unified.find((d: any) => d.id === 'virtual-plus-1');
    expect(vrow).toBeTruthy();
    expect(vrow.online).toBe(true);
    expect(vrow.source).toBe('hardware');
  });

  it('pulsación en cada deck ejecuta SU página; el pintado no cruza conexiones', async () => {
    const { fake, vdeck } = ctx;
    const physKeysBefore = physFills.keys;
    // Physical: button 0 down/up → short on PAGE_PHYS. (sleep between down/up:
    // the key handler registers the tracker after an await, as in real HW
    // there is physical time between both events.)
    fake.handlers.get('down')({ type: 'button', index: 0 });
    await sleep(10);
    fake.handlers.get('up')({ type: 'button', index: 0 });
    await sleep(30);
    // Virtual: button 1 down/up → short on PAGE_VIRT (different position).
    vdeck.buttonDown(1);
    await sleep(10);
    vdeck.buttonUp(1);
    await sleep(30);
    const execs = execSummary();
    expect(execs).toEqual([
      expect.objectContaining({ kind: 'button', pageId: PAGE_PHYS, deviceId: 'streamdeck-local', position: 0 }),
      expect.objectContaining({ kind: 'button', pageId: PAGE_VIRT, deviceId: 'virtual-plus-1', position: 1 }),
    ]);
    // The virtual one captured its painting (press feedback); the physical one
    // only received ITS feedback (1 key), nothing from the virtual one.
    expect(vdeck.getCapturedKey(1)!.writes).toBeGreaterThan(0);
    expect(physFills.keys).toBeGreaterThanOrEqual(physKeysBefore + 1);
    expect(physFills.keys).toBeLessThanOrEqual(physKeysBefore + 2);
  });

  it('giro y tap de tira en cada deck resuelven SU encoder/página', async () => {
    const { fake, vdeck } = ctx;
    fake.handlers.get('rotate')({ type: 'encoder', index: 0 }, 2);
    fake.handlers.get('lcdShortPress')({ type: 'lcd-segment', index: 0 }, { x: 50, y: 40 });
    await sleep(250); // drains the physical strip coalescing (30 ms)
    const physSegAfterOwn = physFills.segments;
    vdeck.rotate(0, -1);
    vdeck.lcdShortPress({ x: 250, y: 40 }); // PAGE_VIRT segment 1
    await sleep(40);
    expect(execSummary()).toEqual([
      expect.objectContaining({ kind: 'encoder', trigger: 'cw', ticks: 2, pageId: PAGE_PHYS, deviceId: 'streamdeck-local' }),
      expect.objectContaining({ kind: 'encoder', trigger: 'touch', encoderIndex: 0, pageId: PAGE_PHYS, position: { x: 50, y: 40 } }),
      expect.objectContaining({ kind: 'encoder', trigger: 'ccw', ticks: -1, pageId: PAGE_VIRT, deviceId: 'virtual-plus-1' }),
      expect.objectContaining({ kind: 'encoder', trigger: 'touch', encoderIndex: 1, pageId: PAGE_VIRT, position: { x: 250, y: 40 } }),
    ]);
    await sleep(250); // virtual strip coalescing (30 ms) + margin
    // The virtual strip painted ONLY in its capture (ccw/touch segment).
    const seg0 = vdeck.getCapturedSegment(0)!;
    expect(seg0.writes).toBeGreaterThan(0);
    expect(seg0.len).toBe(200 * 100 * 3);
    expect(seg0.buffer![0]).toBe(7);
    // The virtual events added no fills to the physical one.
    expect(physFills.segments).toBe(physSegAfterOwn);
  });

  it('aislamiento: navegar el virtual por ws no mueve al físico', async () => {
    const mgr: any = Object.create(WebSocketManager.prototype);
    mgr.clients = new Map();
    mgr.db = db;
    mgr.broadcast = () => {};
    phys.sessionPageId = PAGE_PHYS;
    phys.sessionProfileId = PROF;
    const res = mgr.navigatePageTo({
      pageId: PAGE_VIRT2,
      targets: { kind: 'devices', ids: ['virtual-plus-1'] },
      updateGlobal: false,
    });
    expect(res.ok).toBe(true);
    await sleep(30);
    expect(ctx.vdrv.getSessionView().pageId).toBe(PAGE_VIRT2);
    expect(phys.sessionPageId).toBe(PAGE_PHYS);
    expect(db.getDeviceSession('virtual-plus-1')?.page_id).toBe(PAGE_VIRT2);
    // And vice versa: navigating the physical one does not move the virtual one.
    const res2 = mgr.navigatePageTo({
      pageId: PAGE_PHYS,
      targets: { kind: 'devices', ids: ['streamdeck-local'] },
      updateGlobal: false,
    });
    expect(res2.ok).toBe(true);
    await sleep(30);
    expect(phys.sessionPageId).toBe(PAGE_PHYS);
    expect(ctx.vdrv.getSessionView().pageId).toBe(PAGE_VIRT2);
    // Restores the ambient view of the rest of the suite.
    await ctx.vdrv.setSessionView({ profileId: PROF, pageId: PAGE_VIRT });
  });
});

describe('guion determinista ×2 (rotate + press + tap)', () => {
  it('misma secuencia de ejecuciones y de pintados en ambas pasadas', async () => {
    const { vdrv, vdeck } = ctxRun();
    const script = [
      { atMs: 0, type: 'rotate', encoderIndex: 0, amount: 2 },
      { atMs: 10, type: 'buttonDown', index: 0 },
      { atMs: 25, type: 'buttonUp', index: 0 },
      { atMs: 40, type: 'lcdShortPress', x: 250, y: 40 },
      { atMs: 55, type: 'encoderDown', encoderIndex: 0 },
      { atMs: 70, type: 'encoderUp', encoderIndex: 0 },
    ] as any[];

    async function runOnce() {
      fetchCalls.length = 0;
      vdeck.resetCaptures();
      vdrv.__resetHwPaintStateForTests();
      await vdrv.setSessionView({ profileId: PROF, pageId: PAGE_VIRT });
      await virtualDeckManager.runScript(script);
      await sleep(250); // push short (immediate) + strip coalescing (30 ms)
      const execs = execSummary();
      const resolved = vdeck.getResolvedLog().map((r) => ({
        control: r.control, index: r.index, trigger: r.trigger ?? null,
        pressType: r.pressType ?? null, ticks: r.ticks ?? null,
      }));
      const seg1 = vdeck.getCapturedSegment(1)!;
      const seg0 = vdeck.getCapturedSegment(0)!;
      return {
        execs, resolved,
        seg1: { sig: seg1.sig, len: seg1.len, first: seg1.buffer?.[0] ?? null },
        seg0: { sig: seg0.sig, len: seg0.len, first: seg0.buffer?.[0] ?? null },
        key0Writes: vdeck.getCapturedKey(0)!.writes,
      };
    }

    function ctxRun() {
      const vdrv2: any = virtualDeckManager.getDriver();
      const vdeck2 = virtualDeckManager.getDeck()!;
      // The previous describe may have left the session on PAGE_VIRT2: pinned
      // in runOnce via setSessionView before each pass.
      return { vdrv: vdrv2, vdeck: vdeck2 };
    }

    const run1 = await runOnce();
    const run2 = await runOnce();
    expect(run1.execs).toEqual([
      expect.objectContaining({ kind: 'encoder', trigger: 'cw', ticks: 2, encoderIndex: 0 }),
      expect.objectContaining({ kind: 'button', pressType: 'short', position: 0 }),
      expect.objectContaining({ kind: 'encoder', trigger: 'touch', encoderIndex: 1, position: { x: 250, y: 40 } }),
      expect.objectContaining({ kind: 'encoder', trigger: 'push', pressType: 'short', encoderIndex: 0 }),
    ]);
    expect(run2).toEqual(run1);
    expect(run1.seg0.len).toBe(200 * 100 * 3);
    expect(run1.seg0.first).toBe(7);
    expect(run1.resolved).toEqual([
      { control: 'encoder', index: 0, trigger: 'cw', pressType: null, ticks: 2 },
      { control: 'button', index: 0, trigger: null, pressType: 'short', ticks: null },
      { control: 'encoder', index: 1, trigger: 'touch', pressType: null, ticks: null },
      { control: 'encoder', index: 0, trigger: 'push', pressType: 'short', ticks: 0 },
    ]);
  });
});

describe('desconexión: la fila efímera desaparece de la home', () => {
  it('disconnect borra fila/sesión/asignaciones y registro multi-deck', async () => {
    process.env.BUNDECK_VIRTUAL_DECK = '1';
    expect(db.getDevice('virtual-plus-1')).toBeTruthy();
    await virtualDeckManager.disconnect();
    expect(virtualDeckManager.isConnected()).toBe(false);
    expect(db.getDevice('virtual-plus-1')).toBeFalsy();
    expect(db.getDeviceSession('virtual-plus-1')).toBeFalsy();
    expect(db.getAssignments(PROF)['virtual-plus-1']).toBeUndefined();
    expect(listDeckConnections().some((d: any) => d.getDeviceId() === 'virtual-plus-1')).toBe(false);
    const unified = buildUnifiedDevices(db, { wsManager: { getSessions: () => [] } } as any);
    expect(unified.some((d: any) => d.id === 'virtual-plus-1')).toBe(false);
  });
});
