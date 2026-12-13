/**
 * backup-versions.test.ts — instantáneas versionadas + diff + restore
 * selectivo por páginas.
 *
 * Cubre: saveSnapshot (nombres únicos, nunca sobrescribe), listSnapshots
 * (orden y corruptos omitidos), loadSnapshot (id inválido y corrupto),
 * deleteSnapshot, diffBackup (added/removed/same/modified), restoreBackup
 * con `pages` (merge y clean solo reemplazan esas páginas) y las rutas
 * HTTP (list/snapshot/diff/restore/delete).
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-backupver-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import { buildBackup, restoreBackup } from '../backup';
import {
  saveSnapshot,
  listSnapshots,
  loadSnapshot,
  deleteSnapshot,
  diffBackup,
  getBackupsDir,
} from '../backup-store';
import { handleBackups } from '../api/backups';

let db: DatabaseService;
const wsCalls: any[] = [];
const services: any = { wsManager: { broadcast: (e: string, p: any) => wsCalls.push([e, p]) } };

function req(method: string, p: string, body?: any): any {
  return {
    json: async () => body ?? {},
  };
}
function ctx(method: string, p: string, body?: any): any {
  return {
    url: new URL(`http://localhost${p}`),
    method,
    path: p,
    db,
    services,
  };
}
async function call(method: string, p: string, body?: any) {
  const res = await handleBackups(req(method, p, body), ctx(method, p, body));
  return { status: res!.status, json: await res!.json() };
}

function seed(tag: string) {
  db.createProfile({ id: `pv-${tag}`, name: `PV ${tag}`, data: {} });
  db.createPage({ id: `pg-${tag}-1`, profile_id: `pv-${tag}`, name: 'P1', order_idx: 0, is_folder: 0, data: {} } as any);
  db.createPage({ id: `pg-${tag}-2`, profile_id: `pv-${tag}`, name: 'P2', order_idx: 1, is_folder: 0, data: {} } as any);
  db.createButton({ id: `bt-${tag}-1`, page_id: `pg-${tag}-1`, position: 0, data: { label: 'A' } } as any);
  db.createButton({ id: `bt-${tag}-2`, page_id: `pg-${tag}-2`, position: 0, data: { label: 'B' } } as any);
}

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
});

describe('instantáneas versionadas', () => {
  it('save/list/load/delete con nombres únicos', () => {
    seed('s1');
    const a = saveSnapshot(db, 'primera');
    const b = saveSnapshot(db, 'primera');
    expect(a.id).not.toBe(b.id);
    expect(a.name).toBe('primera');
    const list = listSnapshots();
    expect(list.length).toBe(2);
    expect(list[0].createdAt).toBeGreaterThanOrEqual(list[1].createdAt);
    expect(list[0].sections).toContain('pages');
    const loaded = loadSnapshot(a.id);
    expect(loaded.format).toBe('bundeck-backup');
    expect(() => loadSnapshot('../evil.json')).toThrow();
    expect(() => loadSnapshot('no-existe.json')).toThrow();
    expect(deleteSnapshot(b.id)).toBe(true);
    expect(listSnapshots().length).toBe(1);
    expect(deleteSnapshot(b.id)).toBe(true); // idempotente
  });

  it('ficheros corruptos se omiten en el listado', () => {
    fs.writeFileSync(path.join(getBackupsDir(), 'roto.json'), '{no json');
    fs.writeFileSync(path.join(getBackupsDir(), 'otro.txt'), 'hola');
    const list = listSnapshots();
    expect(list.every((s) => s.id !== 'roto.json')).toBe(true);
  });

  it('diff detecta added/removed/same/modified', () => {
    const snap = saveSnapshot(db, 'diff-base');
    const obj = loadSnapshot(snap.id);
    const d0 = diffBackup(db, snap.id, obj);
    expect(d0.pages.filter((p) => p.status === 'same').length).toBeGreaterThan(0);
    expect(d0.pages.some((p) => p.status !== 'same')).toBe(false);
    expect(d0.sections.find((s) => s.section === 'pages')!.snapshot).toBeGreaterThan(0);
    // Cambios: renombrar una, borrar otra, añadir una nueva.
    db.updatePage(`pg-s1-1`, { name: 'P1-renombrada' });
    db.deletePage(`pg-s1-2`);
    db.createPage({ id: 'pg-nueva', profile_id: 'pv-s1', name: 'Nueva', order_idx: 5, is_folder: 0, data: {} } as any);
    const d1 = diffBackup(db, snap.id, obj);
    const byId = new Map(d1.pages.map((p) => [p.id, p.status]));
    expect(byId.get('pg-s1-1')).toBe('modified');
    expect(byId.get('pg-s1-2')).toBe('removed');
    expect(byId.get('pg-nueva')).toBe('added');
  });

  it('restore con pages solo toca esas páginas (merge)', () => {
    seed('s2');
    const full = buildBackup(db);
    // Vacío total y restauro solo una página.
    db.deletePage('pg-s2-1');
    db.deletePage('pg-s2-2');
    expect(db.getPage('pg-s2-1')).toBeNull();
    const r = restoreBackup(db, full, { sections: ['profiles', 'pages', 'buttons'], pages: ['pg-s2-1'], mode: 'merge' });
    expect(r.success).toBe(true);
    expect(db.getPage('pg-s2-1')).not.toBeNull();
    expect(db.getPage('pg-s2-2')).toBeNull();
    expect(db.getButtonsByPage('pg-s2-1').length).toBe(1);
  });

  it('restore clean con pages reemplaza solo esas páginas', () => {
    db.updatePage('pg-s2-1', { name: 'Cambiada' });
    const full = buildBackup(db);
    db.updatePage('pg-s2-1', { name: 'Otra' });
    db.createPage({ id: 'pg-s2-x', profile_id: 'pv-s2', name: 'Extra', order_idx: 9, is_folder: 0, data: {} } as any);
    const r = restoreBackup(db, full, { sections: ['pages', 'buttons'], pages: ['pg-s2-1'], mode: 'clean' });
    expect(r.success).toBe(true);
    expect(db.getPage('pg-s2-1')!.name).toBe('Cambiada');
    // La página extra (fuera del alcance) sobrevive al clean.
    expect(db.getPage('pg-s2-x')).not.toBeNull();
  });
});

describe('rutas HTTP de instantáneas', () => {
  it('list/snapshot/diff/restore/delete', async () => {
    const empty = await call('GET', '/api/v1/backups');
    expect(empty.status).toBe(200);
    const before = (empty.json.snapshots as any[]).length;

    const created = await call('POST', '/api/v1/backups/snapshot', { name: 'http' });
    expect(created.status).toBe(201);
    expect(typeof created.json.id).toBe('string');

    const listed = await call('GET', '/api/v1/backups');
    expect(listed.json.snapshots.length).toBe(before + 1);

    const diff = await call('GET', `/api/v1/backups/${encodeURIComponent(created.json.id)}/diff`);
    expect(diff.status).toBe(200);
    expect(Array.isArray(diff.json.pages)).toBe(true);
    expect(Array.isArray(diff.json.sections)).toBe(true);

    const badDiff = await call('GET', '/api/v1/backups/nope.json/diff');
    expect(badDiff.status).toBe(404);

    const restored = await call('POST', `/api/v1/backups/${encodeURIComponent(created.json.id)}/restore`, {
      sections: ['profiles', 'pages'],
      mode: 'merge',
    });
    expect(restored.status).toBe(200);
    expect(restored.json.success).toBe(true);

    const del = await call('DELETE', `/api/v1/backups/${encodeURIComponent(created.json.id)}`);
    expect(del.status).toBe(200);
    const listed2 = await call('GET', '/api/v1/backups');
    expect(listed2.json.snapshots.length).toBe(before);
  });
});
