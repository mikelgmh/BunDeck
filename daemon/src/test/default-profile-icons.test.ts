/**
 * default-profile-icons.test.ts — seeds and brand migration to Simple Icons.
 *
 * - New seeds use `si:youtube` / `si:twitch` / `si:spotify` (Lucide
 *   dropped brand icons and the HW painted them as text).
 * - The migration (`default.brandicons_si_v1`, run once) converts
 *   buttons with the exact old-seed signature and respects any
 *   user customization (a different label or icon).
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-brandicons-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import {
  ensureDefaultProfile,
  DEFAULT_BRANDICONS_MIGRATION_KEY,
} from '../default-profile';

// As in phase1-model.test.ts: action-runner.test.ts replaces '../db' with
// a global mock in the full run; the physical part only runs with the real DB.
const UNDER_MOCK = DatabaseService.name !== 'DatabaseService';
const itReal: typeof it = UNDER_MOCK ? (it.skip as any) : it;

let db: DatabaseService;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
}, 120_000);

function iconByPosition(pageId: string, position: number): string | undefined {
  const btn = db.getButtonsByPage(pageId).find((b) => b.position === position);
  return (btn?.data as any)?.icon;
}

describe('default profile: marcas Simple Icons', () => {
  itReal('los seeds nuevos usan `si:` para YouTube/Twitch/Spotify', () => {
    const r = ensureDefaultProfile(db);
    expect(r).not.toBeNull();
    const deck = r!.deckPageId;
    expect(iconByPosition(deck, 6)).toBe('si:youtube');
    expect(iconByPosition(deck, 7)).toBe('si:spotify');
    expect(iconByPosition(deck, 8)).toBe('si:twitch');
  });

  itReal('la migración convierte la firma del seed y respeta lo personalizado', () => {
    const r = ensureDefaultProfile(db);
    const deck = r!.deckPageId;
    const btns = db.getButtonsByPage(deck);
    const byPos = new Map(btns.map((b) => [b.position, b]));

    // Simulates old seeds + two user customizations.
    db.updateButton(byPos.get(6)!.id, { ...byPos.get(6)!.data, icon: 'Youtube' });
    db.updateButton(byPos.get(8)!.id, { ...byPos.get(8)!.data, icon: 'Twitch' });
    db.updateButton(byPos.get(7)!.id, { ...byPos.get(7)!.data, label: 'Mi música', icon: 'Music' });
    db.updateButton(byPos.get(5)!.id, { ...byPos.get(5)!.data, label: 'YouTube', icon: 'Play' });
    db.deleteSetting(DEFAULT_BRANDICONS_MIGRATION_KEY);

    const out = ensureDefaultProfile(db);
    expect(out!.seeded).toBe(true);
    expect(iconByPosition(deck, 6)).toBe('si:youtube');
    expect(iconByPosition(deck, 8)).toBe('si:twitch');
    // Customizations intact: a different label / a different icon are untouched.
    const seven = db.getButtonsByPage(deck).find((b) => b.position === 7);
    expect((seven?.data as any)?.icon).toBe('Music');
    expect((seven?.data as any)?.label).toBe('Mi música');
    expect(iconByPosition(deck, 5)).toBe('Play');
    // Idempotent: a second pass with the setting flagged changes nothing.
    db.updateButton(byPos.get(6)!.id, { ...db.getButton(byPos.get(6)!.id)!.data, icon: 'si:youtube' });
    ensureDefaultProfile(db);
    expect(iconByPosition(deck, 6)).toBe('si:youtube');
    expect(db.getSetting(DEFAULT_BRANDICONS_MIGRATION_KEY)).toBe('1');
  });
});
