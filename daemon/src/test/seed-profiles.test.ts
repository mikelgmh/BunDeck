/**
 * seed-profiles.test.ts — the 3 default profiles (`default`, `work`,
 * `gaming`).
 *
 * - First boot: creates the 3 profiles with 5 screens each
 *   (Deck 5x3, Mini 3x2, Neo 4x2, XL 8x4, Panel libre) with their sizes.
 * - Each profile uses its own palette (neutral / sober / neon) and buttons.
 * - Every seed action `type` exists in the manifests
 *   (`pluginId.actionId`): no invented types.
 * - Per-profile veto: deleting `work` marks `work.dismissed` and it is not recreated
 *   on its own; a factory reset (or recreating it by hand) brings it back.
 * - Idempotent: it does not stomp user edits nor duplicate buttons.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-seedprofiles-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import {
  ensureDefaultProfile,
  DEFAULT_PROFILE_ID, WORK_PROFILE_ID, GAMING_PROFILE_ID,
  DEFAULT_DISMISSED_KEY, WORK_DISMISSED_KEY, GAMING_DISMISSED_KEY,
  DEFAULT_PALETTE, WORK_PALETTE, GAMING_PALETTE,
} from '../default-profile';
import { getNativeManifests } from '../plugins/index';

// As in default-profile-icons.test.ts: with the global mock the physical part
// only runs with the real DB.
const UNDER_MOCK = DatabaseService.name !== 'DatabaseService';
const itReal: typeof it = UNDER_MOCK ? (it.skip as any) : it;

let db: DatabaseService;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  // Pinned locale: seed names/labels depend on `ui.language`
  // (see seed-i18n.test.ts for ES/EN); the Spanish content is asserted here.
  try { db.setSetting('ui.language', 'es'); } catch { /* mock: noop */ }
}, 120_000);

const EXPECTED_PAGES: Array<[string, number, number]> = [
  ['Deck 5x3', 5, 3],
  ['Mini 3x2', 3, 2],
  ['Neo 4x2', 4, 2],
  ['XL 8x4', 8, 4],
  ['Panel libre', 8, 4],
];

function validTypes(): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const m of getNativeManifests()) {
    map.set(m.id, new Set((m.actions ?? []).map((a: any) => a.id)));
  }
  return map;
}

describe('perfiles semilla', () => {
  itReal('crea default/work/gaming con 5 pantallas y sus tamaños', () => {
    const r = ensureDefaultProfile(db);
    expect(r).not.toBeNull();
    expect(r!.profileIds.sort()).toEqual(['default', 'gaming', 'work']);
    for (const pid of [DEFAULT_PROFILE_ID, WORK_PROFILE_ID, GAMING_PROFILE_ID]) {
      const pages = db.getPagesByProfile(pid);
      expect(pages.map((p) => p.name).sort()).toEqual(EXPECTED_PAGES.map(([n]) => n).sort());
      for (const [name, cols, rows] of EXPECTED_PAGES) {
        const pg = pages.find((p) => p.name === name)!;
        expect(pg, `${pid}/${name}`).toBeDefined();
        expect(pg.grid_cols, `${pid}/${name} cols`).toBe(cols);
        expect(pg.grid_rows, `${pid}/${name} rows`).toBe(rows);
      }
      // Every screen comes with buttons.
      for (const pg of pages) {
        expect(db.getButtonsByPage(pg.id).length, `${pid}/${pg.name}`).toBeGreaterThan(0);
      }
    }
    expect(db.getSetting('current.profile_id')).toBe(DEFAULT_PROFILE_ID);
  });

  itReal('cada perfil usa su paleta (colores distintos por perfil)', () => {
    ensureDefaultProfile(db);
    const firstBg = (pid: string) => {
      const deck = db.getPagesByProfile(pid).find((p) => p.name === 'Deck 5x3')!;
      const b = db.getButtonsByPage(deck.id).find((x) => x.position === 0)!;
      return (b.data as any)?.backgroundColor as string;
    };
    const d = firstBg(DEFAULT_PROFILE_ID);
    const w = firstBg(WORK_PROFILE_ID);
    const g = firstBg(GAMING_PROFILE_ID);
    expect(Object.values(DEFAULT_PALETTE)).toContain(d);
    expect(Object.values(WORK_PALETTE)).toContain(w);
    expect(Object.values(GAMING_PALETTE)).toContain(g);
    expect(new Set([d, w, g]).size).toBe(3);
  });

  itReal('todos los action types del seed existen en los manifiestos', () => {
    ensureDefaultProfile(db);
    const manifests = validTypes();
    const bad: string[] = [];
    const check = (type: string, pluginId: string, where: string) => {
      const [tPlugin, ...rest] = String(type).split('.');
      const tAction = rest.join('.');
      const actions = manifests.get(pluginId);
      if (!actions || !actions.has(tAction) || tPlugin !== pluginId) {
        bad.push(`${where}: ${type} (pluginId=${pluginId})`);
      }
    };
    for (const pid of [DEFAULT_PROFILE_ID, WORK_PROFILE_ID, GAMING_PROFILE_ID]) {
      for (const pg of db.getPagesByProfile(pid)) {
        for (const b of db.getButtonsByPage(pg.id)) {
          const actions = (b.data as any)?.actions ?? [];
          for (const a of actions) {
            check(a.type, a.pluginId, `${pid}/${pg.name}#${b.position}`);
            // nested multiaction: also validated.
            if (a.type === 'multiaction.run-sequence') {
              for (const s of a.parameters?.actions ?? []) {
                const t = s.type ?? `${s.pluginId}.${s.actionId}`;
                check(t, s.pluginId, `${pid}/${pg.name}#${b.position} (nested)`);
              }
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  itReal('el veto es por perfil: borrar work no lo recrea solo', () => {
    ensureDefaultProfile(db);
    db.deleteProfile(WORK_PROFILE_ID);
    db.setSetting(WORK_DISMISSED_KEY, '1');
    const r = ensureDefaultProfile(db)!;
    expect(r.profileIds.sort()).toEqual(['default', 'gaming']);
    expect(db.getProfile(WORK_PROFILE_ID)).toBeNull();
    // Bringing it back lifts the veto.
    db.deleteSetting(WORK_DISMISSED_KEY);
    const r2 = ensureDefaultProfile(db)!;
    expect(r2.profileIds.sort()).toEqual(['default', 'gaming', 'work']);
    expect(db.getPagesByProfile(WORK_PROFILE_ID)).toHaveLength(5);
  });

  itReal('idempotente: no duplica ni pisa ediciones', () => {
    ensureDefaultProfile(db);
    const deck = db.getPagesByProfile(GAMING_PROFILE_ID).find((p) => p.name === 'Deck 5x3')!;
    const before = db.getButtonsByPage(deck.id).length;
    const first = db.getButtonsByPage(deck.id).find((b) => b.position === 0)!;
    db.updateButton(first.id, { ...(first.data as any), label: 'Mi escena' });
    ensureDefaultProfile(db);
    ensureDefaultProfile(db);
    expect(db.getButtonsByPage(deck.id)).toHaveLength(before);
    const after = db.getButtonsByPage(deck.id).find((b) => b.position === 0)!;
    expect((after.data as any).label).toBe('Mi escena');
    // Cleanup: returns the seed label so other tests are not contaminated.
    db.updateButton(first.id, { ...(after.data as any), label: 'Escena Juego' });
    expect(db.getSetting(DEFAULT_DISMISSED_KEY)).toBeNull();
    expect(db.getSetting(GAMING_DISMISSED_KEY)).toBeNull();
  });
});
