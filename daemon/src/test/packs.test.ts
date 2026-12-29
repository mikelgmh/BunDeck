/**
 * packs.test.ts — catálogo y aplicación de packs (Fase 2A, 2.1 + 2.4bis).
 *
 * - Ids de pack y specIds de página únicos; TODA acción referenciada existe
 *   en los manifiestos reales (pluginId + actionId, también anidadas en
 *   multiaction): una acción inventada haría fallar este test.
 * - Sin credenciales/rutas del autor en los params de los packs.
 * - Aplicación aditiva e idempotente por marcadores packId/packSpecId:
 *   re-aplicar no duplica perfiles/páginas/botones; un perfil personalizado
 *   preexistente queda byte a byte intacto.
 * - Integración minimal+gaming: minimal retira el seed gaming y el pack
 *   gaming crea su perfil propio sin conflicto (packId propio).
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-packs-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import {
  ensureDefaultProfile,
  applyOnboardingStyle,
  DEFAULT_PROFILE_ID,
  WORK_PROFILE_ID,
  GAMING_PROFILE_ID,
} from '../default-profile';
import { buildPacks, buildPackPageCatalog, applyOnboardingPacks } from '../packs';
import { getNativeManifests } from '../plugins/index';
import { handleOnboarding } from '../api/onboarding';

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

function validActions(): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const m of getNativeManifests() as any[]) {
    map.set(String(m.id), new Set((m.actions ?? []).map((a: any) => String(a.id))));
  }
  return map;
}

function collectActions(value: any, out: any[], depth = 0) {
  if (!value || typeof value !== 'object' || depth > 8) return;
  if (Array.isArray(value)) {
    for (const v of value) collectActions(v, out, depth + 1);
    return;
  }
  // Acción de nivel botón: {type:'plugin.action', pluginId, parameters}
  if (typeof value.type === 'string' && typeof value.pluginId === 'string' && 'parameters' in value) {
    out.push(value);
  }
  // Acción anidada de multiaction: {pluginId, actionId, params}
  if (typeof value.pluginId === 'string' && typeof value.actionId === 'string' && 'params' in value) {
    out.push(value);
  }
  for (const v of Object.values(value)) collectActions(v, out, depth + 1);
}

function parseData(raw: any): any {
  if (raw == null) return {};
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
  return raw;
}

function findByPackId(packId: string) {
  return db.getProfiles().find((p: any) => parseData(p.data)?.packId === packId) ?? null;
}

function countButtons(profileId: string): number {
  let n = 0;
  for (const pg of db.getPagesByProfile(profileId)) n += db.getButtonsByPage(pg.id).length;
  return n;
}

describe('packs catálogo (2.1)', () => {
  itReal('ids únicos, specIds únicos por pack y en el catálogo plano', () => {
    for (const locale of ['es', 'en'] as const) {
      const packs = buildPacks(locale);
      const ids = packs.map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toContain('streaming');
      expect(ids).toContain('gaming');
      expect(ids).toContain('office');
      expect(ids).toContain('home');
      expect(ids).toContain('creator');

      const allSpecIds: string[] = [];
      for (const pack of packs) {
        const own = pack.pages.map((p) => p.specId);
        expect(new Set(own).size).toBe(own.length);
        allSpecIds.push(...own);
        for (const page of pack.pages) {
          expect(page.specId.startsWith(`${pack.id}/`)).toBe(true);
          expect(page.buttons.length).toBeGreaterThan(0);
        }
      }
      expect(new Set(allSpecIds).size).toBe(allSpecIds.length);
      expect(buildPackPageCatalog(locale).length).toBe(allSpecIds.length);
    }
  });

  itReal('toda acción de todo pack existe en los manifiestos reales (es y en)', () => {
    const valid = validActions();
    for (const locale of ['es', 'en'] as const) {
      const found: any[] = [];
      for (const pack of buildPacks(locale)) {
        for (const page of pack.pages) collectActions(page.buttons, found);
      }
      expect(found.length).toBeGreaterThan(50);
      for (const a of found) {
        if (typeof a.type === 'string') {
          const [pluginId, ...rest] = a.type.split('.');
          const actionId = rest.join('.');
          expect(pluginId).toBe(a.pluginId);
          expect(valid.has(a.pluginId), `plugin inventado en pack: ${a.type}`).toBe(true);
          expect(valid.get(a.pluginId)!.has(actionId), `acción inventada en pack: ${a.type}`).toBe(true);
        } else {
          expect(valid.get(a.pluginId)?.has(a.actionId), `acción anidada inventada: ${a.pluginId}.${a.actionId}`).toBe(true);
        }
      }
    }
  });

  itReal('ningún param de pack lleva credenciales ni rutas locales del autor', () => {
    const bannedKeys = /^(apiKey|token|password|secret|bridgeIp|outputPath|host|port)$/i;
    const walk = (value: any) => {
      if (!value || typeof value !== 'object') return;
      for (const [k, v] of Object.entries(value)) {
        expect(bannedKeys.test(k), `param sensible ${k} en un pack`).toBe(false);
        if (typeof v === 'string') {
          expect(/^[a-zA-Z]:\\/.test(v), `ruta Windows en param: ${v}`).toBe(false);
          expect(v.startsWith('/home/') || v.startsWith('/Users/')).toBe(false);
        }
        walk(v);
      }
    };
    for (const pack of buildPacks('es')) {
      for (const page of pack.pages) walk(page.buttons);
    }
  });
});

describe('packs aplicación (2.4bis)', () => {
  itReal('minimal retira el seed gaming y el pack gaming crea perfil propio sin conflicto', () => {
    const style = applyOnboardingStyle(db, 'minimal');
    expect(style.applied).toBe(true);
    expect(db.getProfile(WORK_PROFILE_ID)).toBeNull();
    expect(db.getProfile(GAMING_PROFILE_ID)).toBeNull();

    const result = applyOnboardingPacks(db, { packIds: ['gaming'] }, 'es');
    expect(result.createdProfileIds).toContain('pack-gaming');
    const packProfile: any = findByPackId('gaming');
    expect(packProfile).not.toBeNull();
    expect(packProfile.id).toBe('pack-gaming');
    expect(parseData(packProfile.data).packId).toBe('gaming');
    const pages = db.getPagesByProfile('pack-gaming');
    expect(pages.length).toBe(5);
    for (const pg of pages) {
      expect(parseData(pg.data).packSpecId).toBeTruthy();
      expect(db.getButtonsByPage(pg.id).length).toBeGreaterThan(0);
    }
    // El seed gaming retirado sigue retirado (no resucita por el pack).
    expect(db.getProfile(GAMING_PROFILE_ID)).toBeNull();
  });

  itReal('aplica streaming + página suelta sin tocar un perfil personalizado preexistente', () => {
    // Perfil personalizado del usuario, con contenido propio.
    if (!db.getProfile('custom-1')) {
      db.createProfile({ id: 'custom-1', name: 'Mi perfil', data: { description: 'custom' } } as any);
      db.createPage({
        id: 'custom-page-1', profile_id: 'custom-1', name: 'Mi página', order_idx: 0,
        is_folder: 0, grid_cols: 5, grid_rows: 3, data: { layoutMode: 'classic', description: 'custom' },
      } as any);
      db.createButton({
        id: 'custom-btn-1', page_id: 'custom-page-1', position: 0,
        data: { label: 'Mío', actions: [{ type: 'hotkey.hotkey', pluginId: 'hotkey', parameters: { keys: 'ctrl+k' } }] },
      } as any);
    }
    const snapshot = () => JSON.stringify({
      profile: db.getProfile('custom-1'),
      pages: db.getPagesByProfile('custom-1'),
      buttons: db.getPagesByProfile('custom-1').map((p) => db.getButtonsByPage(p.id)),
    });
    const before = snapshot();

    const result = applyOnboardingPacks(db, { packIds: ['streaming'], pageSpecIds: ['office/foco'] }, 'es');
    expect(result.createdProfileIds).toContain('pack-streaming');
    const streaming: any = findByPackId('streaming');
    expect(streaming).not.toBeNull();
    expect(db.getPagesByProfile(streaming.id).length).toBe(3);
    expect(countButtons(streaming.id)).toBe(24);

    const loose = db.getPagesByProfile(DEFAULT_PROFILE_ID)
      .find((p: any) => parseData(p.data)?.packSpecId === 'office/foco');
    expect(loose).toBeTruthy();

    expect(snapshot()).toBe(before);
  });

  itReal('idempotente: re-aplicar no duplica perfiles, páginas ni botones', () => {
    const streaming: any = findByPackId('streaming');
    const pagesBefore = db.getPagesByProfile(streaming.id).length;
    const buttonsBefore = countButtons(streaming.id);
    const defaultButtonsBefore = countButtons(DEFAULT_PROFILE_ID);
    const profilesBefore = db.getProfiles().length;

    const again = applyOnboardingPacks(db, { packIds: ['streaming'], pageSpecIds: ['office/foco'] }, 'es');
    expect(again.createdProfileIds).toEqual([]);
    expect(again.createdPageIds).toEqual([]);
    expect(db.getProfiles().length).toBe(profilesBefore);
    expect(db.getPagesByProfile(streaming.id).length).toBe(pagesBefore);
    expect(countButtons(streaming.id)).toBe(buttonsBefore);
    expect(countButtons(DEFAULT_PROFILE_ID)).toBe(defaultButtonsBefore);
  });

  itReal('guard en código: páginas de un pack seleccionado no van sueltas a default', () => {
    const result = applyOnboardingPacks(db, { packIds: ['office'], pageSpecIds: ['office/foco'] }, 'es');
    const office: any = findByPackId('office');
    expect(office).not.toBeNull();
    // office/foco ya existía en default como página suelta (test anterior):
    // el guard no crea otra en default desde esta petición de pack.
    const inDefault = db.getPagesByProfile(DEFAULT_PROFILE_ID)
      .filter((p: any) => parseData(p.data)?.packSpecId === 'office/foco');
    expect(inDefault.length).toBe(1);
    // Y el pack office tiene su propia copia en su perfil.
    expect(db.getPagesByProfile(office.id).some((p: any) => parseData(p.data)?.packSpecId === 'office/foco')).toBe(true);
    void result;
  });

  itReal('endpoint GET packs y POST apply (id desconocido ⇒ 400)', async () => {
    const ctx = (path: string, method: string) => ({
      url: new URL(`http://localhost:3001${path}`), method, path, db, services,
    } as any);

    const getRes = await handleOnboarding(new Request('http://localhost:3001/api/v1/onboarding/packs'), ctx('/api/v1/onboarding/packs', 'GET'));
    expect(getRes!.status).toBe(200);
    const body = await getRes!.json();
    expect(body.packs.map((p: any) => p.id)).toContain('home');

    const bad = await handleOnboarding(
      new Request('http://localhost:3001/api/v1/onboarding/packs/apply', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ packIds: ['no-existe'] }),
      }),
      ctx('/api/v1/onboarding/packs/apply', 'POST'),
    );
    expect(bad!.status).toBe(400);

    const ok = await handleOnboarding(
      new Request('http://localhost:3001/api/v1/onboarding/packs/apply', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ packIds: ['home'] }),
      }),
      ctx('/api/v1/onboarding/packs/apply', 'POST'),
    );
    expect(ok!.status).toBe(200);
    const applied = await ok!.json();
    expect(applied.createdProfileIds).toContain('pack-home');
    expect(findByPackId('home')).not.toBeNull();
  });
});
