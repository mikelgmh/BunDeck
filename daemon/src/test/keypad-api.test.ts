/**
 * keypad-api.test.ts — REST + persistencia de keypads (con DB temporal).
 *
 * - Migración 12: columnas nuevas + semilla de 5 modelos conocidos.
 * - POST/PUT /devices con campos keypad (validación 400).
 * - PUT assignments: keypad como deck (classic + tamaño exacto, 422).
 * - GET /input/keyboards|status + learn/start|stop (contrato congelado).
 * - repairAssignments auto-asigna al keypad la raíz compatible.
 * - e2e-safe: isInputCaptureBlocked.
 */
import { describe, it, expect, beforeAll, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-keypad-api-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { handleDevices } from '../api/devices';
import { handleInput } from '../api/input';
import { isInputCaptureBlocked } from '../e2e-safe';
import { keypadManager } from '../input/keypad-manager';

let db: DatabaseService;
let uidCounter = 0;
const uid = (prefix: string): string => {
  uidCounter += 1;
  return `${prefix}-${uidCounter}-${Math.random().toString(36).slice(2, 8)}`;
};

const callDevices = (p: string, init?: RequestInit) => {
  const req = new Request(`http://localhost:3001${p}`, init);
  const url = new URL(req.url);
  return handleDevices(req, {
    url, method: req.method, path: p, db,
    services: { wsManager: { broadcast() {} } } as any,
  });
};
const callInput = (p: string, init?: RequestInit) => {
  const req = new Request(`http://localhost:3001${p}`, init);
  const url = new URL(req.url);
  return handleInput(req, {
    url, method: req.method, path: p, db,
    services: {} as any,
  });
};
const json = (init?: RequestInit & { body?: any }) =>
  ({
    ...init,
    headers: { 'Content-Type': 'application/json' },
    body: typeof init?.body === 'string' ? init.body : JSON.stringify(init?.body ?? {}),
  }) as RequestInit;

let profId = '';
let grid45Id = '';
let freeId = '';
let smallId = '';
let kpId = '';

describe('migración 12 + CRUD keypad', () => {
  beforeAll(async () => {
    process.env.BUNDECK_DATA_DIR = TMP;
    await initDatabase();
    db = new DatabaseService();
    const prof = db.createProfile({ id: uid('prof'), name: 'Principal', data: {} });
    profId = prof.id;
    const mk = (name: string, cols: number | null, rows: number | null, data: any) => {
      const id = uid('page');
      db.createPage({ id, profile_id: profId, name, order_idx: 0, is_folder: 0, grid_cols: cols, grid_rows: rows, data });
      return id;
    };
    grid45Id = mk('Numpad', 4, 5, {});
    freeId = mk('Libre', null, null, { layoutMode: 'gridstack' });
    smallId = mk('Mini', 3, 2, {});
    kpId = db.createDevice({
      id: uid('kp'), name: 'Numpad', kind: 'keypad',
      model: null, cols: null, rows: null, hw_path: null,
      hw_vid: 4660, hw_pid: 22136, hw_serial: 'SN1',
      capture_mode: 'exclusive', swallow: 1,
      layout_model: 'generic-17', layout_map: null,
    }).id;
  });

  afterEach(() => {
    try { keypadManager.stopLearn(); } catch { /* noop */ }
  });

  it('semilla de 5 modelos conocidos (genéricos documentados)', () => {
    const models = db.listKeypadModels();
    expect(models.length).toBeGreaterThanOrEqual(5);
    const g17 = db.getKeypadModel('generic-17');
    expect(g17).toMatchObject({ cols: 4, rows: 5 });
    expect(g17!.layout_map['89']).toBe(12);
    expect(g17!.layout_map['83']).toBe(0);
    expect(db.getKeypadModel('nope')).toBeNull();
  });

  it('la fila creada conserva los campos keypad', () => {
    const row = db.getDevice(kpId)!;
    expect(row).toMatchObject({
      kind: 'keypad', hw_vid: 4660, hw_pid: 22136, hw_serial: 'SN1',
      capture_mode: 'exclusive', swallow: 1, layout_model: 'generic-17',
    });
  });

  it('POST keypad válido → 201', async () => {
    const res = await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { name: 'Macro', kind: 'keypad', hw_vid: 1234, hw_pid: 5678, capture_mode: 'shared', swallow: false, layout_model: 'macropad-12' },
    }));
    expect(res!.status).toBe(201);
    const created = await res!.json();
    expect(created).toMatchObject({ kind: 'keypad', capture_mode: 'shared', swallow: 0, layout_model: 'macropad-12' });
    db.deleteDevice(created.id);
  });

  it('POST keypad duplicado (misma USB) → 200 reused:true sin fila nueva', async () => {
    const first = await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { name: 'Dupe', kind: 'keypad', hw_vid: 1111, hw_pid: 2222, layout_model: 'macropad-12' },
    }));
    expect(first!.status).toBe(201);
    const created = await first!.json();
    const second = await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { name: 'Dupe reintento', kind: 'keypad', hw_vid: '1111', hw_pid: '2222', layout_model: 'macropad-12' },
    }));
    expect(second!.status).toBe(200);
    const reused = await second!.json();
    expect(reused).toMatchObject({ id: created.id, reused: true });
    // Sin pisar el mapa existente con el `{}` del reintento.
    expect(reused.layout_map ?? null).toEqual(created.layout_map ?? null);
    const rows = db.listDevices().filter((d) => (d as any).kind === 'keypad'
      && Number((d as any).hw_vid) === 1111 && Number((d as any).hw_pid) === 2222);
    expect(rows).toHaveLength(1);
    db.deleteDevice(created.id);
  });

  it('POST keypad con serie distinta no colisiona (aparatos gemelos)', async () => {
    const a = await (await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { name: 'A', kind: 'keypad', hw_vid: 3333, hw_pid: 4444, hw_serial: 'S-A', layout_model: 'macropad-12' },
    })))!.json();
    const bRes = await callDevices('/api/v1/devices', json({
      method: 'POST',
      body: { name: 'B', kind: 'keypad', hw_vid: 3333, hw_pid: 4444, hw_serial: 'S-B', layout_model: 'macropad-12' },
    }));
    expect(bRes!.status).toBe(201);
    const b = await bRes!.json();
    expect(b.id).not.toBe(a.id);
    expect(b).not.toHaveProperty('reused');
    db.deleteDevice(a.id);
    db.deleteDevice(b.id);
  });

  it('POST keypad inválido → 400 (sin tumbar nada)', async () => {
    const bad = [
      { name: 'X', kind: 'keypad', capture_mode: 'grab' },
      { name: 'X', kind: 'keypad', layout_model: 'numpad-pro-9000' },
      { name: 'X', kind: 'keypad', hw_vid: 99999 },
      { name: 'X', kind: 'keypad', model: 'mk2' },
      { name: 'X', kind: 'keypad', layout_map: { '89': 99 } },
      { name: 'X', kind: 'keypad', layout_map: { '89': 12, Numpad2: 12 } },
      { name: 'X', kind: 'reloj' },
    ];
    for (const body of bad) {
      const res = await callDevices('/api/v1/devices', json({ method: 'POST', body }));
      expect(res!.status).toBe(400);
    }
  });

  it('PUT keypad: layout_map válido/inválido + effectiveSize', async () => {
    const okRes = await callDevices(`/api/v1/devices/${kpId}`, json({
      method: 'PUT', body: { layout_map: { '89': 3, F13: 7 } },
    }));
    expect(okRes!.status).toBe(200);
    const badRes = await callDevices(`/api/v1/devices/${kpId}`, json({
      method: 'PUT', body: { layout_map: { '89': 3, '90': 3 } },
    }));
    expect(badRes!.status).toBe(400);
    // Restaurar.
    await callDevices(`/api/v1/devices/${kpId}`, json({ method: 'PUT', body: { layout_map: null } }));
    const got = await (await callDevices(`/api/v1/devices/${kpId}`))!.json();
    expect(got.effectiveSize).toEqual({ cols: 4, rows: 5 });
  });

  it('PUT assignments: keypad como deck (422 en libre y tamaño ajeno)', async () => {
    const okRes = await callDevices(`/api/v1/profiles/${profId}/assignments`, json({
      method: 'PUT', body: { assignments: { [kpId]: grid45Id } },
    }));
    expect(okRes!.status).toBe(200);
    const freeRes = await callDevices(`/api/v1/profiles/${profId}/assignments`, json({
      method: 'PUT', body: { assignments: { [kpId]: freeId } },
    }));
    expect(freeRes!.status).toBe(422);
    const smallRes = await callDevices(`/api/v1/profiles/${profId}/assignments`, json({
      method: 'PUT', body: { assignments: { [kpId]: smallId } },
    }));
    expect(smallRes!.status).toBe(422);
    const body = await smallRes!.json();
    expect(body.details[0].reason).toMatch(/4×5|dispositivo/);
  });

  it('repairAssignments auto-asigna al keypad la raíz compatible', () => {
    db.clearAssignment(profId, kpId);
    const fixed = db.repairAssignments(profId);
    expect(fixed.assignments[kpId]).toBe(grid45Id);
  });
});

describe('endpoints /api/v1/input/* (contrato congelado)', () => {
  it('GET keyboards → {keyboards detectados, registered, helper, permissions}', async () => {
    const res = await callInput('/api/v1/input/keyboards');
    expect(res!.status).toBe(200);
    const body = await res!.json();
    // Detectados por el helper (vacío sin helper en tests).
    expect(Array.isArray(body.keyboards)).toBe(true);
    // Keypads lógicos configurados.
    expect(Array.isArray(body.registered)).toBe(true);
    expect(body.registered.some((k: any) => k.id === kpId)).toBe(true);
    const kp = body.registered.find((k: any) => k.id === kpId);
    expect(kp).toMatchObject({ cols: 4, rows: 5, layout_model: 'generic-17', present: false, grabbed: false });
    expect(body.helper).toMatchObject({ alive: false });
    expect(body.permissions).toEqual(expect.anything());
  });

  it('GET status → {helper, permissions, learning, detected, keyboards, safeMode}', async () => {
    const res = await callInput('/api/v1/input/status');
    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(body.helper.alive).toBe(false);
    expect(body.learning).toMatchObject({ active: false, sessionId: null });
    expect(Array.isArray(body.keyboards)).toBe(true);
    expect(Array.isArray(body.detected)).toBe(true);
    expect(typeof body.safeMode).toBe('boolean');
  });

  it('learn/start valida deviceId (400/404) y abre sesión (ok+sessionId)', async () => {
    const missing = await callInput('/api/v1/input/learn/start', json({ method: 'POST', body: {} }));
    expect(missing!.status).toBe(400);
    const unknown = await callInput('/api/v1/input/learn/start', json({ method: 'POST', body: { deviceId: 'nope' } }));
    expect(unknown!.status).toBe(404);
    const ok = await callInput('/api/v1/input/learn/start', json({ method: 'POST', body: { deviceId: kpId } }));
    expect(ok!.status).toBe(200);
    const body = await ok!.json();
    expect(body.ok).toBe(true);
    expect(typeof body.sessionId).toBe('string');
    const st = await (await callInput('/api/v1/input/status'))!.json();
    expect(st.learning).toMatchObject({ active: true, deviceId: kpId, sessionId: body.sessionId });
  });

  it('learn/stop cierra la sesión', async () => {
    const res = await callInput('/api/v1/input/learn/stop', { method: 'POST' });
    expect(res!.status).toBe(200);
    expect((await res!.json()).ok).toBe(true);
    const st = await (await callInput('/api/v1/input/status'))!.json();
    expect(st.learning.active).toBe(false);
  });

  it('detect/start abre sesión inocua y detect/stop la cierra (status.detect)', async () => {
    const start = await callInput('/api/v1/input/detect/start', { method: 'POST' });
    expect(start!.status).toBe(200);
    const body = await start!.json();
    expect(body.ok).toBe(true);
    expect(typeof body.sessionId).toBe('string');
    expect(typeof body.expiresAt).toBe('number');
    const st = await (await callInput('/api/v1/input/status'))!.json();
    expect(st.detect).toMatchObject({ active: true, sessionId: body.sessionId });
    // Aprende intacto: la sesión de detección no abre learn.
    expect(st.learning.active).toBe(false);
    const stop = await callInput('/api/v1/input/detect/stop', { method: 'POST' });
    expect(stop!.status).toBe(200);
    expect((await stop!.json()).ok).toBe(true);
    const st2 = await (await callInput('/api/v1/input/status'))!.json();
    expect(st2.detect.active).toBe(false);
  });
});

describe('input: nombre real + parentName/mi/hasMouseSibling (sin principal)', () => {
  const devA = {
    id: 'testkb:1', vid: 0x046d, pid: 0xc092, serial: null,
    name: 'Logitech G203 LIGHTSYNC', path: 'p-a', transport: 'usb',
    usages: [], isPrimary: false, parentName: 'Logitech G203 LIGHTSYNC', mi: 1, hasMouseSibling: true,
  };
  const devB = {
    id: 'testkb:2', vid: 0x1532, pid: 0x024e, serial: null,
    name: 'Razer BlackWidow', path: 'p-b', transport: 'usb',
    usages: [], isPrimary: false, parentName: 'Razer BlackWidow', mi: 0, hasMouseSibling: false,
  };
  const ingest = (list: unknown[]) =>
    keypadManager.ingestLine(JSON.stringify({ t: 'devices', list }));
  const flushSingleton = () => Bun.sleep(20);

  it('GET keyboards propaga los 3 campos e isPrimary tal cual del helper', async () => {
    ingest([devA, devB]);
    await flushSingleton();
    const got = await (await callInput('/api/v1/input/keyboards'))!.json();
    expect(got.keyboards).toHaveLength(2);
    expect(got.keyboards.find((k: any) => k.id === 'testkb:1')).toMatchObject({
      name: 'Logitech G203 LIGHTSYNC', parentName: 'Logitech G203 LIGHTSYNC',
      mi: 1, hasMouseSibling: true, isPrimary: false,
    });
    expect(got.keyboards.find((k: any) => k.id === 'testkb:2')).toMatchObject({
      name: 'Razer BlackWidow', parentName: 'Razer BlackWidow',
      mi: 0, hasMouseSibling: false, isPrimary: false,
    });
    expect(got).not.toHaveProperty('primary');
    ingest([]);
    await flushSingleton();
  });

  it('GET status propaga detected sin campo primary', async () => {
    ingest([devA]);
    await flushSingleton();
    const st = await (await callInput('/api/v1/input/status'))!.json();
    expect(st.detected).toHaveLength(1);
    expect(st.detected[0]).toMatchObject({ parentName: 'Logitech G203 LIGHTSYNC', mi: 1, hasMouseSibling: true });
    expect(st).not.toHaveProperty('primary');
    ingest([]);
    await flushSingleton();
  });

  it('POST /input/primary ya no existe (sin concepto de principal)', async () => {
    const res = await callInput('/api/v1/input/primary', json({ method: 'POST', body: { dev: null } }));
    expect(res).toBeNull();
  });
});

describe('e2e-safe bloquea la captura de entrada', () => {
  const OLD_ENV = { ...process.env };
  afterEach(() => {
    process.env.E2E_NO_SIDE_EFFECTS = OLD_ENV.E2E_NO_SIDE_EFFECTS;
    process.env.BUNDECK_E2E_SAFE = OLD_ENV.BUNDECK_E2E_SAFE;
    if (OLD_ENV.E2E_NO_SIDE_EFFECTS === undefined) delete process.env.E2E_NO_SIDE_EFFECTS;
    if (OLD_ENV.BUNDECK_E2E_SAFE === undefined) delete process.env.BUNDECK_E2E_SAFE;
  });
  it('env activo → bloqueada; sin env ni ajuste → libre', () => {
    process.env.E2E_NO_SIDE_EFFECTS = '1';
    expect(isInputCaptureBlocked(null)).toBe(true);
    delete process.env.E2E_NO_SIDE_EFFECTS;
    delete process.env.BUNDECK_E2E_SAFE;
    expect(isInputCaptureBlocked({ getSetting: () => null })).toBe(false);
    expect(isInputCaptureBlocked({ getSetting: () => '1' })).toBe(true);
  });
});
