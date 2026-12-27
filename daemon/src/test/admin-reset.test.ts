/**
 * admin-reset.test.ts — POST /api/v1/admin/reset (full reset).
 *
 * Covers:
 *  - Without { confirm: true } → 400 and the DB untouched.
 *  - With confirmation → deletes profiles/pages/buttons/variables/settings/
 *    external plugins and restores a fresh install (seed profiles
 *    `default`, `work` and `gaming` with 5 pages each + built-in plugins).
 *  - Respects the language: preserves `ui.language` across the wipe and reseeds in
 *    that locale; a body `locale` takes priority over the stored one.
 *  - Idempotent: two resets in a row never leave the DB empty.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-admin-reset-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import { ensureDefaultProfile, DEFAULT_PROFILE_ID } from '../default-profile';
import { handleAdmin } from '../api/admin';

/**
 * The full suite (`bun test`) runs with the global in-memory mock from
 * `action-runner.test.ts` (`mock.module('../db')` is process-global and
 * unmocked exports fall through to the real module): there `initDatabase` is
 * a noop and `DatabaseService` is built uninitialized. With real sqlite,
 * building without a prior `initDatabase()` throws 'Database not initialized'.
 * The real-reset tests (wipe+reseed over sqlite) only run with a
 * real DB (isolated file); in the suite they are skipped without dirtying the
 * shared mock (a leftover `default.dismissed` would break page-grid).
 */
let hasRealDb = false;
try {
  // Mock-vs-real probe (see comment above). At module level: evaluated
  // when the file loads, before `skipIf` needs it. With the mock it
  // builds uninitialized; with real sqlite it throws ('Database not
  // initialized'). If an earlier file already initialized for real, the probe
  // reports mock (skipped: safe direction, stays green).
  new DatabaseService();
  hasRealDb = false;
} catch {
  hasRealDb = true;
}

let db: DatabaseService;
const services: any = {};

beforeAll(async () => {
  // bun imports ALL files before running: re-pin the data dir
  // here (the rest of the suite's pattern) instead of inheriting another file's.
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  // Simulates daemon startup (initDatabase does not create the profile).
  // Real DB only: in the suite the mock is shared and stays clean.
  if (hasRealDb) ensureDefaultProfile(db);
});

function ctx(path: string, method: string) {
  return {
    url: new URL(`http://localhost:3001${path}`),
    method,
    path,
    db,
    services,
  };
}

function postReset(body: unknown) {
  return handleAdmin(
    new Request('http://localhost:3001/api/v1/admin/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    ctx('/api/v1/admin/reset', 'POST'),
  );
}

function seedCustom(tag: string) {
  const p = db.createProfile({ id: `custom-${tag}`, name: `Custom ${tag}`, data: {} });
  db.createPage({ id: `custom-page-${tag}`, profile_id: p.id, name: 'Pantalla custom', order_idx: 0, is_folder: 0, data: {} } as any);
  db.createButton({ id: `custom-btn-${tag}`, page_id: `custom-page-${tag}`, position: 0, data: { label: 'X', actions: [] } } as any);
  db.setVariable(`custom_var_${tag}`, 'secreto', 'text');
  db.setSetting(`custom.key.${tag}`, '1');
  db.upsertPluginRecord({ id: `custom-plugin-${tag}`, name: 'Externo', version: '9.9.9', manifest: { id: `custom-plugin-${tag}` }, enabled: 1, source_type: 'zip' } as any);
}

describe('POST /api/v1/admin/reset', () => {
  it('sin confirm:true responde 400 sin tocar nada', async () => {
    seedCustom('noconfirm');
    const before = db.getProfiles().map((p) => p.id).sort();
    for (const bad of [{}, { confirm: false }, { confirm: 'true' }, null]) {
      const res = await postReset(bad);
      expect(res).not.toBeNull();
      expect(res!.status).toBe(400);
      const body = await res!.json();
      expect(body.error).toBeDefined();
    }
    expect(db.getProfiles().map((p) => p.id).sort()).toEqual(before);
    expect(db.getProfile('custom-noconfirm')).not.toBeNull();
    expect(db.getVariable('custom_var_noconfirm')?.value).toBe('secreto');
  });

  it.skipIf(!hasRealDb)('con confirm:true borra todo y restaura la instalación fresca', async () => {
    seedCustom('doomed');
    // The user had deleted seed profiles before: the reset recreates them anyway.
    db.deleteProfile(DEFAULT_PROFILE_ID);
    db.setSetting('default.dismissed', '1');
    db.deleteProfile('work');
    db.setSetting('work.dismissed', '1');

    const res = await postReset({ confirm: true });
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(body.success).toBe(true);
    expect(body.reset).toBe(true);
    expect(body.profileId).toBe(DEFAULT_PROFILE_ID);

    // Only the 3 seed profiles remain, 5 pages each.
    const profiles = db.getProfiles();
    expect(profiles.map((p) => p.id).sort()).toEqual(['default', 'gaming', 'work']);
    for (const pid of ['default', 'work', 'gaming']) {
      const pageIds = db.getPagesByProfile(pid).map((p) => p.id).sort();
      expect(pageIds).toEqual(
        [`${pid}-page-deck`, `${pid}-page-libre`, `${pid}-page-mini`, `${pid}-page-neo`, `${pid}-page-xl`].sort()
      );
    }
    // Seed pages come with buttons (never an empty DB).
    let buttons = 0;
    for (const p of db.getProfiles()) {
      for (const pg of db.getPagesByProfile(p.id)) {
        buttons += db.getButtonsByPage(pg.id).length;
      }
    }
    expect(buttons).toBeGreaterThan(0);
    expect(body.buttons).toBe(buttons);

    // Custom traces deleted.
    expect(db.getProfile('custom-doomed')).toBeNull();
    expect(db.getProfile('custom-noconfirm')).toBeNull();
    expect(db.getVariable('custom_var_doomed')).toBeNull();
    expect(db.getSetting('custom.key.doomed')).toBeNull();
    expect(db.getSetting('default.dismissed')).toBeNull();
    expect(db.getSetting('work.dismissed')).toBeNull();
    expect(db.getSetting('gaming.dismissed')).toBeNull();
    expect(db.getPlugin('custom-plugin-doomed' as string)).toBeNull();
    expect(db.getSetting('current.profile_id')).toBe(DEFAULT_PROFILE_ID);

    // Built-in plugins present and enabled; external ones gone.
    const plugins = db.getPlugins();
    expect(plugins.length).toBeGreaterThan(10);
    expect(plugins.some((p) => p.id === 'shell')).toBe(true);
    expect(plugins.every((p) => (p as any).source_type === 'builtin')).toBe(true);
    expect(body.plugins).toBe(plugins.length);
  });

  it.skipIf(!hasRealDb)('es idempotente: dos resets seguidos dejan instalación fresca', async () => {
    const first = await (await postReset({ confirm: true }))!.json();
    const second = await (await postReset({ confirm: true }))!.json();
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(db.getProfiles().map((p) => p.id).sort()).toEqual(['default', 'gaming', 'work']);
    for (const pid of ['default', 'work', 'gaming']) {
      expect(db.getPagesByProfile(pid)).toHaveLength(5);
    }
    expect(db.getPlugins().length).toBeGreaterThan(10);
  });

  it.skipIf(!hasRealDb)('el reset respeta el idioma guardado (ui.language)', async () => {
    db.setSetting('ui.language', 'en');
    const res = await postReset({ confirm: true });
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    // The language survives the full wipe and the seed comes out in English.
    expect(db.getSetting('ui.language')).toBe('en');
    expect(db.getPagesByProfile(DEFAULT_PROFILE_ID).map((p) => p.name)).toContain('Free Panel');
    const deck = db.getPage('default-page-deck')!;
    expect(db.getButtonsByPage(deck.id).map((b) => (b.data as any)?.label)).toContain('Next');
    // And an explicit body `locale` takes priority over the stored one.
    db.setSetting('ui.language', 'en');
    const resEs = await postReset({ confirm: true, locale: 'es' });
    expect(resEs!.status).toBe(200);
    expect(db.getSetting('ui.language')).toBe('es');
    expect(db.getPagesByProfile(DEFAULT_PROFILE_ID).map((p) => p.name)).toContain('Panel libre');
  });

  it('invitado LAN (via invite) recibe 403 sin tocar la BD', async () => {
    const { markLanContext } = await import('../http/lan-guard');
    const req = new Request('http://localhost:3001/api/v1/admin/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    markLanContext(req, { via: 'invite', peerIp: '192.168.1.50' });
    const before = db.getProfiles().map((p) => p.id).sort();
    const res = await handleAdmin(req, ctx('/api/v1/admin/reset', 'POST'));
    expect(res).not.toBeNull();
    expect(res!.status).toBe(403);
    expect(((await res!.json()) as any).code).toBe('LAN_HOST_ONLY');
    expect(db.getProfiles().map((p) => p.id).sort()).toEqual(before);
  });
});
