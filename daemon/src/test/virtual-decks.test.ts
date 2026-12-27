/**
 * virtual-decks.test.ts — user Virtual Deck definitions (item 241):
 * CRUD over `devices` rows (`virtual-deck-<uuid>`) + per-device
 * settings (`devices.<id>.virtualDeck`), range validation, delete
 * releasing assignments WITHOUT deleting pages, and namespace safety
 * vs physical HW (`streamdeck-local`) / dev simulator (`virtual-plus-1`).
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-virtualdecks-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { handleVirtualDecks } from '../api/virtual-decks';
import { buildUnifiedDevices } from '../api/devices';
import { WebSocketManager } from '../ws';
import { isProductVirtualDeckId, virtualDeckResetKey, virtualDeckSettingsKey, virtualDeckTestKey } from '../virtual-deck-definitions';

let db: DatabaseService;
const PROF = 'prof-vd241';
const PAGE = 'page-vd241';

let onlineNow: string[] = [];
let sentToDevice: Array<{ deviceId: string; message: any }> = [];
let disconnected: string[] = [];

function fakeServices() {
  return {
    wsManager: {
      broadcast: () => {},
      getSessions: () => onlineNow.map((deviceId) => ({ deviceId, connected: true })),
      sendToDevice: (deviceId: string, message: any) => {
        sentToDevice.push({ deviceId, message });
        return true;
      },
      disconnectDevice: (deviceId: string) => {
        disconnected.push(deviceId);
        return 1;
      },
    },
  } as any;
}

async function call(method: string, urlPath: string, body?: any): Promise<{ status: number; body: any }> {
  const req = new Request(`http://localhost:3001${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await handleVirtualDecks(req, {
    url: new URL(req.url),
    method,
    path: urlPath,
    db,
    services: fakeServices(),
  } as any);
  const parsed = res ? await res.clone().json().catch(() => null) : null;
  return { status: res?.status ?? 0, body: parsed };
}

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  db.createProfile({ id: PROF, name: 'Perfil VD241', data: {} });
  db.createPage({ id: PAGE, profile_id: PROF, name: 'VD241 page', order_idx: 0, is_folder: 0, grid_cols: 5, grid_rows: 3, data: {} });
});

describe('virtual-decks: create defaults and identity', () => {
  it('creates a keys deck with server id, suggested name and opt-in defaults', async () => {
    const { status, body: def } = await call('POST', '/api/v1/virtual-decks', {});
    expect(status).toBe(201);
    expect(isProductVirtualDeckId(def.id)).toBe(true);
    expect(def.deviceId).toBe(def.id);
    expect(def.name).toBe('Virtual Deck 1');
    expect(def.kind).toBe('deck');
    expect(def.model).toBe('mk2');
    expect(def.virtualModel).toBe('keys');
    expect([def.cols, def.rows]).toEqual([5, 3]);
    expect(def.enabled).toBe(true);
    expect(def.paused).toBe(false);
    expect(def.autostart).toBe(false); // opt-in OFF by default
    expect(def.opacityRest).toBe(40);
    expect(def.alwaysOnTop).toBe(true);
    expect(def.scale).toBe('M');
    expect(def.scaleFactor).toBe(1);
    expect(db.getDevice(def.id)?.kind).toBe('deck');
  });

  it('creates a plus deck with explicit name and geometry', async () => {
    const { status, body: def } = await call('POST', '/api/v1/virtual-decks', { name: 'Mi Plus', model: 'plus' });
    expect(status).toBe(201);
    expect(def.name).toBe('Mi Plus');
    expect(def.model).toBe('plus');
    expect(def.virtualModel).toBe('plus');
    expect([def.cols, def.rows, def.encoders, def.lcdSegments]).toEqual([4, 2, 4, 1]);
  });

  it('generates unique ids that never collide with physical/simulator ids', async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 3; i += 1) {
      const { body } = await call('POST', '/api/v1/virtual-decks', {});
      ids.add(body.id);
      expect(body.id.startsWith('streamdeck')).toBe(false);
      expect(body.id.startsWith('virtual-plus')).toBe(false);
    }
    expect(ids.size).toBe(3);
  });
});

describe('virtual-decks: validation', () => {
  it('rejects out-of-range opacity, bad scale/model and conflicting enabled/paused', async () => {
    for (const body of [
      { opacityRest: 14 },
      { opacityRest: 91 },
      { opacityRest: 40.5 },
      { opacityRest: '40' },
      { scale: 'XL' },
      { model: 'studio-holographic' },
      { enabled: true, paused: true },
      { name: '   ' },
    ]) {
      const { status } = await call('POST', '/api/v1/virtual-decks', body);
      expect(status).toBe(400);
    }
  });

  it('accepts opacity boundaries 15 and 90', async () => {
    const { body: def } = await call('POST', '/api/v1/virtual-decks', { opacityRest: 15 });
    expect(def.opacityRest).toBe(15);
    const put = await call('PUT', `/api/v1/virtual-decks/${def.id}`, { opacityRest: 90, scale: 'l' });
    expect(put.body.opacityRest).toBe(90);
    expect(put.body.scale).toBe('L');
    expect(put.body.scaleFactor).toBe(1.25);
  });
});

describe('virtual-decks: list, rename, settings persistence', () => {
  it('lists Phase 1/2 hello-provisioned rows with defaults, excluding simulator and hardware', async () => {
    db.createDevice({ id: 'virtual-deck-legacy239', name: 'Virtual Deck', kind: 'deck', model: null, cols: 5, rows: 3, hw_path: null });
    db.createDevice({ id: 'virtual-plus-1', name: 'Simulador dev', kind: 'deck', model: 'plus', cols: 4, rows: 2, hw_path: null });
    const { body: list } = await call('GET', '/api/v1/virtual-decks');
    const ids = list.map((d: any) => d.id);
    expect(ids).toContain('virtual-deck-legacy239');
    expect(ids).not.toContain('virtual-plus-1');
    expect(ids).not.toContain('streamdeck-local');
    const legacy = list.find((d: any) => d.id === 'virtual-deck-legacy239');
    expect(legacy.autostart).toBe(false);
    expect(legacy.opacityRest).toBe(40);
    const sim = await call('GET', '/api/v1/virtual-decks/virtual-plus-1');
    expect(sim.status).toBe(404);
  });

  it('excludes legacy browser-kind hello artifacts from the definitions list (one block per deck)', async () => {
    // Stale artifacts of throwaway Phase 1/2 binary runs: product ids
    // provisioned as `browser` before the deck-kind hello path. They
    // must not render as definitions (nor spawn windows), but stay
    // deletable by id for cleanup.
    db.createDevice({ id: 'virtual-deck-stale-browser', name: 'Virtual Deck', kind: 'browser', model: 'mk2', cols: 5, rows: 3, hw_path: null });
    const { body: list } = await call('GET', '/api/v1/virtual-decks');
    const ids = list.map((d: any) => d.id);
    expect(ids).not.toContain('virtual-deck-stale-browser');
    expect(new Set(ids).size).toBe(ids.length, 'each definition lists exactly once');
    const del = await call('DELETE', '/api/v1/virtual-decks/virtual-deck-stale-browser');
    expect(del.status).toBe(200);
    expect(db.getDevice('virtual-deck-stale-browser')).toBeNull();
  });

  it('renames and persists settings through PUT', async () => {
    const { body: def } = await call('POST', '/api/v1/virtual-decks', { name: 'Antes' });
    const put = await call('PUT', `/api/v1/virtual-decks/${def.id}`, {
      name: 'Después', opacityRest: 55, alwaysOnTop: false, autostart: true, paused: true,
    });
    expect(put.status).toBe(200);
    expect(put.body.name).toBe('Después');
    expect(put.body.opacityRest).toBe(55);
    expect(put.body.alwaysOnTop).toBe(false);
    expect(put.body.autostart).toBe(true);
    expect(put.body.enabled).toBe(false);
    expect(put.body.paused).toBe(true);
    const raw = db.getSetting(virtualDeckSettingsKey(def.id));
    expect(raw).toContain('"opacityRest":55');
    const got = await call('GET', `/api/v1/virtual-decks/${def.id}`);
    expect(got.body.name).toBe('Después');
    expect(got.body.paused).toBe(true);
  });

  it('marks the unified device list rows as virtualDeck with settings', async () => {
    const { body: def } = await call('POST', '/api/v1/virtual-decks', { name: 'Unified VD', paused: true });
    const rows = buildUnifiedDevices(db, fakeServices());
    const row = rows.find((r: any) => r.id === def.id);
    expect(row?.virtualDeck).toBe(true);
    expect(row?.virtualModel).toBe('keys');
    expect(row?.paused).toBe(true);
    expect(row?.online).toBe(false);
  });
});

describe('virtual-decks: windowShown latch (item 245)', () => {
  it('defaults to null (never reported), PUT persists false/true, hello reports true', async () => {
    const { body: def } = await call('POST', '/api/v1/virtual-decks', { name: 'ShownVD' });
    expect(def.windowShown).toBeNull();
    const off = await call('PUT', `/api/v1/virtual-decks/${def.id}`, { windowShown: false });
    expect(off.body.windowShown).toBe(false);
    expect(db.getSetting(virtualDeckSettingsKey(def.id))).toContain('"windowShown":false');
    const bad = await call('PUT', `/api/v1/virtual-decks/${def.id}`, { windowShown: 'yes' });
    expect(bad.status).toBe(400);

    // A virtual-deck hello proves the window is up (same harness as
    // the consumption-ack test below).
    const mgr = Object.create(WebSocketManager.prototype) as WebSocketManager;
    (mgr as any).clients = new Map();
    (mgr as any).db = db;
    (mgr as any).server = null;
    (mgr as any).lastBroadcast = new Map();
    (mgr as any).virtualDeckKeyDelayMs = 0;
    const inbox: any[] = [];
    (mgr as any).clients.set('c-shown', {
      id: 'c-shown',
      ws: { readyState: 1, send: (t: string) => inbox.push(JSON.parse(String(t))), close: () => {} },
      subscriptions: new Set<string>(),
      deviceId: 'pending-hello',
      kind: 'unknown',
      name: null,
      profileId: null,
      pageId: null,
      connectedAt: Date.now(),
      lastSeen: Date.now(),
      source: 'ws',
      ip: '127.0.0.1',
      lanAuthed: true,
    });
    (mgr as any).handleHello('c-shown', { deviceId: def.id, kind: 'virtual-deck', name: def.name, cols: 5, rows: 3 });
    expect(inbox.some((m) => m.type === 'session.state')).toBe(true);
    const got = await call('GET', `/api/v1/virtual-decks/${def.id}`);
    expect(got.body.windowShown).toBe(true);
    // Settings survive the hello write (enabled/opacity untouched).
    expect(got.body.enabled).toBe(true);
    expect(got.body.opacityRest).toBe(40);
  });
});

describe('virtual-decks: test (Probar)', () => {
  it('paused → 409; offline → pending request recorded; online → targeted flash', async () => {
    const { body: def } = await call('POST', '/api/v1/virtual-decks', { name: 'TestVD' });
    const pausedPut = await call('PUT', `/api/v1/virtual-decks/${def.id}`, { paused: true });
    expect(pausedPut.body.paused).toBe(true);
    const denied = await call('POST', `/api/v1/virtual-decks/${def.id}/test`, {});
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe('VIRTUAL_DECK_PAUSED');

    await call('PUT', `/api/v1/virtual-decks/${def.id}`, { enabled: true });
    onlineNow = [];
    const pending = await call('POST', `/api/v1/virtual-decks/${def.id}/test`, {});
    expect(pending.body).toMatchObject({ online: false, pending: true });
    expect(db.getSetting(virtualDeckTestKey(def.id))).toBe(pending.body.testRequestedAt);

    onlineNow = [def.id];
    sentToDevice = [];
    const flashed = await call('POST', `/api/v1/virtual-decks/${def.id}/test`, {});
    expect(flashed.body).toMatchObject({ online: true, flashed: true });
    expect(sentToDevice).toHaveLength(1);
    expect(sentToDevice[0].message.type).toBe('virtualdeck.test');
    onlineNow = [];
  });
});

describe('virtual-decks: reset position and hello consumption ack (review F5/F6)', () => {
  it('POST reset-position records the request and exposes it in the definition', async () => {
    const { body: def } = await call('POST', '/api/v1/virtual-decks', { name: 'ResetVD' });
    const res = await call('POST', `/api/v1/virtual-decks/${def.id}/reset-position`, {});
    expect(res.status).toBe(200);
    expect(res.body.resetRequestedAt).toBeTruthy();
    expect(db.getSetting(virtualDeckResetKey(def.id))).toBe(res.body.resetRequestedAt);
    const got = await call('GET', `/api/v1/virtual-decks/${def.id}`);
    expect(got.body.resetRequestedAt).toBe(res.body.resetRequestedAt);
    const missing = await call('POST', '/api/v1/virtual-decks/virtual-deck-does-not-exist/reset-position', {});
    expect(missing.status).toBe(404);
  });

  it('a virtual-deck hello clears pending test/reset keys (consumption ack)', async () => {
    const { body: def } = await call('POST', '/api/v1/virtual-decks', { name: 'AckVD', model: 'keys' });
    await call('POST', `/api/v1/virtual-decks/${def.id}/test`, {});
    await call('POST', `/api/v1/virtual-decks/${def.id}/reset-position`, {});
    expect(db.getSetting(virtualDeckTestKey(def.id))).toBeTruthy();
    expect(db.getSetting(virtualDeckResetKey(def.id))).toBeTruthy();

    const mgr = Object.create(WebSocketManager.prototype) as WebSocketManager;
    (mgr as any).clients = new Map();
    (mgr as any).db = db;
    (mgr as any).server = null;
    (mgr as any).lastBroadcast = new Map();
    (mgr as any).virtualDeckKeyDelayMs = 0;
    const inbox: any[] = [];
    (mgr as any).clients.set('c-ack', {
      id: 'c-ack',
      ws: { readyState: 1, send: (t: string) => inbox.push(JSON.parse(String(t))), close: () => {} },
      subscriptions: new Set<string>(),
      deviceId: 'pending-hello',
      kind: 'unknown',
      name: null,
      profileId: null,
      pageId: null,
      connectedAt: Date.now(),
      lastSeen: Date.now(),
      source: 'ws',
      ip: '127.0.0.1',
      lanAuthed: true,
    });
    (mgr as any).handleHello('c-ack', { deviceId: def.id, kind: 'virtual-deck', name: def.name, cols: 5, rows: 3 });
    expect(inbox.some((m) => m.type === 'session.state')).toBe(true);
    expect(db.getSetting(virtualDeckTestKey(def.id))).toBeNull();
    expect(db.getSetting(virtualDeckResetKey(def.id))).toBeNull();
  });
});

describe('virtual-decks: delete releases assignments, keeps pages', () => {
  it('removes row/session/settings, releases the screen, never deletes the page', async () => {
    const { body: def } = await call('POST', '/api/v1/virtual-decks', { name: 'Borrable' });
    db.upsertDeviceSession({ device_id: def.id, name: def.name, kind: 'virtual-deck', profile_id: PROF, page_id: PAGE });
    db.setAssignment(PROF, def.id, PAGE);
    expect(db.getAssignments(PROF)[def.id]).toBe(PAGE);
    disconnected = [];

    const del = await call('DELETE', `/api/v1/virtual-decks/${def.id}`);
    expect(del.status).toBe(200);
    expect(del.body.releasedAssignments).toEqual([{ profileId: PROF, pageId: PAGE }]);
    expect(db.getDevice(def.id)).toBeNull();
    expect(db.getAssignments(PROF)[def.id]).toBeUndefined();
    expect(db.getPage(PAGE)).not.toBeNull(); // page survives
    expect(db.getDeviceSession(def.id)).toBeNull();
    expect(db.getSetting(virtualDeckSettingsKey(def.id))).toBeNull();
    expect(disconnected).toContain(def.id);
    expect(db.isDeviceForgotten(def.id)).toBe(true);
    const got = await call('GET', `/api/v1/virtual-decks/${def.id}`);
    expect(got.status).toBe(404);
  });

  it('refuses to delete non-virtual ids through this surface', async () => {
    const hw = await call('DELETE', '/api/v1/virtual-decks/streamdeck-local');
    expect(hw.status).toBe(404);
    const sim = await call('DELETE', '/api/v1/virtual-decks/virtual-plus-1');
    expect(sim.status).toBe(404);
    expect(db.getDevice('virtual-plus-1')).not.toBeNull();
  });
});
