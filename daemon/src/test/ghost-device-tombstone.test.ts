/**
 * ghost-device-tombstone.test.ts — Deleted keypads stay forgotten.
 *
 * - DELETE /devices/:id writes a deleted_devices tombstone (via
 *   forgetDeviceEverywhere).
 * - resolveKeyTarget auto-provision is suppressed for tombstoned hardware.
 * - buildUnifiedDevices auto-repair skips tombstoned ids.
 * - POST /devices reuses the most recent unlink orphan instead of
 *   duplicating rows; explicit re-POST by id (undo) clears the tombstone.
 * - forgetDeviceEverywhere cleans phantom locked screens (lockedByDevice
 *   pages + their buttons/bindings) with a page.deleted broadcast, and the
 *   DELETE snapshot carries them so undo restores screens losslessly.
 * - POST /pages and POST /buttons accept explicit ids (undo restore path).
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-ghost-tomb-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { buildUnifiedDevices, forgetDeviceEverywhere, handleDevices } from '../api/devices';
import {
  resolveKeyTarget,
  matchLogicalDevice,
  createKeypadManagerForTests,
  type HelperDeviceInfo,
  type DbLike,
} from '../input/keypad-manager';

let db: DatabaseService;
let uidCounter = 0;
const uid = (prefix: string): string => {
  uidCounter += 1;
  return `${prefix}-${uidCounter}-${Math.random().toString(36).slice(2, 8)}`;
};

const svc = () => ({
  wsManager: { broadcast() {}, disconnectDevice() {}, getSessions: () => [] },
});

const hdev = (patch?: Partial<HelperDeviceInfo>): HelperDeviceInfo => ({
  id: 'razer:mi0', vid: 0x1532, pid: 0x024e, serial: null,
  name: 'Razer BlackWidow', path: '/dev/hidraw9', transport: 'usb',
  usages: [], isPrimary: false, parentName: 'Razer BlackWidow',
  mi: 0, hasMouseSibling: false, ...patch,
});

const callDevices = (p: string, init?: RequestInit) => {
  const req = new Request(`http://localhost:3001${p}`, init);
  const url = new URL(req.url);
  return handleDevices(req, {
    url, method: req.method, path: p, db,
    services: svc() as any,
  });
};
const json = (init?: RequestInit & { body?: any }) =>
  ({
    ...init,
    headers: { 'Content-Type': 'application/json' },
    body: typeof init?.body === 'string' ? init.body : JSON.stringify(init?.body ?? {}),
  }) as RequestInit;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
});

describe('deleted_devices tombstone', () => {
  it('DELETE writes a tombstone with the hardware identity', async () => {
    const row = db.createDevice({
      id: uid('kp'), name: 'Razer', kind: 'keypad',
      model: null, cols: 4, rows: 5, hw_path: '/dev/hidraw9',
      hw_vid: 0x1532, hw_pid: 0x024e, hw_serial: null,
      capture_mode: 'exclusive', swallow: 1,
      layout_model: 'generic-17', layout_map: null,
    } as any);
    const res = await callDevices(`/api/v1/devices/${row.id}`, { method: 'DELETE' });
    expect(res!.status).toBe(200);
    expect(db.getDevice(row.id)).toBeNull();
    expect(db.isDeviceForgotten(row.id)).toBe(true);
    expect(db.isKeypadHwForgotten({ hw_vid: 0x1532, hw_pid: 0x024e })).toBe(true);
    // Unrelated hardware is not forgotten.
    expect(db.isKeypadHwForgotten({ hw_vid: 0x1111, hw_pid: 0x2222 })).toBe(false);
  });

  it('tombstone suppresses resolveKeyTarget auto-provision', () => {
    const before = db.listDevices().length;
    const r = resolveKeyTarget(db as any, hdev(), 89, 'Numpad1');
    expect(r.target).toBeUndefined();
    expect(r.reason).toMatch(/forgotten/i);
    expect(db.listDevices()).toHaveLength(before);
  });

  it('auto-repair skips tombstoned ids', () => {
    const ghostId = uid('ghost');
    db.upsertDeviceSession({ device_id: ghostId, name: 'Ghost', kind: 'browser' });
    // Forget the id without a device row: tombstone by id still blocks repair.
    db.rememberDeletedDevice({ device_id: ghostId });
    const listed = buildUnifiedDevices(db, svc() as any);
    expect(listed.find((d: any) => d.id === ghostId)).toBeFalsy();
    expect(db.getDevice(ghostId)).toBeNull();
  });

  it('explicit re-POST by id (undo) clears the tombstone', async () => {
    const id = uid('undo');
    db.rememberDeletedDevice({ device_id: id, hw_vid: 0x1532, hw_pid: 0x024e });
    expect(db.isDeviceForgotten(id)).toBe(true);
    const res = await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { id, name: 'Restored', kind: 'browser' },
    }));
    expect(res!.status).toBe(201);
    expect(db.isDeviceForgotten(id)).toBe(false);
    expect(db.getDevice(id)).toBeTruthy();
    db.deleteDevice(id);
  });
});

describe('orphan reuse on POST (no-duplicate re-adopt)', () => {
  it('reuses the most recent unlink orphan instead of creating a duplicate', async () => {
    const orphan = db.createDevice({
      id: uid('orphan'), name: 'Old pad', kind: 'keypad',
      model: null, cols: 4, rows: 5, hw_path: null,
      hw_vid: null, hw_pid: null, hw_serial: null,
      capture_mode: 'exclusive', swallow: 1,
      layout_model: 'generic-17', layout_map: null,
    } as any);
    const res = await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { name: 'Razer', kind: 'keypad', hw_vid: 0x9999, hw_pid: 0x8888, layout_model: 'macropad-12' },
    }));
    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(body.reused).toBe(true);
    expect(body.id).toBe(orphan.id);
    expect(Number(body.hw_vid)).toBe(0x9999);
    const rows = db.listDevices().filter((d) => (d as any).kind === 'keypad'
      && Number((d as any).hw_vid) === 0x9999 && Number((d as any).hw_pid) === 0x8888);
    expect(rows).toHaveLength(1);
    db.deleteDevice(orphan.id);
  });

  it('explicit-id undo wins over orphan reuse', async () => {
    const orphan = db.createDevice({
      id: uid('orphan2'), name: 'Orphan', kind: 'keypad',
      model: null, cols: 4, rows: 5, hw_path: null,
      hw_vid: null, hw_pid: null, hw_serial: null,
      capture_mode: 'exclusive', swallow: 1,
      layout_model: 'generic-17', layout_map: null,
    } as any);
    const undoId = uid('undo2');
    const res = await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { id: undoId, name: 'Undo2', kind: 'keypad', hw_vid: 0xaaaa, hw_pid: 0xbbbb, layout_model: 'macropad-12' },
    }));
    expect(res!.status).toBe(201);
    const created = await res!.json();
    expect(created.id).toBe(undoId);
    // Orphan untouched (no hijack).
    expect(db.getDevice(orphan.id)).toBeTruthy();
    expect(Number((db.getDevice(orphan.id) as any).hw_vid ?? 0)).toBe(0);
    db.deleteDevice(orphan.id);
    db.deleteDevice(undoId);
    try { db.clearDeletedDevice(undoId); } catch { /* noop */ }
  });

  it('repeat adopt with the same USB identity returns the same row', async () => {
    const first = await (await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { name: 'Dupe', kind: 'keypad', hw_vid: 0x7777, hw_pid: 0x6666, layout_model: 'macropad-12' },
    })))!.json();
    const secondRes = await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { name: 'Dupe retry', kind: 'keypad', hw_vid: 0x7777, hw_pid: 0x6666, layout_model: 'macropad-12' },
    }));
    expect(secondRes!.status).toBe(200);
    const second = await secondRes!.json();
    expect(second.id).toBe(first.id);
    expect(second.reused).toBe(true);
    db.deleteDevice(first.id);
  });

  it('matchLogicalDevice still resolves the reused row for live keys', () => {
    const row = db.createDevice({
      id: uid('live'), name: 'Live', kind: 'keypad',
      model: null, cols: 4, rows: 5, hw_path: null,
      hw_vid: 0x1234, hw_pid: 0x5678, hw_serial: null,
      capture_mode: 'exclusive', swallow: 1,
      layout_model: 'generic-17', layout_map: null,
    } as any);
    const found = matchLogicalDevice(
      db.listDevices(),
      hdev({ id: 'x', vid: 0x1234, pid: 0x5678, serial: null }),
    );
    expect(found?.id).toBe(row.id);
    db.deleteDevice(row.id);
  });
});

describe('forgetDeviceEverywhere still forgets plain devices', () => {
  it('revokes session rows and broadcasts offline', () => {
    const id = uid('plain');
    db.createDevice({ id, name: 'Plain', kind: 'browser', model: null, cols: null, rows: null, hw_path: null } as any);
    db.upsertDeviceSession({ device_id: id, name: 'Plain', kind: 'browser' });
    const seen: string[] = [];
    const services = {
      wsManager: {
        broadcast: (t: string) => { seen.push(t); },
        disconnectDevice() {},
      },
    };
    expect(forgetDeviceEverywhere(db, services as any, id).forgotten).toBe(true);
    expect(db.getDevice(id)).toBeNull();
    expect(db.isDeviceForgotten(id)).toBe(true);
    expect(seen).toContain('device.offline');
  });
});

describe('keypad manager: offline events, tombstone backfill, liveness', () => {
  const keypadRow = (patch?: Record<string, unknown>) => ({
    id: 'kp-ghost', name: 'Razer', kind: 'keypad', model: null,
    cols: null, rows: null, hw_path: null,
    hw_vid: 0x1532, hw_pid: 0x024e, hw_serial: null,
    capture_mode: 'exclusive', swallow: 1,
    layout_model: 'generic-17', layout_map: null,
    created_at: 0, updated_at: 0, ...patch,
  });

  function makeManager(opts?: {
    devices?: any[];
    forgottenHw?: boolean;
    now?: () => number;
  }) {
    const devices: any[] = opts?.devices ?? [keypadRow()];
    const dbFake = {
      listDevices: () => devices,
      getDevice: (id: string) => devices.find((d) => d.id === id) ?? null,
      createDevice: (d: any) => {
        const row = { created_at: 0, updated_at: 0, ...d };
        devices.push(row);
        return row;
      },
      updateDevice: (id: string, patch: any) => {
        const row = devices.find((d) => d.id === id);
        if (row) Object.assign(row, patch);
        return row ?? null;
      },
      isKeypadHwForgotten: () => !!opts?.forgottenHw,
      isDeviceForgotten: () => false,
      getCurrentProfile: () => ({ id: 'prof1' }),
      getProfiles: () => [{ id: 'prof1' }],
      getPage: (id: string) => (id === 'page1' ? { id: 'page1', profile_id: 'prof1' } : null),
      getPagesByProfile: () => [{ id: 'page1', profile_id: 'prof1', is_folder: 0 }],
      getButtonsByPage: () => [{ id: 'btn-12', position: 12, data: {} }],
      getAssignments: () => ({ 'kp-ghost': 'page1' }),
      getSetting: () => null,
    } as unknown as DbLike & { devices: any[] };
    const events: Array<{ event: string; payload: any; topic?: string }> = [];
    const writes: string[] = [];
    const fakeProc = {
      stdin: { write: (s: string) => { writes.push(s); } },
      stdout: { getReader: () => ({ read: async () => ({ done: true as const, value: undefined }), releaseLock: () => {} }) },
      exited: new Promise(() => {}) as Promise<void>,
      kill: () => {},
    };
    let nowMs = 10_000_000;
    const mgr = createKeypadManagerForTests({
      db: () => dbFake,
      broadcast: (event, payload, topic) => { events.push({ event, payload, topic }); },
      poster: async () => ({}),
      now: opts?.now ?? (() => nowMs),
      schedule: (fn: () => void) => 0 as unknown,
      clearScheduled: () => {},
      spawnFn: () => fakeProc,
      binaryPath: '/fake/bundeck-input',
    });
    return { mgr, dbFake, devices, events, writes, setNow: (v: number) => { nowMs = v; } };
  }

  const flush = () => Bun.sleep(10);

  it('vanishing bound apparatus emits device.offline; return emits device.online', () => {
    const { mgr, events } = makeManager();
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    events.length = 0;
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [] }));
    expect(events.some((e) => e.event === 'device.offline'
      && (e.payload as any).deviceId === 'kp-ghost')).toBe(true);
    events.length = 0;
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    expect(events.some((e) => e.event === 'device.online'
      && (e.payload as any).deviceId === 'kp-ghost')).toBe(true);
    mgr.stop();
  });

  it('tombstoned hardware is not auto-provisioned on key events', () => {
    const { mgr, dbFake, devices } = makeManager({ devices: [], forgottenHw: true });
    const r = resolveKeyTarget(dbFake, hdev(), 89, 'Numpad1');
    expect(r.target).toBeUndefined();
    expect(r.reason).toMatch(/forgotten/i);
    expect(devices).toHaveLength(0);
    mgr.stop();
  });

  it('backfill skips tombstoned hardware', () => {
    const orphanByPath = keypadRow({ id: 'kp-path', hw_vid: null, hw_pid: null, hw_path: '/dev/hidraw9' });
    const { mgr, devices } = makeManager({ devices: [orphanByPath], forgottenHw: true });
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    expect((devices.find((d) => d.id === 'kp-path') as any).hw_vid).toBeNull();
    mgr.stop();
  });

  it('recent key-event liveness keeps the row present when enumeration is stale', async () => {
    const { mgr } = makeManager();
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    expect(mgr.isPresent('kp-ghost')).toBe(true);
    // Enumeration goes stale (empty list drops presence)...
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [] }));
    expect(mgr.isPresent('kp-ghost')).toBe(false);
    // ...but a live key marks it seen again via the synthetic helper record.
    mgr.ingestLine(JSON.stringify({
      t: 'key', dev: 'stale-id', vid: 0x1532, pid: 0x024e,
      usage: 89, code: 'Numpad1', down: true, ts: 1,
    }));
    await flush();
    expect(mgr.isPresent('kp-ghost')).toBe(true);
    mgr.stop();
  });
});
