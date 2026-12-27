/**
 * seed-i18n.test.ts — seed profiles in the user's language (ES/EN).
 *
 * - `buildSeedSpecs('es'|'en')`: page names, descriptions,
 *   labels, textTop/Bottom and demo texts come out in the requested locale.
 * - `resolveSeedLocale`: `ui.language` setting (inherited `ui.locale` too) →
 *   OS locale → `'en'`.
 * - `ensureDefaultProfile`: respects the stored locale; changing the language
 *   does NOT re-translate, duplicate pages or stomp customizations (custom
 *   labels, own profiles, manual renames).
 * - `resetDatabaseToDefaults`: preserves `ui.language` and reseeds in it.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-seed-i18n-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService, resetDatabaseToDefaults } from '../db';
import {
  ensureDefaultProfile,
  buildSeedSpecs,
  normalizeSeedLocale,
  resolveSeedLocale,
  getSeedStamp,
  SEED_I18N_VERSION,
  DEFAULT_PROFILE_ID, WORK_PROFILE_ID, GAMING_PROFILE_ID,
} from '../default-profile';

// As in seed-profiles.test.ts: with the global mock the physical part only
// runs with the real DB.
const UNDER_MOCK = DatabaseService.name !== 'DatabaseService';
const itReal: typeof it = UNDER_MOCK ? (it.skip as any) : it;

let db: DatabaseService;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
}, 120_000);

function allButtonLabels(specs: ReturnType<typeof buildSeedSpecs>): string[] {
  const out: string[] = [];
  const walk = (v: any) => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'label' && typeof x === 'string') out.push(x);
        else walk(x);
      }
    }
  };
  walk(specs);
  return out;
}

describe('seed i18n: utilidades', () => {
  it('normalizeSeedLocale acepta BCP-47 y rechaza lo no soportado', () => {
    expect(normalizeSeedLocale('es')).toBe('es');
    expect(normalizeSeedLocale('es-ES')).toBe('es');
    expect(normalizeSeedLocale('EN')).toBe('en');
    expect(normalizeSeedLocale('en-US')).toBe('en');
    expect(normalizeSeedLocale('fr')).toBeNull();
    expect(normalizeSeedLocale('')).toBeNull();
    expect(normalizeSeedLocale(null)).toBeNull();
    expect(normalizeSeedLocale(42)).toBeNull();
  });

  it('resolveSeedLocale prioriza ui.language sobre ui.locale y el SO', () => {
    expect(resolveSeedLocale({ getSetting: (k: string) => (k === 'ui.language' ? 'en' : null) })).toBe('en');
    expect(resolveSeedLocale({ getSetting: (k: string) => (k === 'ui.language' ? 'es-ES' : null) })).toBe('es');
    expect(resolveSeedLocale({ getSetting: (k: string) => (k === 'ui.locale' ? 'en' : null) })).toBe('en');
    const fallback = resolveSeedLocale({ getSetting: () => null });
    expect(['es', 'en']).toContain(fallback);
  });

  it('buildSeedSpecs(es) sale en español', () => {
    const specs = buildSeedSpecs('es');
    const names = specs.flatMap((s) => s.pages.map((p) => p.name));
    expect(names).toContain('Panel libre');
    expect(names).not.toContain('Free Panel');
    const labels = allButtonLabels(specs);
    for (const es of ['Siguiente', 'Copiar', 'Bloquear', 'Foco 25’', 'Escena Juego', 'Volver al Deck']) {
      expect(labels).toContain(es);
    }
    const texts = JSON.stringify(specs);
    expect(texts).toContain('¡Hola desde BunDeck!');
    expect(texts).toContain('Perfil por defecto de BunDeck');
  });

  it('buildSeedSpecs(en) sale en inglés sin restos en español', () => {
    const specs = buildSeedSpecs('en');
    const names = specs.flatMap((s) => s.pages.map((p) => p.name));
    expect(names).toContain('Free Panel');
    expect(names).not.toContain('Panel libre');
    const labels = allButtonLabels(specs);
    for (const en of ['Next', 'Copy', 'Lock', 'Focus 25’', 'Game Scene', 'Back to Deck']) {
      expect(labels).toContain(en);
    }
    for (const es of ['Siguiente', 'Copiar', 'Bloquear', 'Foco 25’', 'Escena Juego', 'Volver al Deck', 'Panel libre']) {
      expect(labels).not.toContain(es);
    }
    const texts = JSON.stringify(specs);
    expect(texts).toContain('Hello from BunDeck!');
    expect(texts).not.toContain('¡Hola desde BunDeck!');
    expect(texts).toContain('Default BunDeck profile');
    // Invariants: ids, icons, URLs, hotkeys and action types intact.
    expect(specs.map((s) => s.profileId).sort()).toEqual(['default', 'gaming', 'work']);
    expect(texts).toContain('default-page-libre');
    expect(texts).toContain('si:youtube');
    expect(texts).toContain('https://open.spotify.com');
    expect(texts).toContain('ctrl+c');
    expect(texts).toContain('multimedia.multimedia');
  });
});

describe('seed i18n: siembra y reset', () => {
  itReal('siembra en español con ui.language=es y estampa la marca seed', () => {
    db.setSetting('ui.language', 'es');
    const r = ensureDefaultProfile(db);
    expect(r).not.toBeNull();
    const pages = db.getPagesByProfile(DEFAULT_PROFILE_ID);
    expect(pages.map((p) => p.name)).toContain('Panel libre');
    const deck = pages.find((p) => p.id === 'default-page-deck')!;
    const labels = db.getButtonsByPage(deck.id).map((b) => (b.data as any)?.label);
    expect(labels).toContain('Siguiente');
    expect(labels).not.toContain('Next');
    expect(getSeedStamp(db.getProfile(DEFAULT_PROFILE_ID))).toEqual({ v: SEED_I18N_VERSION, locale: 'es' });
  });

  itReal('cambiar el idioma no re-traduce, no duplica ni pisa personalizaciones', () => {
    ensureDefaultProfile(db);
    // User customizations: custom label, own profile and rename.
    const deck = db.getPagesByProfile(GAMING_PROFILE_ID).find((p) => p.name === 'Deck 5x3')!;
    const first = db.getButtonsByPage(deck.id).find((b) => b.position === 0)!;
    db.updateButton(first.id, { ...(first.data as any), label: 'Mi escena' });
    const custom = db.createProfile({ id: 'custom-i18n', name: 'Mío', data: {} });
    db.createPage({ id: 'custom-i18n-p', profile_id: custom.id, name: 'Pantalla', order_idx: 0, is_folder: 0, data: {} } as any);
    db.updateProfile(DEFAULT_PROFILE_ID, { name: 'Mi principal' });
    const before = db.getPagesByProfile(DEFAULT_PROFILE_ID).map((p) => p.id).sort();

    db.setSetting('ui.language', 'en');
    const r = ensureDefaultProfile(db)!;
    expect(r.profileIds.sort()).toEqual(['default', 'gaming', 'work']);

    // Nothing existing changes language or gets duplicated.
    expect(db.getPagesByProfile(DEFAULT_PROFILE_ID).map((p) => p.id).sort()).toEqual(before);
    expect(db.getPagesByProfile(DEFAULT_PROFILE_ID).map((p) => p.name)).toContain('Panel libre');
    expect(db.getPagesByProfile(DEFAULT_PROFILE_ID).map((p) => p.name)).not.toContain('Free Panel');
    expect((db.getButtonsByPage(deck.id).find((b) => b.position === 0)!.data as any).label).toBe('Mi escena');
    expect(db.getProfile('custom-i18n')!.name).toBe('Mío');
    // Manual rename of an already-existing canonical profile (no previous mark
    // from this startup) is respected.
    expect(db.getProfile(DEFAULT_PROFILE_ID)!.name).toBe('Mi principal');
    // Cleanup: returns the seed label so other tests are not contaminated.
    db.updateButton(first.id, { ...(db.getButton(first.id)!.data as any), label: 'Escena Juego' });
    db.updateProfile(DEFAULT_PROFILE_ID, { name: 'default' });
  });

  itReal('el reset preserva ui.language y resiembra en ese idioma', async () => {
    db.setSetting('ui.language', 'en');
    await resetDatabaseToDefaults();
    expect(db.getSetting('ui.language')).toBe('en');
    expect(db.getProfiles().map((p) => p.id).sort()).toEqual(['default', 'gaming', 'work']);
    const pages = db.getPagesByProfile(DEFAULT_PROFILE_ID);
    expect(pages.map((p) => p.name)).toContain('Free Panel');
    expect(pages.map((p) => p.name)).not.toContain('Panel libre');
    const deck = pages.find((p) => p.id === 'default-page-deck')!;
    const labels = db.getButtonsByPage(deck.id).map((b) => (b.data as any)?.label);
    expect(labels).toContain('Next');
    expect(labels).not.toContain('Siguiente');
    expect(getSeedStamp(db.getProfile(DEFAULT_PROFILE_ID))).toEqual({ v: SEED_I18N_VERSION, locale: 'en' });
    // Descriptions come out localized too.
    const workData = JSON.parse(db.getProfile(WORK_PROFILE_ID)!.data as string);
    const gamingData = JSON.parse(db.getProfile(GAMING_PROFILE_ID)!.data as string);
    expect(workData?.description).toContain('Work profile');
    expect(gamingData?.description).toContain('Gaming profile');
  });
});
