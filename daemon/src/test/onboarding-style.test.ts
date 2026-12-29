/**
 * onboarding-style.test.ts — estilo Minimal/Complete del wizard (Fase 1, 1.2).
 *
 * - BD fresca con seed intacto + minimal ⇒ solo queda `default`
 *   (work/gaming retirados con su veto `<id>.dismissed`, patrón DELETE).
 * - Seed con un botón añadido a mano ⇒ minimal no toca NADA
 *   (ni siquiera el otro perfil semilla intacto: todo-o-nada).
 * - Complete ⇒ seed intacto. Re-aplicar minimal es idempotente.
 * - Endpoint POST /api/v1/onboarding/style con la misma lógica.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-onboarding-style-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import {
  ensureDefaultProfile,
  applyOnboardingStyle,
  isSeedProfileIntact,
  DEFAULT_PROFILE_ID,
  WORK_PROFILE_ID,
  WORK_DECK_PAGE_ID,
  GAMING_PROFILE_ID,
  WORK_DISMISSED_KEY,
  GAMING_DISMISSED_KEY,
} from '../default-profile';
import { handleOnboarding } from '../api/onboarding';

// Como seed-profiles.test.ts: con el mock global de otro fichero, la DB real
// no está detrás de DatabaseService y estas pruebas físicas no aplican.
const UNDER_MOCK = DatabaseService.name !== 'DatabaseService';
const itReal: typeof it = UNDER_MOCK ? (it.skip as any) : it;

let db: DatabaseService;
const services: any = { wsManager: { broadcast: (..._a: any[]) => {} } };

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  ensureDefaultProfile(db, { locale: 'es' });
}, 120_000);

function profileIds(): string[] {
  return db.getProfiles().map((p) => p.id).sort();
}

function reseedWorkGaming() {
  db.deleteSetting(WORK_DISMISSED_KEY);
  db.deleteSetting(GAMING_DISMISSED_KEY);
  ensureDefaultProfile(db, { locale: 'es' });
}

async function postStyle(style: unknown) {
  const res = await handleOnboarding(
    new Request('http://localhost:3001/api/v1/onboarding/style', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ style }),
    }),
    {
      url: new URL('http://localhost:3001/api/v1/onboarding/style'),
      method: 'POST',
      path: '/api/v1/onboarding/style',
      db,
      services,
    } as any,
  );
  return { status: res!.status, body: await res!.json() };
}

describe('onboarding style (1.2)', () => {
  itReal('complete no toca el seed intacto', () => {
    expect(isSeedProfileIntact(db, DEFAULT_PROFILE_ID)).toBe(true);
    expect(isSeedProfileIntact(db, WORK_PROFILE_ID)).toBe(true);
    expect(isSeedProfileIntact(db, GAMING_PROFILE_ID)).toBe(true);

    const result = applyOnboardingStyle(db, 'complete');
    expect(result).toEqual({ style: 'complete', applied: false, removedProfileIds: [], reason: 'complete-noop' });
    expect(profileIds()).toEqual(['default', 'gaming', 'work']);
  });

  itReal('minimal con seed intacto retira work/gaming con veto y es idempotente', () => {
    const result = applyOnboardingStyle(db, 'minimal');
    expect(result.applied).toBe(true);
    expect(result.removedProfileIds.sort()).toEqual(['gaming', 'work']);
    expect(profileIds()).toEqual(['default']);
    expect(db.getSetting(WORK_DISMISSED_KEY)).toBe('1');
    expect(db.getSetting(GAMING_DISMISSED_KEY)).toBe('1');
    expect(isSeedProfileIntact(db, DEFAULT_PROFILE_ID)).toBe(true);

    const again = applyOnboardingStyle(db, 'minimal');
    expect(again.applied).toBe(true);
    expect(again.removedProfileIds).toEqual([]);
    expect(profileIds()).toEqual(['default']);
  });

  itReal('seed modificado (botón añadido a mano): minimal no toca NADA', () => {
    reseedWorkGaming();
    expect(profileIds()).toEqual(['default', 'gaming', 'work']);
    expect(isSeedProfileIntact(db, WORK_PROFILE_ID)).toBe(true);

    db.createButton({
      id: 'work-manual-btn',
      page_id: WORK_DECK_PAGE_ID,
      position: 99,
      data: { label: 'Manual del usuario' },
    } as any);

    expect(isSeedProfileIntact(db, WORK_PROFILE_ID)).toBe(false);
    const result = applyOnboardingStyle(db, 'minimal');
    expect(result).toEqual({ style: 'minimal', applied: false, removedProfileIds: [], reason: 'seed-modified' });
    // Ni work (modificado) ni gaming (intacto): todo-o-nada.
    expect(profileIds()).toEqual(['default', 'gaming', 'work']);
    expect(db.getButtonsByPage(WORK_DECK_PAGE_ID).some((b: any) => b.id === 'work-manual-btn')).toBe(true);
  });

  itReal('endpoint POST style: valida entrada y refleja la lógica segura', async () => {
    const bad = await postStyle('banana');
    expect(bad.status).toBe(400);

    const complete = await postStyle('complete');
    expect(complete.status).toBe(200);
    expect(complete.body.reason).toBe('complete-noop');

    // Sigue el seed modificado del test anterior: minimal no retira nada.
    const minimal = await postStyle('minimal');
    expect(minimal.status).toBe(200);
    expect(minimal.body.applied).toBe(false);
    expect(minimal.body.reason).toBe('seed-modified');
    expect(profileIds()).toContain('work');
    expect(profileIds()).toContain('gaming');
  });
});
