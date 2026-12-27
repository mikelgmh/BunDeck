/**
 * encoders.test.ts — Encoder persistence per page (item 231, Phase 4).
 *
 * Covers: idempotent migration from a DB without an `encoders` table (preserves
 * pages/buttons), fresh DB with the output table, CRUD + upsert by
 * (page_id, encoder_index) in DatabaseService, the /api/v1/encoders API
 * (400/404/409, 201/200), persistable plus/plus-xl/studio/galleon-k100
 * models (POST /devices + alignHardwareRowWithLiveGeometry) and
 * backup/restore with encoders (merge, clean and buildProfileBackup).
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Database } from 'bun:sqlite';

const TMP_OLD = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-encoders-old-'));
const TMP_FRESH = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-encoders-fresh-'));
process.env.BUNDECK_DATA_DIR = TMP_OLD;

import { initDatabase, DatabaseService } from '../db';
import { handleEncoders } from '../api/encoders';
import { handleDevices, alignHardwareRowWithLiveGeometry } from '../api/devices';
import { buildBackup, buildProfileBackup, validateBackup, restoreBackup, BACKUP_FORMAT, BACKUP_VERSION } from '../backup';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';

let db: DatabaseService;

/**
 * Mock-vs-real probe (same pattern as admin-reset.test.ts): in the full
 * suite the global in-memory mock from action-runner.test.ts governs (no
 * real sqlite, so the migration cannot be tested) and these tests are
 * skipped; isolated, they run against a real temp DB.
 */
let hasRealDb = false;
try {
  new DatabaseService();
  hasRealDb = false;
} catch {
  hasRealDb = true;
}

const ENC_DATA = {
  label: 'Volumen',
  icon: '/assets/vol.png',
  triggers: {
    cw: [{ kind: 'action', type: 'multimedia', parameters: { action: 'volumeup' } }],
    ccw: [{ kind: 'action', type: 'multimedia', parameters: { action: 'volumedown' } }],
    push: {
      short: [{ kind: 'action', type: 'multimedia', parameters: { action: 'mute' } }],
      long: [],
      double: [],
      triple: [],
    },
    touch: [],
    longTouch: [],
    swipe: [],
  },
  feedback: { titleTemplate: 'Volumen {{value}}%', valueVar: 'vol', format: 'pct' },
};

/** Creates a DB with the pre-item-231 schema (no encoders, no Phase 1 cols). */
function seedOldDatabase(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const raw = new Database(path.join(dir, 'db.sqlite'));
  raw.exec(`
    CREATE TABLE profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, data TEXT);
    CREATE TABLE pages (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, name TEXT NOT NULL, order_idx INTEGER DEFAULT 0, data TEXT);
    CREATE TABLE buttons (id TEXT PRIMARY KEY, page_id TEXT NOT NULL, position INTEGER NOT NULL, data TEXT);
    INSERT INTO profiles VALUES ('old-prof', 'Viejo', 1, 1, '{}');
    INSERT INTO pages VALUES ('old-page', 'old-prof', 'Raíz vieja', 0, '{}');
    INSERT INTO buttons VALUES ('old-btn', 'old-page', 2, '{"label":"Legacy"}');
  `);
  raw.close();
}

beforeAll(async () => {
  if (!hasRealDb) return;
  seedOldDatabase(TMP_OLD);
  process.env.BUNDECK_DATA_DIR = TMP_OLD;
  await initDatabase();
  db = new DatabaseService();
});

describe('migración 14: DB sin encoders', () => {
  it.skipIf(!hasRealDb)('gana la tabla encoders sin perder páginas ni botones', () => {
    expect(db.getPage('old-page')?.name).toBe('Raíz vieja');
    const buttons = db.getButtonsByPage('old-page');
    expect(buttons.map((b) => b.id)).toEqual(['old-btn']);
    expect(buttons[0].position).toBe(2);
    expect(buttons[0].data).toEqual({ label: 'Legacy' });
    // New, empty but usable table.
    expect(db.getEncodersByPage('old-page')).toEqual([]);
  });

  it.skipIf(!hasRealDb)('ejecutar la migración dos veces (re-arranque) no falla ni duplica', async () => {
    process.env.BUNDECK_DATA_DIR = TMP_OLD;
    await initDatabase();
    db = new DatabaseService();
    expect(db.getButtonsByPage('old-page').map((b) => b.id)).toEqual(['old-btn']);
    expect(db.getEncodersByPage('old-page')).toEqual([]);
    // And the table still accepts rows after the second pass.
    db.upsertEncoder({ page_id: 'old-page', encoder_index: 0, data: { label: 'Tras re-migrar' } });
    expect(db.getEncodersByPage('old-page')[0].data.label).toBe('Tras re-migrar');
  });

  it.skipIf(!hasRealDb)('una DB nueva crea la tabla de salida', async () => {
    try {
      process.env.BUNDECK_DATA_DIR = TMP_FRESH;
      await initDatabase();
      const fresh = new DatabaseService();
      expect(fresh.getEncodersByPage('cualquiera')).toEqual([]);
      fresh.createProfile({ id: 'fresh-prof', name: 'Fresh', data: {} } as any);
      fresh.createPage({ id: 'fresh-page', profile_id: 'fresh-prof', name: 'P', order_idx: 0, is_folder: 0, data: {} } as any);
      fresh.upsertEncoder({ page_id: 'fresh-page', encoder_index: 0, data: ENC_DATA });
      expect(fresh.getEncodersByPage('fresh-page')).toHaveLength(1);
    } finally {
      process.env.BUNDECK_DATA_DIR = TMP_OLD;
      await initDatabase();
      db = new DatabaseService();
    }
  });
});

describe('DatabaseService: encoders CRUD + upsert', () => {
  const pageA = 'enc-page-a';
  const pageB = 'enc-page-b';

  beforeAll(() => {
    if (!hasRealDb) return;
    db.createProfile({ id: 'enc-prof', name: 'Encoders', data: {} } as any);
    db.createPage({ id: pageA, profile_id: 'enc-prof', name: 'A', order_idx: 0, is_folder: 0, data: {} } as any);
    db.createPage({ id: pageB, profile_id: 'enc-prof', name: 'B', order_idx: 1, is_folder: 0, data: {} } as any);
    db.createButton({ id: 'enc-btn-a', page_id: pageA, position: 0, data: { label: 'Tecla' } } as any);
  });

  it.skipIf(!hasRealDb)('roundtrip crear/listar con la forma completa de data', () => {
    const created = db.upsertEncoder({ page_id: pageA, encoder_index: 1, data: ENC_DATA });
    expect(created.encoder_index).toBe(1);
    expect(created.data).toEqual(ENC_DATA);
    db.upsertEncoder({ page_id: pageA, encoder_index: 0, data: { label: 'Zero' } });
    const list = db.getEncodersByPage(pageA);
    // Ordered by encoder_index.
    expect(list.map((e) => e.encoder_index)).toEqual([0, 1]);
    expect(db.getEncoder(created.id)?.data).toEqual(ENC_DATA);
    expect(db.getEncoderByIndex(pageA, 1)?.id).toBe(created.id);
    expect(db.getEncoderByIndex(pageA, 9)).toBeNull();
    expect(db.getEncoder('nope')).toBeNull();
  });

  it.skipIf(!hasRealDb)('upsert por (page, index) sobrescribe conservando el id', () => {
    const before = db.getEncoderByIndex(pageA, 1)!;
    const after = db.upsertEncoder({ page_id: pageA, encoder_index: 1, data: { label: 'Nuevo' } });
    expect(after.id).toBe(before.id);
    expect(after.data).toEqual({ label: 'Nuevo' });
    expect(db.getEncodersByPage(pageA)).toHaveLength(2);
  });

  it.skipIf(!hasRealDb)('mismo índice en otra página convive; duplicado exacto vía createEncoder choca', () => {
    const b = db.upsertEncoder({ page_id: pageB, encoder_index: 1, data: { label: 'Otra página' } });
    expect(b.page_id).toBe(pageB);
    expect(db.getEncoderByIndex(pageB, 1)?.data.label).toBe('Otra página');
    expect(db.getEncoderByIndex(pageA, 1)?.data.label).toBe('Nuevo');
    expect(() => db.createEncoder({ id: 'dup-1', page_id: pageA, encoder_index: 1, data: {} } as any))
      .toThrow(/UNIQUE/i);
  });

  it.skipIf(!hasRealDb)('validación mínima: página, índice entero >= 0 y data objeto JSON', () => {
    expect(() => db.upsertEncoder({ page_id: 'nope', encoder_index: 0, data: {} })).toThrow(/no encontrada/i);
    expect(() => db.upsertEncoder({ page_id: pageA, encoder_index: -1, data: {} })).toThrow(/inválido/i);
    expect(() => db.upsertEncoder({ page_id: pageA, encoder_index: 1.5, data: {} })).toThrow(/inválido/i);
    expect(() => db.upsertEncoder({ page_id: pageA, encoder_index: 3, data: [1, 2] as any })).toThrow(/inválida/i);
    expect(() => db.upsertEncoder({ page_id: pageA, encoder_index: 3, data: 'no-json{' })).toThrow(/inválida/i);
    expect(() => db.upsertEncoder({ page_id: pageA, encoder_index: 3, data: { triggers: [] } as any })).toThrow(/inválida/i);
    expect(() => db.upsertEncoder({ page_id: pageA, encoder_index: 3, data: { triggers: { push: 7 } } as any })).toThrow(/inválida/i);
    // data already serialized (one layer) is accepted and stored as an object.
    const ok = db.upsertEncoder({ page_id: pageA, encoder_index: 3, data: JSON.stringify({ label: 'Str' }) as any });
    expect(ok.data).toEqual({ label: 'Str' });
    db.deleteEncoder(ok.id);
  });

  it.skipIf(!hasRealDb)('updateEncoderComplete mueve de índice y rechaza el ocupado; borrar funciona', () => {
    const enc0 = db.getEncoderByIndex(pageA, 0)!;
    expect(() => db.updateEncoderComplete(enc0.id, { encoder_index: 1 })).toThrow(/UNIQUE/i);
    const moved = db.updateEncoderComplete(enc0.id, { encoder_index: 5, data: { label: 'Movido' } });
    expect(moved.encoder_index).toBe(5);
    expect(db.getEncoderByIndex(pageA, 0)).toBeNull();
    expect(() => db.updateEncoder('nope', {})).toThrow(/no encontrado/i);
    expect(db.deleteEncoder(moved.id)).toBe(true);
    expect(db.deleteEncoder(moved.id)).toBe(false);
    expect(db.getEncoder(moved.id)).toBeNull();
  });

  it.skipIf(!hasRealDb)('borrar la página borra sus encoders; los botones quedan intactos', () => {
    const tmpPage = 'enc-page-tmp';
    db.createPage({ id: tmpPage, profile_id: 'enc-prof', name: 'Tmp', order_idx: 9, is_folder: 0, data: {} } as any);
    db.upsertEncoder({ page_id: tmpPage, encoder_index: 0, data: { label: 'X' } });
    db.deletePage(tmpPage);
    expect(db.getEncodersByPage(tmpPage)).toEqual([]);
    // Regression: pageA's buttons were not touched by all of the above.
    expect(db.getButtonsByPage(pageA).map((b) => [b.id, b.position, b.data.label])).toEqual([['enc-btn-a', 0, 'Tecla']]);
  });
});

describe('API /api/v1/encoders', () => {
  const pageId = 'enc-page-a';
  let encId = '';

  const call = (p: string, init?: RequestInit) => {
    const req = new Request(`http://localhost:3001${p}`, init);
    const url = new URL(req.url);
    return handleEncoders(req, {
      url, method: req.method, path: url.pathname, db,
      services: { wsManager: { broadcast() {} } } as any,
    });
  };
  const json = (init: RequestInit & { body?: any }) =>
    ({
      ...init,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(init.body ?? {}),
    }) as RequestInit;

  it.skipIf(!hasRealDb)('GET sin pageId → 400; página desconocida → 404', async () => {
    expect((await call('/api/v1/encoders'))!.status).toBe(400);
    expect((await call('/api/v1/encoders?pageId=nope'))!.status).toBe(404);
  });

  it.skipIf(!hasRealDb)('POST upsert: 201 al crear y 200 al sobrescribir el mismo índice', async () => {
    const createdRes = await call('/api/v1/encoders', json({ method: 'POST', body: { page_id: pageId, encoder_index: 2, data: ENC_DATA } }));
    expect(createdRes!.status).toBe(201);
    const created = await createdRes!.json();
    encId = created.id;
    expect(created.data).toEqual(ENC_DATA);

    const updatedRes = await call('/api/v1/encoders', json({ method: 'POST', body: { page_id: pageId, encoder_index: 2, data: { label: 'Sobreescrito' } } }));
    expect(updatedRes!.status).toBe(200);
    const updated = await updatedRes!.json();
    expect(updated.id).toBe(encId);
    expect(updated.data.label).toBe('Sobreescrito');

    const list = await (await call(`/api/v1/encoders?pageId=${pageId}`))!.json();
    expect(list.filter((e: any) => e.encoder_index === 2)).toHaveLength(1);
  });

  it.skipIf(!hasRealDb)('POST inválido: índice negativo → 400, página desconocida → 404, data no objeto → 400', async () => {
    expect((await call('/api/v1/encoders', json({ method: 'POST', body: { page_id: pageId, encoder_index: -1, data: {} } })))!.status).toBe(400);
    expect((await call('/api/v1/encoders', json({ method: 'POST', body: { page_id: 'nope', encoder_index: 0, data: {} } })))!.status).toBe(404);
    expect((await call('/api/v1/encoders', json({ method: 'POST', body: { page_id: pageId, encoder_index: 4, data: [1] } })))!.status).toBe(400);
  });

  it.skipIf(!hasRealDb)('GET por id, PUT y DELETE con 404 a desconocido', async () => {
    const got = await (await call(`/api/v1/encoders/${encId}`))!.json();
    expect(got.data.label).toBe('Sobreescrito');
    expect((await call('/api/v1/encoders/nope'))!.status).toBe(404);

    const put = await (await call(`/api/v1/encoders/${encId}`, json({ method: 'PUT', body: { data: { label: 'Por PUT' } } })))!.json();
    expect(put.data.label).toBe('Por PUT');
    expect((await call('/api/v1/encoders/nope', json({ method: 'PUT', body: { data: {} } })))!.status).toBe(404);

    const del = await (await call(`/api/v1/encoders/${encId}`, { method: 'DELETE' }))!.json();
    expect(del.success).toBe(true);
    expect((await call(`/api/v1/encoders/${encId}`))!.status).toBe(404);
    expect((await call(`/api/v1/encoders/${encId}`, { method: 'DELETE' }))!.status).toBe(404);
  });
});

describe('devices: modelos con diales persistibles', () => {
  const callDev = (p: string, init?: RequestInit) => {
    const req = new Request(`http://localhost:3001${p}`, init);
    const url = new URL(req.url);
    return handleDevices(req, {
      url, method: req.method, path: url.pathname, db,
      services: { wsManager: { broadcast() {} } } as any,
    });
  };
  const json = (init: RequestInit & { body?: any }) =>
    ({
      ...init,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(init.body ?? {}),
    }) as RequestInit;

  it.skipIf(!hasRealDb)('POST /devices acepta plus/plus-xl/studio/galleon-k100 con su tamaño de preset', async () => {
    const cases: Array<[string, any]> = [
      ['plus', { cols: 4, rows: 2 }],
      ['plus-xl', { cols: 9, rows: 4 }],
      ['studio', { cols: 16, rows: 2 }],
      ['galleon-k100', { cols: 3, rows: 4 }],
    ];
    for (const [model, size] of cases) {
      const res = await callDev('/api/v1/devices', json({ method: 'POST', body: { name: `Deck ${model}`, kind: 'deck', model } }));
      expect(res!.status).toBe(201);
      const created = await res!.json();
      expect(created.model).toBe(model);
      expect({ cols: created.cols, rows: created.rows }).toEqual(size);
      // Persisted as-is in the row (the model column is TEXT with no enum).
      expect(db.getDevice(created.id)?.model).toBe(model);
    }
    const bad = await callDev('/api/v1/devices', json({ method: 'POST', body: { name: 'X', kind: 'deck', model: 'inventado' } }));
    expect(bad!.status).toBe(400);
  });

  it.skipIf(!hasRealDb)('alignHardwareRowWithLiveGeometry persiste plus-xl desde modelInfo', () => {
    if (!db.getDevice('streamdeck-local')) {
      db.createDevice({ id: 'streamdeck-local', name: 'Stream Deck', kind: 'deck', model: null, cols: null, rows: null, hw_path: null } as any);
    }
    const drv: any = streamDeckDriver;
    drv.getGridGeometry = () => ({ cols: 9, rows: 4 });
    drv.getModelId = () => 'plus-xl';
    drv.getConnectedDevice = () => null;
    try {
      alignHardwareRowWithLiveGeometry(db);
      const row = db.getDevice('streamdeck-local')!;
      expect(row.model).toBe('plus-xl');
      expect(row.cols).toBe(9);
      expect(row.rows).toBe(4);
    } finally {
      delete drv.getGridGeometry;
      delete drv.getModelId;
      delete drv.getConnectedDevice;
    }
  });
});

describe('backup/restore con encoders', () => {
  it.skipIf(!hasRealDb)('buildBackup incluye encoders, valida y buildProfileBackup solo los del perfil', () => {
    db.upsertEncoder({ page_id: 'enc-page-a', encoder_index: 0, data: ENC_DATA });
    db.upsertEncoder({ page_id: 'enc-page-a', encoder_index: 1, data: { label: 'BKP-1' } });

    const b = buildBackup(db);
    expect(b.format).toBe(BACKUP_FORMAT);
    expect(b.version).toBe(BACKUP_VERSION);
    expect(validateBackup(b).valid).toBe(true);
    const inBackup = b.data.encoders.filter((e: any) => e.page_id === 'enc-page-a');
    expect(inBackup.map((e: any) => e.encoder_index).sort()).toEqual([0, 1]);
    expect(inBackup.find((e: any) => e.encoder_index === 0).data).toEqual(ENC_DATA);

    const dup: any = JSON.parse(JSON.stringify(b));
    dup.data.encoders.push({ ...dup.data.encoders[0] });
    const v = validateBackup(dup);
    expect(v.valid).toBe(false);
    expect(v.errors.some((e) => e.includes('duplicado'))).toBe(true);

    const profileBackup = buildProfileBackup(db, 'enc-prof')!;
    // The profile has two pages: A (idx 0,1) and B (idx 1 of the uniqueness test).
    expect(profileBackup.data.encoders.map((e: any) => `${e.page_id}:${e.encoder_index}`).sort())
      .toEqual(['enc-page-a:0', 'enc-page-a:1', 'enc-page-b:1']);
    expect(validateBackup(profileBackup).valid).toBe(true);
    const oldBackup = buildProfileBackup(db, 'old-prof')!.data.encoders;
    expect(oldBackup.map((e: any) => e.data.label)).toEqual(['Tras re-migrar']);
  });

  it.skipIf(!hasRealDb)('restore merge aplica encoders conservando ids (upsert por índice)', () => {
    const b: any = JSON.parse(JSON.stringify(buildBackup(db)));
    const target = b.data.encoders.find((e: any) => e.page_id === 'enc-page-a' && e.encoder_index === 1);
    const idBefore = target.id;
    target.data = { label: 'Restaurado' };
    const r = restoreBackup(db, b, { mode: 'merge', sections: ['encoders'] });
    expect(r.success).toBe(true);
    expect(r.restored.encoders).toBeGreaterThanOrEqual(1);
    const after = db.getEncoderByIndex('enc-page-a', 1)!;
    expect(after.id).toBe(idBefore);
    expect(after.data.label).toBe('Restaurado');
  });

  it.skipIf(!hasRealDb)('restore merge con id distinto en el mismo índice: una fila, datos del backup, id existente conservado', () => {
    const idBefore = db.getEncoderByIndex('enc-page-a', 1)!.id;
    const b: any = JSON.parse(JSON.stringify(buildBackup(db)));
    const target = b.data.encoders.find((e: any) => e.page_id === 'enc-page-a' && e.encoder_index === 1);
    target.id = 'enc-foreign-id';
    target.data = { label: 'IdDistinto' };
    const r = restoreBackup(db, b, { mode: 'merge', sections: ['encoders'] });
    expect(r.success).toBe(true);
    const rows = db.getEncodersByPage('enc-page-a').filter((e) => e.encoder_index === 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(idBefore);
    expect(rows[0].data.label).toBe('IdDistinto');
    expect(db.getEncoder('enc-foreign-id')).toBeNull();
  });

  it.skipIf(!hasRealDb)('retrocompat: restore merge de un backup SIN sección encoders conserva los existentes', () => {
    const before = db.getEncoderByIndex('enc-page-a', 1)!;
    const old: any = JSON.parse(JSON.stringify(buildBackup(db)));
    delete old.data.encoders;
    expect(validateBackup(old).valid).toBe(true);
    const r = restoreBackup(db, old, { mode: 'merge', sections: ['encoders'] });
    expect(r.success).toBe(true);
    expect(r.restored.encoders).toBeUndefined();
    const after = db.getEncoderByIndex('enc-page-a', 1)!;
    expect(after.id).toBe(before.id);
    expect(after.data).toEqual(before.data);
  });

  it.skipIf(!hasRealDb)('restore clean deja solo los encoders (y botones) del backup', () => {
    const partial: any = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      appVersion: 'test',
      createdAt: Date.now(),
      data: {
        profiles: [{ id: 'bkp-clean-prof', name: 'Solo', created_at: 1, updated_at: 1, data: {} }],
        pages: [{ id: 'bkp-clean-page', profile_id: 'bkp-clean-prof', name: 'Única', order_idx: 0, is_folder: 0, data: {} }],
        buttons: [{ id: 'bkp-clean-btn', page_id: 'bkp-clean-page', position: 0, data: { label: 'B' } }],
        encoders: [{ id: 'bkp-clean-enc', page_id: 'bkp-clean-page', encoder_index: 2, data: { label: 'Dial' } }],
        widgets: [],
        flows: [],
        automations: [],
        variables: [],
        assets: [],
        plugins: [],
        settings: {},
      },
    };
    expect(validateBackup(partial).valid).toBe(true);
    const r = restoreBackup(db, partial, { mode: 'clean' });
    expect(r.success).toBe(true);
    expect(db.getProfiles().map((p) => p.id)).toEqual(['bkp-clean-prof']);
    expect(db.getButtonsByPage('bkp-clean-page').map((b) => b.id)).toEqual(['bkp-clean-btn']);
    const encs = db.getEncodersByPage('bkp-clean-page');
    expect(encs.map((e) => e.id)).toEqual(['bkp-clean-enc']);
    expect(encs[0].encoder_index).toBe(2);
    expect(encs[0].data.label).toBe('Dial');
    // The above (enc-page-a and its encoder) no longer exists after the clean.
    expect(db.getPage('enc-page-a')).toBeNull();
    expect(db.getEncodersByPage('enc-page-a')).toEqual([]);
  });

  it.skipIf(!hasRealDb)('retrocompat: restore clean de un backup SIN sección encoders los elimina', () => {
    // After the previous clean bkp-clean-page remains with its encoder: the backup
    // old backup (no encoders key) in clean mode must leave the table empty.
    expect(db.getEncodersByPage('bkp-clean-page')).toHaveLength(1);
    const old: any = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      appVersion: 'test',
      createdAt: Date.now(),
      data: {
        profiles: [{ id: 'old-compat-prof', name: 'Viejo', created_at: 1, updated_at: 1, data: {} }],
        pages: [{ id: 'old-compat-page', profile_id: 'old-compat-prof', name: 'Pre-encoders', order_idx: 0, is_folder: 0, data: {} }],
        buttons: [{ id: 'old-compat-btn', page_id: 'old-compat-page', position: 0, data: { label: 'B' } }],
        widgets: [],
        flows: [],
        automations: [],
        variables: [],
        assets: [],
        plugins: [],
        settings: {},
      },
    };
    expect(old.data.encoders).toBeUndefined();
    expect(validateBackup(old).valid).toBe(true);
    const r = restoreBackup(db, old, { mode: 'clean' });
    expect(r.success).toBe(true);
    expect(db.getButtonsByPage('old-compat-page').map((b) => b.id)).toEqual(['old-compat-btn']);
    expect(db.getEncodersByPage('old-compat-page')).toEqual([]);
    expect(db.getPage('bkp-clean-page')).toBeNull();
    expect(db.getEncodersByPage('bkp-clean-page')).toEqual([]);
  });
});
