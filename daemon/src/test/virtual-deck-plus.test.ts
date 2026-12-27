/**
 * virtual-deck-plus.test.ts — GPUI Virtual Deck Plus (item 240), daemon side:
 * `hello` capabilities (model/numEncoders/numLcdSegments) → `devices` row;
 * `virtualdeck.strip` push reusing the pure strip composition (item 233)
 * with ~120 ms coalescing and per-segment signature cache; full repaint on
 * page change; keys-only clients (item 239) receive NO strip; the encoder
 * execution entry point (`POST /api/v1/encoders/press`, item 232) accepts
 * the virtual origin (`source: 'bundeck-virtual-deck'` + own deviceId) with
 * signed ticks / pressed / strip position-from-to, executing once.
 *
 * No real sockets: WebSocketManager via Object.create + fake WS (pattern
 * from virtual-deck.test.ts).
 */
import { describe, it, expect, beforeAll, mock } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-vdplus-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { WebSocketManager } from '../ws';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';
import {
  generateStripSegmentImage as generateStripSegmentImagePure,
  resolveStripSegmentContent as resolveStripSegmentContentPure,
} from '../hw-driver/strip-image';
import { handleEncoders } from '../api/encoders';
import { ActionRunner } from '../action-runner';
import { getVariableStore } from '../variables/store';
import type { PluginLoader } from '../plugin-loader';

let db: DatabaseService;
let uidCounter = 0;
function uid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

const PROF = uid('prof-vdp');
const PAGE1 = uid('page-vdp1');
const PAGE2 = uid('page-vdp2');
const VIDPLUS = 'virtual-deck-plus240';
const VIDKEYS = 'virtual-deck-keys239';
const BTN1 = uid('btn-vdp1');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const act = (type: string) => ({ type, parameters: {} });

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  db.createProfile({ id: PROF, name: 'Perfil VDP', data: {} });
  db.createPage({ id: PAGE1, profile_id: PROF, name: 'VDP Uno', order_idx: 0, is_folder: 0, grid_cols: 4, grid_rows: 2, data: {} } as any);
  db.createPage({ id: PAGE2, profile_id: PROF, name: 'VDP Dos', order_idx: 1, is_folder: 0, grid_cols: 4, grid_rows: 2, data: {} } as any);
  (db as any).createButton({ id: BTN1, page_id: PAGE1, position: 0, data: { label: 'Uno', backgroundColor: '#123456', textColor: '#ffffff', actions: [{ type: 'test.act', parameters: {} }] } });
  db.upsertEncoder({
    page_id: PAGE1, encoder_index: 0,
    data: {
      label: 'Volumen',
      triggers: {
        cw: [act('vdplus.cw')], ccw: [act('vdplus.ccw')],
        touch: [act('vdplus.touch')], swipe: [act('vdplus.swipe')],
        push: { short: [act('vdplus.push')], double: [act('vdplus.push2')] },
      },
      feedback: { titleTemplate: 'Volumen {{vol}}', valueVar: 'vol', format: 'percent' },
    },
  });
  db.upsertEncoder({
    page_id: PAGE1, encoder_index: 1,
    data: { label: 'Brillo', triggers: { ccw: [act('vdplus.ccw1')] }, feedback: { valueVar: 'vol', format: 'raw' } },
  });
  db.upsertEncoder({
    page_id: PAGE1, encoder_index: 2,
    data: { label: 'Fijo2', triggers: { cw: [act('vdplus.cw2')] }, feedback: {} },
  });
  for (let i = 0; i < 4; i++) {
    db.upsertEncoder({
      page_id: PAGE2, encoder_index: i,
      data: { label: `P2-${i}`, triggers: { cw: [act('vdplus.p2')] }, feedback: {} },
    });
  }
  getVariableStore().setSync('vol', 42, {});
  db.setCurrentProfile(PROF);
  db.setCurrentPage(PAGE1);
});

function makeManager(): WebSocketManager {
  const mgr = Object.create(WebSocketManager.prototype) as WebSocketManager;
  (mgr as any).clients = new Map();
  (mgr as any).db = new DatabaseService();
  (mgr as any).server = null;
  (mgr as any).lastBroadcast = new Map();
  (mgr as any).virtualDeckKeyDelayMs = 0;
  (mgr as any).virtualDeckStripDelayMs = 0;
  return mgr;
}

function fakeWs(inbox: any[]): any {
  return {
    readyState: 1,
    send(text: string) { inbox.push(JSON.parse(String(text))); },
    close() {},
  };
}

function addClient(
  mgr: WebSocketManager,
  opts: { clientId: string; deviceId: string; kind: string; pageId?: string | null; numEncoders?: number | null; numLcdSegments?: number | null; model?: string | null },
): { inbox: any[] } {
  const inbox: any[] = [];
  (mgr as any).clients.set(opts.clientId, {
    id: opts.clientId,
    ws: fakeWs(inbox),
    subscriptions: new Set(['profiles', 'pages', 'buttons', 'devices']),
    deviceId: opts.deviceId,
    kind: opts.kind,
    name: opts.deviceId,
    profileId: PROF,
    pageId: opts.pageId ?? PAGE1,
    connectedAt: Date.now(),
    lastSeen: Date.now(),
    source: 'ws',
    ip: '127.0.0.1',
    lanAuthed: true,
    numEncoders: opts.numEncoders ?? null,
    numLcdSegments: opts.numLcdSegments ?? null,
    model: opts.model ?? null,
  });
  db.upsertDeviceSession({
    device_id: opts.deviceId,
    name: opts.deviceId,
    kind: opts.kind,
    profile_id: PROF,
    page_id: opts.pageId ?? PAGE1,
  });
  return { inbox };
}

const stripMessages = (inbox: any[]) => inbox.filter((m) => m.type === 'virtualdeck.strip');
const keysMessages = (inbox: any[]) => inbox.filter((m) => m.type === 'virtualdeck.keys');

describe('virtual-deck plus: hello capabilities and strip push', () => {
  it('plus hello provisions model=plus row and pushes keys + 4 strip segments', async () => {
    const mgr = makeManager();
    const inbox: any[] = [];
    (mgr as any).clients.set('c-plus-hello', {
      id: 'c-plus-hello', ws: fakeWs(inbox), subscriptions: new Set<string>(),
      deviceId: 'pending-hello', kind: 'unknown', name: null,
      profileId: null, pageId: null, connectedAt: Date.now(), lastSeen: Date.now(),
      source: 'ws', ip: '127.0.0.1', lanAuthed: true,
    });
    (mgr as any).handleHello('c-plus-hello', {
      deviceId: VIDPLUS, kind: 'virtual-deck', name: 'Virtual Deck',
      cols: 4, rows: 2, model: 'plus', numEncoders: 4, numLcdSegments: 1,
    });
    const row: any = db.getDevice(VIDPLUS);
    expect(row?.kind).toBe('deck');
    expect(row?.model).toBe('plus');
    expect(Number(row?.cols)).toBe(4);
    expect(Number(row?.rows)).toBe(2);

    await sleep(120);
    expect(keysMessages(inbox).length).toBeGreaterThanOrEqual(1);
    const strips = stripMessages(inbox);
    expect(strips.length).toBe(1);
    const payload = strips[0].payload;
    expect(payload.deviceId).toBe(VIDPLUS);
    expect(payload.pageId).toBe(PAGE1);
    expect(payload.profileId).toBe(PROF);
    expect(payload.segments.length).toBe(4);
    payload.segments.forEach((seg: any, i: number) => {
      expect(seg.index).toBe(i);
      expect(seg.format).toBe('rgb');
      expect(seg.width).toBe(200);
      expect(seg.height).toBe(100);
      expect(Buffer.from(seg.data, 'base64').length).toBe(200 * 100 * 3);
    });
    // Additive fields: configured triggers travel for the local tracker.
    expect(payload.segments[0].triggers).toContain('cw');
    expect(payload.segments[0].triggers).toContain('push:short');
    expect(payload.segments[0].triggers).toContain('push:double');
    expect(payload.segments[0].encoderId).toBeTruthy();
    expect(payload.segments[3].triggers).toEqual([]);
  });

  it('no resend when unchanged; variable change resends only referencing segments', async () => {
    const mgr = makeManager();
    const vd = addClient(mgr, { clientId: 'c-plus-sig', deviceId: VIDPLUS, kind: 'virtual-deck', numEncoders: 4, numLcdSegments: 1, model: 'plus' });
    await mgr.pushVirtualDeckStrip(VIDPLUS);
    await mgr.pushVirtualDeckStrip(VIDPLUS); // identical -> no second send
    expect(stripMessages(vd.inbox).length).toBe(1);
    expect(stripMessages(vd.inbox)[0].payload.segments.length).toBe(4);

    // vol is referenced by encoders 0 (titleTemplate+valueVar) and 1
    // (valueVar); 2 (fixed label) and 3 (unconfigured) must not resend.
    getVariableStore().setSync('vol', 43, {});
    await sleep(120);
    const msgs = stripMessages(vd.inbox);
    expect(msgs.length).toBe(2);
    expect(msgs[1].payload.segments.map((s: any) => s.index)).toEqual([0, 1]);

    // Burst of schedules coalesces; unchanged -> nothing new.
    mgr.scheduleVirtualDeckStrip(VIDPLUS);
    mgr.scheduleVirtualDeckStrip(VIDPLUS);
    mgr.scheduleVirtualDeckStrip(VIDPLUS);
    await sleep(120);
    expect(stripMessages(vd.inbox).length).toBe(2);
  });

  it('page change repaints the whole strip (all segments) of the new page', async () => {
    const mgr = makeManager();
    const vd = addClient(mgr, { clientId: 'c-plus-nav', deviceId: VIDPLUS, kind: 'virtual-deck', pageId: PAGE1, numEncoders: 4, numLcdSegments: 1, model: 'plus' });
    await mgr.pushVirtualDeckStrip(VIDPLUS);
    expect(stripMessages(vd.inbox).length).toBe(1);

    const res = mgr.navigatePageTo({ pageId: PAGE2, originDeviceId: VIDPLUS, targets: { kind: 'devices', ids: [VIDPLUS] } });
    expect(res.ok).toBe(true);
    await sleep(120);
    const msgs = stripMessages(vd.inbox);
    const last = msgs[msgs.length - 1];
    expect(last.payload.pageId).toBe(PAGE2);
    expect(last.payload.segments.length).toBe(4);
    expect(last.payload.segments.map((s: any) => s.index)).toEqual([0, 1, 2, 3]);

    // Encoder CRUD broadcast also re-pushes (signature drops unchanged).
    const before = stripMessages(vd.inbox).length;
    const enc2: any = db.getEncoderByIndex(PAGE2, 2);
    enc2.data = { ...enc2.data, label: 'P2-2 editado' };
    db.updateEncoderComplete(enc2.id, { data: enc2.data });
    mgr.broadcast('encoder.updated', { encoderId: enc2.id, encoder: enc2, pageId: PAGE2, timestamp: Date.now() });
    await sleep(120);
    const after = stripMessages(vd.inbox);
    expect(after.length).toBe(before + 1);
    expect(after[after.length - 1].payload.segments.map((s: any) => s.index)).toEqual([2]);
  });

  it('keys-only client (item 239) receives no strip messages', async () => {
    const mgr = makeManager();
    const vd = addClient(mgr, { clientId: 'c-keys-only', deviceId: VIDKEYS, kind: 'virtual-deck' });
    expect(mgr.virtualDeckStripGeometryFor(VIDKEYS)).toBeNull();
    await mgr.pushVirtualDeckStrip(VIDKEYS); // must be a no-op
    mgr.scheduleVirtualDeckKeys(VIDKEYS);
    await sleep(120);
    expect(stripMessages(vd.inbox).length).toBe(0);
    expect(keysMessages(vd.inbox).length).toBeGreaterThanOrEqual(1);
  });
});

describe('virtual-deck plus: pure strip composition extraction regression', () => {
  it('driver and pure strip functions produce identical content and buffers', async () => {
    const env: any = { vol: 42, vars: { vol: 42 } };
    const data = {
      label: 'Volumen',
      triggers: { cw: [act('x.y')] },
      feedback: { titleTemplate: 'Volumen {{vol}}', valueVar: 'vol', format: 'percent' },
    };
    const geo: any = { lcdIndex: 0, numEncoders: 4, windowWidth: 800, windowHeight: 100, segmentWidth: 200, segmentHeight: 100, drawRegions: true };
    const viaDriver = streamDeckDriver.resolveStripSegmentContent(data, 0, env, geo);
    const viaPure = resolveStripSegmentContentPure(data, 0, env, geo);
    expect(viaPure).toEqual(viaDriver);

    const bufDriver = await streamDeckDriver.generateStripSegmentImage(viaDriver, 200, 100);
    const bufPure = await generateStripSegmentImagePure(viaPure, 200, 100);
    expect(bufPure.length).toBe(200 * 100 * 3);
    expect(bufPure.equals(bufDriver)).toBe(true);
  });
});

describe('virtual-deck plus: encoder entry point accepts the virtual origin', () => {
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

  it('cw from the virtual deck: signed ticks, pressed, source and deviceId reach the runner once', async () => {
    const seen: any[] = [];
    const runner = {
      executeEncoderFlow: mock(async (_encoder: any, ctx: any) => {
        seen.push(ctx);
        return { success: true, runId: 'run-vd', cancelled: false, results: [], duration: 1 };
      }),
    };
    const res = await callPress({
      pageId: PAGE1, encoderIndex: 0, trigger: 'cw',
      context: { ticks: 3, pressed: true, source: 'bundeck-virtual-deck', deviceId: VIDPLUS },
    }, runner);
    expect(res.status).toBe(200);
    expect(seen.length).toBe(1);
    expect(seen[0]).toMatchObject({
      trigger: 'cw', ticks: 3, pressed: true,
      source: 'bundeck-virtual-deck', deviceId: VIDPLUS,
      encoderIndex: 0, pageId: PAGE1,
    });
  });

  it('swipe and push(double) from the virtual deck keep from/to and pressType', async () => {
    const seen: any[] = [];
    const runner = {
      executeEncoderFlow: mock(async (_encoder: any, ctx: any) => {
        seen.push(ctx);
        return { success: true, runId: 'run-vd2', cancelled: false, results: [], duration: 1 };
      }),
    };
    const swipe = await callPress({
      pageId: PAGE1, encoderIndex: 0, trigger: 'swipe',
      context: {
        ticks: 0, pressed: false, source: 'bundeck-virtual-deck', deviceId: VIDPLUS,
        position: { x: 10, y: 50 }, from: { x: 10, y: 50 }, to: { x: 190, y: 50 },
      },
    }, runner);
    expect(swipe.status).toBe(200);
    expect(seen[0]).toMatchObject({
      trigger: 'swipe', source: 'bundeck-virtual-deck', deviceId: VIDPLUS,
      position: { x: 10, y: 50 }, from: { x: 10, y: 50 }, to: { x: 190, y: 50 },
    });

    const push = await callPress({
      pageId: PAGE1, encoderIndex: 0, trigger: 'push', pressType: 'double',
      context: { ticks: 0, pressed: false, source: 'bundeck-virtual-deck', deviceId: VIDPLUS },
    }, runner);
    expect(push.status).toBe(200);
    expect(seen[1]).toMatchObject({ trigger: 'push', pressType: 'double', source: 'bundeck-virtual-deck' });
    expect(seen.length).toBe(2);
  });

  it('real runner executes the virtual cw flow exactly once with its ticks', async () => {
    const runner = new ActionRunner({ setActionCallbacks: () => {} } as unknown as PluginLoader);
    const echoes: any[] = [];
    runner.registerAction('test.vdplus-echo', mock(async (params: any) => {
      echoes.push(params?.msg);
      return { echo: params?.msg ?? 'ok' };
    }));
    await runner.initFlows();
    const encoder: any = {
      id: 'vdplus-enc-real', page_id: PAGE1, encoder_index: 0,
      data: { triggers: { cw: [{ type: 'test.vdplus-echo', parameters: { msg: 'cw-{{ticks}}' } }] } },
    };
    const result = await runner.executeEncoderFlow(encoder, {
      trigger: 'cw', ticks: 3, pressed: true, encoderIndex: 0, pageId: PAGE1,
      source: 'bundeck-virtual-deck', deviceId: VIDPLUS, timestamp: Date.now(),
    } as any);
    expect(result.success).toBe(true);
    expect(echoes).toEqual(['cw-3']);
  });
});
