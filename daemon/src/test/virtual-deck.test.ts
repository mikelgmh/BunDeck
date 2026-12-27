/**
 * virtual-deck.test.ts — GPUI Virtual Deck (item 239), daemon side:
 * kind `virtual-deck` → assignable deck row; navigation isolated from
 * physical HW (both ways); `virtualdeck.keys` push after hello /
 * navigation / button.updated with coalescing and signature cache;
 * regression check of the pure `generateButtonImage` extraction.
 *
 * No real sockets: WebSocketManager via Object.create + fake WS that
 * capture sends (pattern from profile-switch-assignments.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-virtualdeck-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { WebSocketManager } from '../ws';
import { normalizeDeviceKind } from '../sessions';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';
import { generateButtonImage as generateButtonImagePure } from '../hw-driver/key-image';
import { getDaemonDisplayEnv } from '../hw-driver/key-display';

let db: DatabaseService;
let uidCounter = 0;
function uid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

const PROF = uid('prof-vd');
const PAGE1 = uid('page-vd1');
const PAGE2 = uid('page-vd2');
const VID = 'virtual-deck-test239';
const HWID = 'streamdeck-local';
const BTN1 = uid('btn-vd1');
const BTN2 = uid('btn-vd2');

let hwRepaints = 0;
let hwSetView = 0;
const origSchedule = (streamDeckDriver as any).scheduleUpdateFromPage;
const origSetView = (streamDeckDriver as any).setSessionView;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  db.createProfile({ id: PROF, name: 'Perfil VD', data: {} });
  db.createPage({ id: PAGE1, profile_id: PROF, name: 'VD Uno', order_idx: 0, is_folder: 0, data: {} });
  db.createPage({ id: PAGE2, profile_id: PROF, name: 'VD Dos', order_idx: 1, is_folder: 0, data: {} });
  (db as any).createButton({ id: BTN1, page_id: PAGE1, position: 0, data: { label: 'Uno', icon: '', backgroundColor: '#123456', textColor: '#ffffff', actions: [{ type: 'test.act', parameters: {} }] } });
  (db as any).createButton({ id: BTN2, page_id: PAGE1, position: 1, data: { label: 'Dos', icon: '', backgroundColor: '#654321', textColor: '#ffffff' } });
  (db as any).createButton({ id: uid('btn-vd3'), page_id: PAGE2, position: 0, data: { label: 'Tres', icon: '', backgroundColor: '#222222', textColor: '#eeeeee' } });
  db.setCurrentProfile(PROF);
  db.setCurrentPage(PAGE1);
  (streamDeckDriver as any).scheduleUpdateFromPage = () => { hwRepaints += 1; };
  (streamDeckDriver as any).setSessionView = async () => { hwSetView += 1; };
});

afterAll(() => {
  (streamDeckDriver as any).scheduleUpdateFromPage = origSchedule;
  (streamDeckDriver as any).setSessionView = origSetView;
});

function makeManager(): WebSocketManager {
  const mgr = Object.create(WebSocketManager.prototype) as WebSocketManager;
  (mgr as any).clients = new Map();
  (mgr as any).db = new DatabaseService();
  (mgr as any).server = null;
  (mgr as any).lastBroadcast = new Map();
  (mgr as any).virtualDeckKeyDelayMs = 0;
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
  opts: { clientId: string; deviceId: string; kind: string; profileId?: string | null; pageId?: string | null },
): { inbox: any[] } {
  const inbox: any[] = [];
  (mgr as any).clients.set(opts.clientId, {
    id: opts.clientId,
    ws: fakeWs(inbox),
    subscriptions: new Set(['profiles', 'pages', 'buttons', 'devices']),
    deviceId: opts.deviceId,
    kind: opts.kind,
    name: opts.deviceId,
    profileId: opts.profileId ?? PROF,
    pageId: opts.pageId ?? PAGE1,
    connectedAt: Date.now(),
    lastSeen: Date.now(),
    source: 'ws',
    ip: '127.0.0.1',
    lanAuthed: true,
  });
  db.upsertDeviceSession({
    device_id: opts.deviceId,
    name: opts.deviceId,
    kind: opts.kind,
    profile_id: opts.profileId ?? PROF,
    page_id: opts.pageId ?? PAGE1,
  });
  return { inbox };
}

function keysMessages(inbox: any[]): any[] {
  return inbox.filter((m) => m.type === 'virtualdeck.keys');
}

describe('virtual-deck: identity and device row', () => {
  it('normalizeDeviceKind recognizes virtual-deck (and aliases)', () => {
    expect(normalizeDeviceKind('virtual-deck')).toBe('virtual-deck');
    expect(normalizeDeviceKind('VirtualDeck')).toBe('virtual-deck');
    expect(normalizeDeviceKind('virtual')).toBe('virtual-deck');
    expect(normalizeDeviceKind('hardware')).toBe('hardware');
  });

  it('ensureDeviceRow creates a kind=deck "Virtual Deck" row with geometry', () => {
    const mgr = makeManager();
    const id = `virtual-deck-${uid('row')}`;
    expect(mgr.ensureDeviceRow(id, 'virtual-deck', null, { cols: 5, rows: 3 })).toBe(true);
    const row: any = db.getDevice(id);
    expect(row?.kind).toBe('deck');
    expect(row?.name).toBe('Virtual Deck');
    expect(Number(row?.cols)).toBe(5);
    expect(Number(row?.rows)).toBe(3);
    // Idempotent: does not recreate or overwrite.
    expect(mgr.ensureDeviceRow(id, 'virtual-deck', 'Otro')).toBe(false);
    expect((db.getDevice(id) as any)?.name).toBe('Virtual Deck');
  });

  it('virtual hello provisions the row and pushes the keys', async () => {
    const mgr = makeManager();
    const inbox: any[] = [];
    (mgr as any).clients.set('c-hello', {
      id: 'c-hello',
      ws: fakeWs(inbox),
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
    (mgr as any).handleHello('c-hello', { deviceId: VID, kind: 'virtual-deck', name: 'Virtual Deck', cols: 5, rows: 3 });
    const state = inbox.find((m) => m.type === 'session.state');
    expect(state?.payload.deviceId).toBe(VID);
    expect(state?.payload.kind).toBe('virtual-deck');
    const row: any = db.getDevice(VID);
    expect(row?.kind).toBe('deck');
    expect(Number(row?.cols)).toBe(5);
    await sleep(60);
    const msgs = keysMessages(inbox);
    expect(msgs.length).toBe(1);
    expect(msgs[0].payload.deviceId).toBe(VID);
    expect(msgs[0].payload.pageId).toBe(PAGE1);
    expect(msgs[0].payload.profileId).toBe(PROF);
    expect(msgs[0].payload.keys.length).toBe(2);
    const k0 = msgs[0].payload.keys[0];
    expect(k0.position).toBe(0);
    expect(k0.format).toBe('rgb');
    expect(k0.width).toBe(144);
    expect(k0.height).toBe(144);
    expect(Buffer.from(k0.data, 'base64').length).toBe(144 * 144 * 3);
    expect(k0.buttonId).toBe(BTN1);
    expect(Array.isArray(k0.triggers)).toBe(true);
    expect(k0.triggers).toContain('short');
  });
});

describe('virtual-deck: navigation isolated from physical HW', () => {
  it('navigating the virtual does NOT repaint or set the physical session', async () => {
    const mgr = makeManager();
    const vd = addClient(mgr, { clientId: 'c-vd', deviceId: VID, kind: 'virtual-deck' });
    addClient(mgr, { clientId: 'c-hw', deviceId: HWID, kind: 'hardware' });
    const beforeR = hwRepaints;
    const beforeS = hwSetView;
    const res = mgr.navigatePageTo({ pageId: PAGE2, originDeviceId: VID, targets: { kind: 'devices', ids: [VID] } });
    expect(res.ok).toBe(true);
    expect(hwRepaints).toBe(beforeR);
    expect(hwSetView).toBe(beforeS);
    // The virtual does receive its navigation + the new page push.
    expect(vd.inbox.some((m) => m.type === 'page.navigate' && m.payload.pageId === PAGE2)).toBe(true);
    await sleep(60);
    const msgs = keysMessages(vd.inbox);
    expect(msgs.length).toBeGreaterThanOrEqual(1);
    expect(msgs[msgs.length - 1].payload.pageId).toBe(PAGE2);
  });

  it('navigating the physical pushes no keys to the virtual', async () => {
    const mgr = makeManager();
    const vd = addClient(mgr, { clientId: 'c-vd2', deviceId: VID, kind: 'virtual-deck', pageId: PAGE1 });
    addClient(mgr, { clientId: 'c-hw2', deviceId: HWID, kind: 'hardware', pageId: PAGE1 });
    mgr.navigatePageTo({ pageId: PAGE2, originDeviceId: HWID, targets: { kind: 'devices', ids: [HWID] } });
    await sleep(60);
    expect(keysMessages(vd.inbox).length).toBe(0);
    expect(db.getDeviceSession(VID)?.page_id).toBe(PAGE1);
  });

  it('navigateProfileTo targeted at the virtual also leaves HW alone', () => {
    const mgr = makeManager();
    addClient(mgr, { clientId: 'c-vd3', deviceId: VID, kind: 'virtual-deck' });
    const beforeR = hwRepaints;
    const res = mgr.navigateProfileTo({ profileId: PROF, originDeviceId: VID, targets: { kind: 'devices', ids: [VID] } });
    expect(res.ok).toBe(true);
    expect(hwRepaints).toBe(beforeR);
  });
});

describe('virtual-deck: coalescing and signatures', () => {
  it('no resend when unchanged; button.updated resends only the changed key', async () => {
    const mgr = makeManager();
    const vd = addClient(mgr, { clientId: 'c-vd4', deviceId: VID, kind: 'virtual-deck', pageId: PAGE1 });
    await mgr.pushVirtualDeckKeys(VID);
    await mgr.pushVirtualDeckKeys(VID); // identical → no second send
    let msgs = keysMessages(vd.inbox);
    expect(msgs.length).toBe(1);

    // Real DB change + broadcast: only position 0 should travel.
    const btn: any = db.getButton(BTN1);
    btn.data = { ...btn.data, label: 'Uno cambiado' };
    db.updateButton(BTN1, btn.data);
    mgr.broadcastButtonUpdate(BTN1, { ...btn, page_id: PAGE1 });
    await sleep(60);
    msgs = keysMessages(vd.inbox);
    expect(msgs.length).toBe(2);
    expect(msgs[1].payload.keys.length).toBe(1);
    expect(msgs[1].payload.keys[0].position).toBe(0);

    // Three schedules in a burst → a single coalesced push; unchanged → nothing.
    mgr.scheduleVirtualDeckKeys(VID);
    mgr.scheduleVirtualDeckKeys(VID);
    mgr.scheduleVirtualDeckKeys(VID);
    await sleep(60);
    expect(keysMessages(vd.inbox).length).toBe(2);
  });
});

describe('virtual-deck: generateButtonImage extraction regression', () => {
  it('driver and pure function produce identical buffers', async () => {
    const env = getDaemonDisplayEnv();
    const fixture = { label: 'Hola', backgroundColor: '#123456', textColor: '#ffffff', icon: 'Zap' };
    const viaDriver = await streamDeckDriver.generateButtonImage(fixture, 72, env);
    const viaPure = await generateButtonImagePure(fixture, 72, env);
    expect(viaDriver.length).toBe(72 * 72 * 3);
    expect(viaPure.equals(viaDriver)).toBe(true);
    const again = await generateButtonImagePure(fixture, 72, env);
    expect(again.equals(viaPure)).toBe(true);
  });
});
