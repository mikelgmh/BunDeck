/**
 * plugin-detailed-missing.test.ts — 3.0: listDetailed expone el MISMO
 * missing/configured que el bundle de ajustes (computePluginSettingsStatus),
 * incluidos los overrides OAuth de Discord/Tuya, para que el badge web
 * "Falta configurar" nunca diverja del diálogo de ajustes.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-detailed-missing-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { PluginLoader } from '../plugin-loader';

// Como seed-profiles.test.ts: bajo el mock global de '../db' de la suite
// completa, listDetailed no refleja la BD real; se omite (no falla).
const UNDER_MOCK = DatabaseService.name !== 'DatabaseService';
const itReal: typeof it = UNDER_MOCK ? (it.skip as any) : it;

let db: DatabaseService;
let loader: PluginLoader;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  loader = new PluginLoader();
  const anyLoader = loader as any;
  try { await anyLoader.watcher?.close(); } catch {}
  anyLoader.watcher = undefined;
}, 120_000);

function detailed(id: string) {
  return loader.listDetailed().find((p: any) => p.id === id) as any;
}

describe('listDetailed missing (3.0)', () => {
  itReal('homeassistant: missing = bundle (requeridos sin rellenar), y se vacía al guardar', () => {
    const bundle = loader.getPluginSettingsBundle('homeassistant');
    const det = detailed('homeassistant');
    expect(det).toBeTruthy();
    expect(det.missing).toEqual(bundle.missing);
    expect(det.configured).toBe(bundle.configured);
    expect(det.requiresConfiguration).toBe(true);
    expect(det.missing).toEqual(expect.arrayContaining(['baseUrl', 'token']));

    loader.savePluginSettings('homeassistant', { baseUrl: 'http://ha:8123', token: 'tok' });
    const after = detailed('homeassistant');
    expect(after.missing).toEqual([]);
    expect(after.configured).toBe(true);
  });

  itReal('discord: detailed usa el missing OAuth especial del bundle, no el genérico []', () => {
    const bundle = loader.getPluginSettingsBundle('discord');
    const det = detailed('discord');
    expect(det).toBeTruthy();
    expect(det.missing).toEqual(bundle.missing);
    expect(det.configured).toBe(bundle.configured);
    expect(det.discordStatus).toBe((bundle as any).discordStatus ?? det.discordStatus);
    // Sin token guardado nunca puede decir configurado.
    expect(bundle.configured).toBe(false);
    expect(det.missing.length).toBeGreaterThan(0);
  });

  itReal('tuya: detailed refleja userCode/sesión igual que el bundle', () => {
    const bundle = loader.getPluginSettingsBundle('tuya');
    const det = detailed('tuya');
    expect(det.missing).toEqual(bundle.missing);
    expect(det.configured).toBe(bundle.configured);
    expect(det.tuyaStatus).toBe((bundle as any).tuyaStatus ?? det.tuyaStatus);
  });

  itReal('plugin sin requeridos: missing vacío y configurado en ambas lecturas', () => {
    const bundle = loader.getPluginSettingsBundle('obs');
    const det = detailed('obs');
    expect(det.missing).toEqual(bundle.missing);
    expect(det.configured).toBe(bundle.configured);
    void db;
  });
});
