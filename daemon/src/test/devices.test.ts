/**
 * devices.test.ts — Logical devices + per-profile assignments.
 *
 * - Pure checkPageCompatibility rule (deck = exact size + grid).
 * - guessDeckModel / resolvePageSize / fixAssignments (pure).
 * - CRUD /api/v1/devices + 422 validation of assignments + repair.
 * - HW guard: navigatePageTo does not repaint incompatible pages.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-devices-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import {
  checkPageCompatibility,
  guessDeckModel,
  resolvePageSize,
  parseLayoutMode,
  pageLockedBy,
  fixAssignments,
  pickHwDeckForRepaint,
  DECK_MODELS,
  type LogicalDevice,
  type PageView,
} from '../devices';
import { handleDevices } from '../api/devices';
import { buildBackup, validateBackup } from '../backup';
import { WebSocketManager } from '../ws';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';

let db: DatabaseService;
let uidCounter = 0;
function uid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

const deck = (patch?: Partial<LogicalDevice>): LogicalDevice => ({
  id: uid('dev'), name: 'Deck', kind: 'deck', model: 'mk2', cols: 5, rows: 3,
  hw_path: null, created_at: 0, updated_at: 0, ...patch,
});
const phone = (patch?: Partial<LogicalDevice>): LogicalDevice => ({
  id: uid('dev'), name: 'Móvil', kind: 'phone', model: null, cols: null, rows: null,
  hw_path: null, created_at: 0, updated_at: 0, ...patch,
});
const gridPage = (patch?: Partial<PageView>): PageView => ({
  id: uid('pg'), profile_id: 'prof', name: 'Inicio', is_folder: 0,
  parent_id: null, grid_cols: 5, grid_rows: 3, data: {}, ...patch,
});

describe('compatibilidad página ↔ dispositivo (pura)', () => {
  it('deck acepta cuadrícula con su tamaño exacto', () => {
    expect(checkPageCompatibility(gridPage(), deck()).ok).toBe(true);
  });
  it('deck rechaza modo libre', () => {
    const r = checkPageCompatibility(gridPage({ data: { layoutMode: 'gridstack' } }), deck());
    expect(r.ok).toBe(false);
    expect(r.short).toBe('modo libre');
  });
  it('deck rechaza otro tamaño', () => {
    const r = checkPageCompatibility(gridPage({ grid_cols: 8, grid_rows: 4 }), deck());
    expect(r.ok).toBe(false);
    expect(r.short).toBe('tamaño 8×4');
  });
  it('móvil y tablet aceptan todo', () => {
    const free = gridPage({ data: { layoutMode: 'gridstack' }, grid_cols: 8, grid_rows: 4 });
    expect(checkPageCompatibility(free, phone()).ok).toBe(true);
    expect(checkPageCompatibility(free, { ...phone(), kind: 'tablet' }).ok).toBe(true);
  });
  it('hwGrid manda sobre el modelo configurado', () => {
    const page = gridPage({ grid_cols: 3, grid_rows: 2 });
    expect(checkPageCompatibility(page, deck(), undefined, { cols: 3, rows: 2 }).ok).toBe(true);
    expect(checkPageCompatibility(page, deck(), undefined, { cols: 5, rows: 3 }).ok).toBe(false);
  });
  it('parseLayoutMode solo gridstack es libre', () => {
    expect(parseLayoutMode({ layoutMode: 'gridstack' })).toBe('gridstack');
    expect(parseLayoutMode({})).toBe('classic');
    expect(parseLayoutMode(JSON.stringify({ layoutMode: 'gridstack' }))).toBe('gridstack');
    expect(parseLayoutMode(null)).toBe('classic');
  });
  it('resolvePageSize hereda del perfil y cae a 5×3', () => {
    expect(resolvePageSize({ grid_cols: 8, grid_rows: 4 }, {})).toEqual({ cols: 8, rows: 4 });
    expect(resolvePageSize({}, { gridCols: 8, gridRows: 4 })).toEqual({ cols: 8, rows: 4 });
    expect(resolvePageSize({}, {})).toEqual({ cols: 5, rows: 3 });
  });
  it('guessDeckModel mapea geometrías DPRE', () => {
    expect(guessDeckModel({ cols: 5, rows: 3 })).toBe('mk2');
    expect(guessDeckModel({ cols: 8, rows: 4 })).toBe('xl');
    expect(guessDeckModel({ cols: 3, rows: 2 })).toBe('mini');
    expect(guessDeckModel({ cols: 9, rows: 9 })).toBeNull();
    expect(guessDeckModel(null)).toBeNull();
  });
  it('DECK_MODELS cubre prototipo + familia plus/studio/galleon (lib 7.9)', () => {
    expect(DECK_MODELS.map((m) => m.id).sort()).toEqual([
      'galleon-k100', 'mini', 'mk2', 'neo', 'plus', 'plus-xl', 'studio', 'xl',
    ]);
    const byId = new Map(DECK_MODELS.map((m) => [m.id, m]));
    expect(byId.get('plus')).toMatchObject({ cols: 4, rows: 2, encoders: 4, lcdSegments: 1, vid: 0x0fd9, pid: 0x0084 });
    expect(byId.get('plus-xl')).toMatchObject({ cols: 9, rows: 4, encoders: 6, lcdSegments: 1, vid: 0x0fd9, pid: 0x00c6 });
    expect(byId.get('studio')).toMatchObject({ cols: 16, rows: 2, encoders: 2, lcdSegments: 0 });
    expect(byId.get('galleon-k100')).toMatchObject({ cols: 3, rows: 4, encoders: 2, lcdSegments: 1 });
  });
  it('deckModelIdFromLibModelId mapea DeviceModelId 7.9 a catálogo BunDeck', async () => {
    const { deckModelIdFromLibModelId } = await import('../devices');
    expect(deckModelIdFromLibModelId('plus')).toBe('plus');
    expect(deckModelIdFromLibModelId('plus-xl')).toBe('plus-xl');
    expect(deckModelIdFromLibModelId('original-mk2')).toBe('mk2');
    expect(deckModelIdFromLibModelId('original')).toBe('mk2');
    expect(deckModelIdFromLibModelId('mini')).toBe('mini');
    expect(deckModelIdFromLibModelId('xl')).toBe('xl');
    expect(deckModelIdFromLibModelId('neo')).toBe('neo');
    expect(deckModelIdFromLibModelId('studio')).toBe('studio');
    expect(deckModelIdFromLibModelId('galleon-k100')).toBe('galleon-k100');
    expect(deckModelIdFromLibModelId('pedal')).toBeNull();
    expect(deckModelIdFromLibModelId(null)).toBeNull();
    expect(deckModelIdFromLibModelId('')).toBeNull();
    expect(deckModelIdFromLibModelId(42)).toBeNull();
  });
  it('resolveLiveDeckModelId prefiere modelInfo; guess solo sin modelInfo', async () => {
    const { resolveLiveDeckModelId } = await import('../devices');
    // + 4×2 with modelInfo: plus, never neo.
    expect(resolveLiveDeckModelId('plus', { cols: 4, rows: 2 })).toBe('plus');
    expect(resolveLiveDeckModelId('plus-xl', { cols: 9, rows: 4 })).toBe('plus-xl');
    expect(resolveLiveDeckModelId('original-mk2', { cols: 5, rows: 3 })).toBe('mk2');
    // Without modelInfo: grid-based fallback (4×2 lands on neo, historical behavior).
    expect(resolveLiveDeckModelId(null, { cols: 4, rows: 2 })).toBe('neo');
    expect(resolveLiveDeckModelId(undefined, { cols: 9, rows: 4 })).toBe('plus-xl');
    expect(resolveLiveDeckModelId(null, null)).toBeNull();
    // With modelInfo but no preset: null (never guess by grid).
    expect(resolveLiveDeckModelId('pedal', { cols: 3, rows: 1 })).toBeNull();
  });
});

describe('páginas libres bloqueadas por keypad ("add screen")', () => {
  const keypad = (patch?: Partial<LogicalDevice>): LogicalDevice => ({
    id: 'k1', name: 'Numpad', kind: 'keypad', model: null, cols: 4, rows: 5,
    hw_path: null, created_at: 0, updated_at: 0, ...patch,
  });
  const locked = (patch?: Partial<PageView>): PageView => ({
    id: 'lk', profile_id: 'prof', name: 'Numpad', is_folder: 0,
    parent_id: null, grid_cols: 4, grid_rows: 5,
    data: { layoutMode: 'gridstack', lockedByDevice: 'k1' }, ...patch,
  });

  it('pageLockedBy lee el device también serializado', () => {
    expect(pageLockedBy({ lockedByDevice: 'k1' })).toBe('k1');
    expect(pageLockedBy(JSON.stringify({ layoutMode: 'gridstack', lockedByDevice: 'k1' }))).toBe('k1');
    expect(pageLockedBy({})).toBeNull();
    expect(pageLockedBy(null)).toBeNull();
  });
  it('keypad acepta la libre bloqueada a él con su tamaño', () => {
    expect(checkPageCompatibility(locked(), keypad()).ok).toBe(true);
  });
  it('keypad rechaza la libre bloqueada a otro device', () => {
    expect(checkPageCompatibility(locked(), keypad({ id: 'k2' })).ok).toBe(false);
  });
  it('deck rechaza cualquier libre aunque esté bloqueada', () => {
    const r = checkPageCompatibility(locked(), deck());
    expect(r.ok).toBe(false);
    expect(r.short).toBe('modo libre');
  });
  it('keypad rechaza la bloqueada si cambia el tamaño', () => {
    const r = checkPageCompatibility(locked({ grid_cols: 8, grid_rows: 4 }), keypad());
    expect(r.ok).toBe(false);
    expect(r.short).toBe('tamaño 8×4');
  });
  it('libre sin bloqueo sigue incompatible con keypad', () => {
    const free = locked({ data: { layoutMode: 'gridstack' } });
    const r = checkPageCompatibility(free, keypad());
    expect(r.ok).toBe(false);
    expect(r.short).toBe('modo libre');
  });
  it('fixAssignments conserva la bloqueada de su keypad', () => {
    const fixed = fixAssignments({
      pages: [locked()],
      devices: [keypad()],
      assignments: { k1: 'lk' },
    });
    expect(fixed.assignments['k1']).toBe('lk');
    expect(fixed.dropped).toEqual([]);
  });
});

describe('fixAssignments (puro)', () => {
  const pages: PageView[] = [
    { id: 'g1', profile_id: 'p', name: 'Inicio', is_folder: 0, parent_id: null, grid_cols: 5, grid_rows: 3, data: {} },
    { id: 'g2', profile_id: 'p', name: 'Libre', is_folder: 0, parent_id: null, grid_cols: 8, grid_rows: 4, data: { layoutMode: 'gridstack' } },
    { id: 'f1', profile_id: 'p', name: 'Carpeta', is_folder: 1, parent_id: null, grid_cols: 5, grid_rows: 3, data: {} },
  ];
  const devices: LogicalDevice[] = [
    { id: 'd-deck', name: 'Deck', kind: 'deck', model: 'mk2', cols: 5, rows: 3, hw_path: null, created_at: 0, updated_at: 0 },
    { id: 'd-mob', name: 'Móvil', kind: 'phone', model: null, cols: null, rows: null, hw_path: null, created_at: 0, updated_at: 0 },
  ];

  it('auto-asigna la primera raíz compatible', () => {
    const fixed = fixAssignments({ pages, devices, assignments: {} });
    expect(fixed.assignments['d-deck']).toBe('g1');
    expect(fixed.assignments['d-mob']).toBe('g1');
    expect(fixed.unassigned).toEqual([]);
  });
  it('desasigna la libre del deck y propone raíz', () => {
    const fixed = fixAssignments({ pages, devices, assignments: { 'd-deck': 'g2' } });
    expect(fixed.assignments['d-deck']).toBe('g1');
    expect(fixed.dropped).toHaveLength(1);
    expect(fixed.dropped[0].reason).toMatch(/modo libre/);
  });
  it('sin raíz compatible el deck queda sin pantalla', () => {
    const onlyFree = pages.filter((p) => p.id === 'g2');
    const fixed = fixAssignments({ pages: onlyFree, devices, assignments: {} });
    expect(fixed.assignments['d-deck']).toBeUndefined();
    expect(fixed.unassigned.map((u) => u.deviceId)).toContain('d-deck');
    // The phone does accept the free one.
    expect(fixed.assignments['d-mob']).toBe('g2');
  });
  it('ignora dispositivos/páginas inexistentes', () => {
    const fixed = fixAssignments({
      pages, devices,
      assignments: { 'd-deck': 'nope', fantasma: 'g1' },
    });
    expect(fixed.assignments['d-deck']).toBe('g1');
    expect(fixed.assignments['fantasma']).toBeUndefined();
  });
});

describe('API devices + assignments', () => {
  let profId = '';
  let gridId = '';
  let freeId = '';

  const call = (p: string, init?: RequestInit) => {
    const req = new Request(`http://localhost:3001${p}`, init);
    const url = new URL(req.url);
    return handleDevices(req, {
      url, method: req.method, path: p, db,
      services: { wsManager: { broadcast() {} } } as any,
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
    const prof = db.createProfile({ id: uid('prof'), name: 'Principal', data: {} });
    profId = prof.id;
    const mk = (name: string, data: any) => {
      const id = uid('page');
      db.createPage({ id, profile_id: profId, name, order_idx: 0, is_folder: 0, data });
      return id;
    };
    gridId = mk('Inicio', {});
    freeId = mk('Libre', { layoutMode: 'gridstack' });
  });

  afterAll(() => {
    try { (streamDeckDriver as any).streamDeck = null; } catch { /* noop */ }
  });

  it('CRUD de dispositivos con modelo por defecto MK.2', async () => {
    const created = await (await call('/api/v1/devices', json({ method: 'POST', body: { name: 'Mi Deck', kind: 'deck' } })))!.json();
    expect(created.kind).toBe('deck');
    expect(created.model).toBe('mk2');
    expect(created.cols).toBe(5);
    expect(created.rows).toBe(3);

    const listed = await (await call('/api/v1/devices'))!.json();
    expect(listed.some((d: any) => d.id === created.id)).toBe(true);

    const bad = await call('/api/v1/devices', json({ method: 'POST', body: { name: 'X', kind: 'reloj' } }));
    expect(bad!.status).toBe(400);

    const renamed = await (await call(`/api/v1/devices/${created.id}`, json({ method: 'PUT', body: { name: 'Deck salón' } })))!.json();
    expect(renamed.device.name).toBe('Deck salón');

    const del = await (await call(`/api/v1/devices/${created.id}`, { method: 'DELETE' }))!.json();
    expect(del.success).toBe(true);
    expect(del.snapshot.device.id).toBe(created.id);
  });

  it('PUT assignments rechaza la libre para un deck (422)', async () => {
    const d = await (await call('/api/v1/devices', json({ method: 'POST', body: { name: 'Deck', kind: 'deck' } })))!.json();
    const res = await call(`/api/v1/profiles/${profId}/assignments`, json({
      method: 'PUT',
      body: { assignments: { [d.id]: freeId } },
    }));
    expect(res!.status).toBe(422);
    const body = await res!.json();
    expect(body.details[0].reason).toMatch(/modo libre/);
    // Nothing was stored.
    expect(db.getAssignments(profId)[d.id]).toBeUndefined();
  });

  it('PUT assignments acepta cuadrícula y GET repara', async () => {
    const d = await (await call('/api/v1/devices', json({ method: 'POST', body: { name: 'Deck2', kind: 'deck' } })))!.json();
    const m = await (await call('/api/v1/devices', json({ method: 'POST', body: { name: 'Móvil', kind: 'phone' } })))!.json();
    const res = await call(`/api/v1/profiles/${profId}/assignments`, json({
      method: 'PUT',
      body: { assignments: { [d.id]: gridId, [m.id]: freeId } },
    }));
    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(body.assignments[d.id]).toBe(gridId);
    expect(body.assignments[m.id]).toBe(freeId);

    // If the phone becomes a 5×3 deck, the free page repairs itself to the grid root.
    await call(`/api/v1/devices/${m.id}`, json({ method: 'PUT', body: { kind: 'deck', model: 'mk2', cols: 5, rows: 3 } }));
    const after = db.getAssignments(profId);
    expect(after[m.id]).toBe(gridId);
  });

  it('createPage/updatePage normalizan data ya serializada (sin doble capa)', () => {
    const id = uid('page');
    db.createPage({ id, profile_id: profId, name: 'Norm', order_idx: 99, is_folder: 0, data: JSON.stringify({ layoutMode: 'classic', gridCols: 5 }) });
    const stored = db.getPage(id)!;
    expect(parseLayoutMode((stored as any).data)).toBe('classic');
    expect(JSON.parse((stored as any).data)).toEqual({ layoutMode: 'classic', gridCols: 5 });
    // Re-sending the TEXT as-is (as the frontend did) adds no extra layer.
    db.updatePage(id, { data: (stored as any).data });
    const stored2 = db.getPage(id)!;
    expect(JSON.parse((stored2 as any).data)).toEqual({ layoutMode: 'classic', gridCols: 5 });
    db.deletePage(id);
  });

  it('PUT delta con otra asignación rancia no bloquea un cambio válido', async () => {
    const d1 = await (await call('/api/v1/devices', json({ method: 'POST', body: { name: 'DeckDelta1', kind: 'deck' } })))!.json();
    const d2 = await (await call('/api/v1/devices', json({ method: 'POST', body: { name: 'DeckDelta2', kind: 'deck' } })))!.json();
    // Stale state straight in the DB (without going through validation): d2 points at the free page.
    db.setAssignment(profId, d2.id, freeId);
    // Delta for d1 only with a valid grid → 200 even though d2 stays stale;
    // the later repair fixes it without failing the request.
    const res = await call(`/api/v1/profiles/${profId}/assignments`, json({
      method: 'PUT',
      body: { assignments: { [d1.id]: gridId } },
    }));
    expect(res!.status).toBe(200);
    expect(db.getAssignments(profId)[d1.id]).toBe(gridId);
    expect(db.getAssignments(profId)[d2.id]).toBe(gridId);
  });

  it('eliminar una página limpia sus asignaciones', async () => {
    const d = await (await call('/api/v1/devices', json({ method: 'POST', body: { name: 'Tmp', kind: 'phone' } })))!.json();
    db.setAssignment(profId, d.id, freeId);
    db.deletePage(freeId);
    // repair: the screenless phone gets the remaining compatible root.
    const fixed = db.repairAssignments(profId);
    expect(fixed.assignments[d.id]).toBe(gridId);
    // Restore the free page for other tests.
    const id = uid('page');
    db.createPage({ id, profile_id: profId, name: 'Libre', order_idx: 1, is_folder: 0, data: { layoutMode: 'gridstack' } });
    freeId = id;
  });

  it('backup incluye dispositivos y asignaciones y valida', async () => {
    const before = buildBackup(db);
    expect(before.data.devices.length).toBeGreaterThanOrEqual(1);
    expect(validateBackup(before).valid).toBe(true);
    const v = validateBackup({
      ...before,
      data: {
        ...before.data,
        devices: [...before.data.devices, { id: 'x', name: 'Sin kind' }],
      },
    });
    expect(v.valid).toBe(false);
  });
});

describe('guarda HW en navegación', () => {
  let mgr: WebSocketManager;
  let profId = '';
  let gridId = '';
  let freeId = '';

  beforeAll(async () => {
    db = new DatabaseService();
    const prof = db.createProfile({ id: uid('prof'), name: 'HW', data: {} });
    profId = prof.id;
    gridId = uid('page');
    freeId = uid('page');
    db.createPage({ id: gridId, profile_id: profId, name: 'G', order_idx: 0, is_folder: 0, data: {} });
    db.createPage({ id: freeId, profile_id: profId, name: 'F', order_idx: 1, is_folder: 0, data: { layoutMode: 'gridstack' } });
    mgr = Object.create(WebSocketManager.prototype) as WebSocketManager;
    (mgr as any).clients = new Map();
    (mgr as any).db = new DatabaseService();
    (mgr as any).server = null;
  });

  const fakeGrid = (cols: number, rows: number) => {
    const ctrls: any[] = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) ctrls.push({ type: 'button', column: c, row: r });
    (streamDeckDriver as any).streamDeck = { CONTROLS: ctrls };
  };

  it('sin HW conectado no se bloquea nada', () => {
    (streamDeckDriver as any).streamDeck = null;
    const res = (mgr as any).navigatePageTo({ pageId: freeId, targets: { kind: 'devices', ids: ['streamdeck-local'] } });
    expect(res.ok).toBe(true);
  });

  it('página libre dirigida al HW: sesión sí, repintado no', () => {
    fakeGrid(5, 3);
    try {
      const seen: any[] = [];
      (mgr as any).broadcast = (t: string, p: any) => seen.push({ t, p });
      const res = (mgr as any).navigatePageTo({ pageId: freeId, targets: { kind: 'devices', ids: ['streamdeck-local'] } });
      expect(res.ok).toBe(true);
      expect(seen.some((m) => m.t === 'page.blocked' && m.p.pageId === freeId)).toBe(true);
    } finally {
      (streamDeckDriver as any).streamDeck = null;
    }
  });

  it('setSessionView del HW rechaza la libre', () => {
    fakeGrid(5, 3);
    try {
      const res = (mgr as any).setSessionView('streamdeck-local', { pageId: freeId }, { notify: false });
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/modo libre/);
      const okRes = (mgr as any).setSessionView('streamdeck-local', { pageId: gridId }, { notify: false });
      expect(okRes.ok).toBe(true);
    } finally {
      (streamDeckDriver as any).streamDeck = null;
    }
  });

  it('updateGlobal:false no toca current.page_id (reparto de pantallas)', () => {
    db.setCurrentPage(gridId);
    const res = (mgr as any).navigatePageTo({ pageId: freeId, targets: { kind: 'devices', ids: ['streamdeck-local'] }, updateGlobal: false });
    expect(res.ok).toBe(true);
    expect(db.getSetting('current.page_id')).toBe(gridId);
    const res2 = (mgr as any).navigatePageTo({ pageId: freeId, targets: { kind: 'devices', ids: ['streamdeck-local'] } });
    expect(res2.ok).toBe(true);
    expect(db.getSetting('current.page_id')).toBe(freeId);
  });
});

describe('pickHwDeckForRepaint (puro)', () => {
  it('enlace hw_path explícito manda', () => {
    const a = deck({ hw_path: 'PATH-A' });
    const b = deck({ hw_path: null });
    expect(pickHwDeckForRepaint({
      devices: [a, b], changedDeckIds: [a.id, b.id],
      connectedPath: 'PATH-A', hwGrid: { cols: 5, rows: 3 },
    })).toBe(a.id);
  });

  it('sin enlaces, el deck cambiado con la geometría del HW es candidato', () => {
    const a = deck({ model: 'mk2', cols: 5, rows: 3, hw_path: null });
    const xl = deck({ model: 'xl', cols: 8, rows: 4, hw_path: null });
    expect(pickHwDeckForRepaint({
      devices: [a, xl], changedDeckIds: [xl.id],
      connectedPath: 'PATH-X', hwGrid: { cols: 5, rows: 3 },
    })).toBeNull();
    expect(pickHwDeckForRepaint({
      devices: [a, xl], changedDeckIds: [a.id],
      connectedPath: 'PATH-X', hwGrid: { cols: 5, rows: 3 },
    })).toBe(a.id);
  });

  it('si hay enlaces, un deck sin enlazar no empuja al HW', () => {
    const bound = deck({ hw_path: 'PATH-A' });
    const free = deck({ hw_path: null });
    expect(pickHwDeckForRepaint({
      devices: [bound, free], changedDeckIds: [free.id],
      connectedPath: 'PATH-A', hwGrid: null,
    })).toBeNull();
  });

  it('ignora no-decks y cambios vacíos', () => {
    const p = phone({});
    expect(pickHwDeckForRepaint({
      devices: [p], changedDeckIds: [p.id], connectedPath: null, hwGrid: null,
    })).toBeNull();
    const d = deck({});
    expect(pickHwDeckForRepaint({
      devices: [d], changedDeckIds: [], connectedPath: null, hwGrid: null,
    })).toBeNull();
  });
});

describe('compatibilidad robusta a doble codificación', () => {
  it('parseLayoutMode desenvuelve capas históricas', () => {
    const double = JSON.stringify(JSON.stringify({ layoutMode: 'gridstack' }));
    expect(parseLayoutMode(double)).toBe('gridstack');
    expect(parseLayoutMode(JSON.stringify(double))).toBe('gridstack');
  });

  it('una libre doblemente codificada sigue siendo incompatible con deck', () => {
    const double = JSON.stringify(JSON.stringify({ layoutMode: 'gridstack' }));
    expect(checkPageCompatibility(gridPage({ data: double as any }), deck()).ok).toBe(false);
  });
});
