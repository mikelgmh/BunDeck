/**
 * onboarding-settings.test.ts — persistencia de onboarding en servidor
 * (Fase 0 paridad DashHub, tarea 0.1).
 *
 * Gobierno: `onboarded` nace 'false' en BD limpia; el POST existente a
 * /api/v1/settings lo persiste (normalizado a 'true'/'false') y sobrevive
 * a reabrir la BD (initDatabase de nuevo: INSERT OR IGNORE no pisa).
 * `onboarding.v1` queda sembrado a '1' como versión del payload futuro.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-onboarding-settings-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import { handleSystem } from '../api/system';

// Como seed-profiles.test.ts: en la suite completa otro fichero puede
// haber instalado un mock global de '../db' (action-runner); bajo mock,
// initDatabase/getSetting no son la BD real y estas pruebas no aplican.
const UNDER_MOCK = DatabaseService.name !== 'DatabaseService';
const itReal: typeof it = UNDER_MOCK ? (it.skip as any) : it;

let db: DatabaseService;
const services: any = { wsManager: { broadcast: (..._a: any[]) => {} } };

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
});

function ctx(path: string, method: string, query = '') {
  return {
    url: new URL(`http://localhost:3001${path}${query}`),
    method,
    path,
    db,
    services,
  };
}

async function getSettingViaApi(key: string) {
  const res = await handleSystem(
    new Request(`http://localhost:3001/api/v1/settings?key=${encodeURIComponent(key)}`),
    ctx('/api/v1/settings', 'GET', `?key=${encodeURIComponent(key)}`),
  );
  return res!.json();
}

async function postSetting(key: string, value: unknown) {
  const res = await handleSystem(
    new Request('http://localhost:3001/api/v1/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, value }),
    }),
    ctx('/api/v1/settings', 'POST'),
  );
  return res!.json();
}

describe('onboarding settings (0.1)', () => {
  itReal('BD limpia: onboarded=false por defecto y onboarding.v1 sembrado', async () => {
    expect(db.getSetting('onboarded')).toBe('false');
    expect(db.getSetting('onboarding.v1')).toBe('1');

    const one = await getSettingViaApi('onboarded');
    expect(one).toEqual({ key: 'onboarded', value: 'false' });

    const all = await (
      await handleSystem(
        new Request('http://localhost:3001/api/v1/settings'),
        ctx('/api/v1/settings', 'GET'),
      )
    )!.json();
    expect(all.onboarded).toBe('false');
    expect(all['onboarding.v1']).toBe('1');
  });

  itReal('POST onboarded=true (boolean) normaliza a true y persiste tras reabrir la BD', async () => {
    const posted = await postSetting('onboarded', true);
    // eco normalizado, sin variantes booleanas en BD
    expect(posted).toEqual({ key: 'onboarded', value: 'true' });
    expect(db.getSetting('onboarded')).toBe('true');

    // "Reinicio": initDatabase sobre el mismo data-dir (INSERT OR IGNORE
    // de defaults no debe pisar el valor guardado).
    process.env.BUNDECK_DATA_DIR = TMP;
    await initDatabase();
    db = new DatabaseService();
    expect(db.getSetting('onboarded')).toBe('true');

    const one = await getSettingViaApi('onboarded');
    expect(one.value).toBe('true');
  });

  itReal('wizardCompleted (2.0): default false y normaliza/persiste como onboarded', async () => {
    expect(db.getSetting('onboarding.wizardCompleted')).toBe('false');
    const one = await getSettingViaApi('onboarding.wizardCompleted');
    expect(one).toEqual({ key: 'onboarding.wizardCompleted', value: 'false' });

    expect((await postSetting('onboarding.wizardCompleted', true)).value).toBe('true');
    expect(db.getSetting('onboarding.wizardCompleted')).toBe('true');
    // Variante no reconocida normaliza a false (nunca true inventado).
    expect((await postSetting('onboarding.wizardCompleted', 'banana')).value).toBe('false');
    expect((await postSetting('onboarding.wizardCompleted', '1')).value).toBe('true');
  });

  itReal('whatsnew.seenVersion (4.2): se guarda tal cual y persiste', async () => {
    expect((await postSetting('whatsnew.seenVersion', '1.51.1')).value).toBe('1.51.1');
    expect(db.getSetting('whatsnew.seenVersion')).toBe('1.51.1');
    const one = await getSettingViaApi('whatsnew.seenVersion');
    expect(one.value).toBe('1.51.1');
    expect((await postSetting('whatsnew.seenVersion', ' 1.52.0 ')).value).toBe('1.52.0');
  });

  itReal('POST onboarded con variantes tolerantes y onboarding.v1 persiste', async () => {
    expect((await postSetting('onboarded', '1')).value).toBe('true');
    expect(db.getSetting('onboarded')).toBe('true');

    expect((await postSetting('onboarded', 'false')).value).toBe('false');
    expect(db.getSetting('onboarded')).toBe('false');

    await postSetting('onboarding.v1', '1');
    expect(db.getSetting('onboarding.v1')).toBe('1');
  });
});
