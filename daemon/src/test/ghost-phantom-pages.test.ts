/**
 * ghost-phantom-pages.test.ts — forgetDeviceEverywhere cleans phantom
 * locked screens (lockedByDevice pages + their buttons/bindings).
 *
 * - DELETE /devices/:id removes locked screens and snapshots them
 *   (device + assignments + locked pages) with a page.deleted broadcast.
 * - Locked screens of other devices survive the forget.
 * - POST /pages and POST /buttons accept explicit ids (undo restore path).
 * - Delete-then-undo round-trip restores device, screen, buttons and
 *   the assignment losslessly.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-ghost-phantom-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { handleDevices } from '../api/devices';
import { handlePages } from '../api/pages';
import { handleButtons } from '../api/buttons';

let db: DatabaseService;
let uidCounter = 0;
const uid = (prefix: string): string => {
  uidCounter += 1;
  return `${prefix}-${uidCounter}-${Math.random().toString(36).slice(2, 8)}`;
};

const svc = () => ({
  wsManager: {
    events: [] as Array<{ event: string; payload: any }>,
    broadcast(this: any, event: string, payload: any) { this.events.push({ event, payload }); },
    broadcastPageDeleted(this: any, pageId: string) { this.events.push({ event: 'page.deleted', payload: { pageId } }); },
    broadcastPageCreated() {},
    disconnectDevice() {},
    getSessions: () => [],
  } as any,
});
let services: any;

const json = (init?: RequestInit & { body?: any }) =>
  ({
    ...init,
    headers: { 'Content-Type': 'application/json' },
    body: typeof init?.body === 'string' ? init.body : JSON.stringify(init?.body ?? {}),
  }) as RequestInit;

const callDevices = (p: string, init?: RequestInit) => {
  const req = new Request(`http://localhost:3001${p}`, init);
  const url = new URL(req.url);
  return handleDevices(req, { url, method: req.method, path: p, db, services });
};
const callPages = (p: string, init?: RequestInit) => {
  const req = new Request(`http://localhost:3001${p}`, init);
  const url = new URL(req.url);
  return handlePages(req, {
    url, method: req.method, path: p, db,
    services: { wsManager: { broadcast() {}, broadcastPageCreated() {}, broadcastPageDeleted() {} } } as any,
  });
};
const callButtons = (p: string, init?: RequestInit) => {
  const req = new Request(`http://localhost:3001${p}`, init);
  const url = new URL(req.url);
  return handleButtons(req, {
    url, method: req.method, path: p, db,
    services: { wsManager: { broadcast() {} }, actionRunner: { scheduleResyncButtonAutomations() {} } } as any,
  });
};

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  services = svc();
  (services.wsManager as any).events = [];
});

function makeBoundKeypad(tag: string) {
  const prof = db.createProfile({ id: uid(`prof-${tag}`), name: `P-${tag}`, data: {} });
  const dev = db.createDevice({
    id: uid(`kp-${tag}`), name: `Pad ${tag}`, kind: 'keypad',
    model: null, cols: 4, rows: 5, hw_path: null,
    hw_vid: 0x4000 + tag.length, hw_pid: 0x5000 + tag.length, hw_serial: null,
    capture_mode: 'exclusive', swallow: 1, layout_model: 'generic-17', layout_map: null,
  } as any);
  const lockedId = uid(`locked-${tag}`);
  db.createPage({
    id: lockedId, profile_id: prof.id, name: `Screen ${tag}`,
    order_idx: 0, is_folder: 0, parent_id: null, grid_cols: 4, grid_rows: 5,
    data: { layoutMode: 'gridstack', lockedByDevice: dev.id },
  });
  const btnId = uid(`btn-${tag}`);
  db.createButton({ id: btnId, page_id: lockedId, position: 12, data: { actions: [{ type: 'local.toast' }] } });
  const normalId = uid(`normal-${tag}`);
  db.createPage({
    id: normalId, profile_id: prof.id, name: `Plain ${tag}`,
    order_idx: 1, is_folder: 0, parent_id: null, grid_cols: 5, grid_rows: 3, data: {},
  });
  const plainBtn = uid(`pbtn-${tag}`);
  db.createButton({ id: plainBtn, page_id: normalId, position: 0, data: {} });
  return { prof, dev, lockedId, btnId, normalId, plainBtn };
}

describe('forget cleans phantom locked screens', () => {
  it('DELETE removes lockedByDevice pages + buttons and snapshots them', async () => {
    (services.wsManager as any).events = [];
    const { prof, dev, lockedId, btnId, normalId, plainBtn } = makeBoundKeypad('a');
    const res = await callDevices(`/api/v1/devices/${dev.id}`, { method: 'DELETE' });
    expect(res!.status).toBe(200);
    const { snapshot } = await res!.json();
    expect(snapshot.device.id).toBe(dev.id);
    expect(snapshot.lockedPages).toHaveLength(1);
    expect(snapshot.lockedPages[0].page.id).toBe(lockedId);
    expect(snapshot.lockedPages[0].buttons.map((b: any) => b.id)).toEqual([btnId]);
    // Phantom screen and its bindings are gone; unrelated pages survive.
    expect(db.getPage(lockedId)).toBeNull();
    expect(db.getButtonsByPage(lockedId)).toHaveLength(0);
    expect(db.getPage(normalId)).toBeTruthy();
    expect(db.getButtonsByPage(normalId).map((b: any) => b.id)).toEqual([plainBtn]);
    const events = (services.wsManager as any).events as Array<{ event: string; payload: any }>;
    expect(events.some((e) => e.event === 'device.deleted')).toBe(true);
    expect(events.some((e) => e.event === 'page.deleted' && e.payload.pageId === lockedId)).toBe(true);
    expect(db.getDevice(dev.id)).toBeNull();
    try { db.deletePage(normalId); } catch {} db.deleteProfile(prof.id);
  });

  it('locked screens of other devices survive the forget', async () => {
    const { prof, dev, lockedId } = makeBoundKeypad('b');
    const other = makeBoundKeypad('c');
    const res = await callDevices(`/api/v1/devices/${dev.id}`, { method: 'DELETE' });
    expect(res!.status).toBe(200);
    expect(db.getPage(lockedId)).toBeNull();
    expect(db.getPage(other.lockedId)).toBeTruthy();
    expect(db.getButtonsByPage(other.lockedId)).toHaveLength(1);
    await callDevices(`/api/v1/devices/${other.dev.id}`, { method: 'DELETE' });
    try { db.deletePage(normalId); } catch {} db.deleteProfile(prof.id);
    try { db.deletePage(other.normalId); } catch {} db.deleteProfile(other.prof.id);
  });
});

describe('undo round-trip restores locked screens (explicit ids)', () => {
  it('POST /pages and POST /buttons accept explicit ids', async () => {
    const prof = db.createProfile({ id: uid('prof-pg'), name: 'Pg', data: {} });
    const pageId = uid('page-exp');
    const res = await callPages('/api/v1/pages', json({
      method: 'POST',
      body: { id: pageId, profile_id: prof.id, name: 'Explicit', order_idx: 0, data: { layoutMode: 'gridstack', lockedByDevice: 'kp-x' } },
    }));
    expect(res!.status).toBe(201);
    expect((await res!.json()).id).toBe(pageId);
    // Id already taken: falls back to a fresh id instead of failing.
    const dupe = await callPages('/api/v1/pages', json({
      method: 'POST', body: { id: pageId, profile_id: prof.id, name: 'Other', order_idx: 1 },
    }));
    expect(dupe!.status).toBe(201);
    const dupeId = (await dupe!.json()).id;
    expect(dupeId).not.toBe(pageId);
    const btnId = uid('btn-exp');
    const bres = await callButtons('/api/v1/buttons', json({
      method: 'POST', body: { id: btnId, page_id: pageId, position: 3, data: { actions: [{ type: 'local.toast' }] } },
    }));
    expect(bres!.status).toBe(201);
    expect((await bres!.json()).id).toBe(btnId);
    const wbtnId = uid('wbtn-exp');
    const wres = await callButtons('/api/v1/buttons', json({
      method: 'POST',
      body: { id: wbtnId, page_id: pageId, position: 4, x: 0, y: 0, w: 1, h: 1, widget_type: 'action_button', data: {} },
    }));
    expect(wres!.status).toBe(201);
    expect((await wres!.json()).id).toBe(wbtnId);
    try { db.deletePage(dupeId); } catch {}
    db.deletePage(pageId);
    db.deleteProfile(prof.id);
  });

  it('delete then undo restores device, screen, buttons and assignment', async () => {
    const { prof, dev, lockedId, btnId, normalId } = makeBoundKeypad('u');
    db.setAssignment(prof.id, dev.id, lockedId);
    const del = await callDevices(`/api/v1/devices/${dev.id}`, { method: 'DELETE' });
    expect(del!.status).toBe(200);
    const { snapshot } = await del!.json();
    expect(db.getPage(lockedId)).toBeNull();
    // Undo: device by id (clears tombstone), then locked screens, then assignments.
    const devRes = await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: {
        id: snapshot.device.id, name: snapshot.device.name, kind: 'keypad',
        hw_vid: snapshot.device.hw_vid, hw_pid: snapshot.device.hw_pid,
        layout_model: 'generic-17',
      },
    }));
    expect(devRes!.status).toBe(201);
    expect(db.isDeviceForgotten(dev.id)).toBe(false);
    for (const lp of snapshot.lockedPages) {
      const pRes = await callPages('/api/v1/pages', json({ method: 'POST', body: { ...lp.page } }));
      expect(pRes!.status).toBe(201);
      for (const b of lp.buttons) {
        const bRes = await callButtons('/api/v1/buttons', json({ method: 'POST', body: { ...b, page_id: lp.page.id } }));
        expect(bRes!.status).toBe(201);
      }
    }
    const aRes = await callDevices(`/api/v1/profiles/${prof.id}/assignments`, json({
      method: 'PUT', body: { assignments: { [dev.id]: lockedId } },
    }));
    expect(aRes!.status).toBe(200);
    expect(db.getPage(lockedId)?.name).toBe(`Screen u`);
    expect(db.getButtonsByPage(lockedId).map((b: any) => b.id)).toEqual([btnId]);
    expect(db.getAssignments(prof.id)[dev.id]).toBe(lockedId);
    await callDevices(`/api/v1/devices/${dev.id}`, { method: 'DELETE' });
    try { db.deletePage(normalId); } catch {}
    db.deleteProfile(prof.id);
  });
});
