/**
 * settings-color-favorites.test.ts — the custom color picker favorites
 * (`ui.colorFavorites`, a JSON array string) survive a settings write/read
 * cycle through the real API handler path.
 *
 * No new table: favorites ride the generic `settings` plumbing (the same
 * `POST/GET /api/v1/settings` the web `useColorFavorites` store uses), so
 * this locks the key contract instead of daemon logic.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-settings-fav-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import { handleSystem } from '../api/system';

const FAV_KEY = 'ui.colorFavorites';

let db: DatabaseService;
const services: any = { wsManager: { broadcast: (..._a: any[]) => {} } };

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
});

function ctx(fullPath: string, method: string) {
  return {
    url: new URL(`http://localhost:3001${fullPath}`),
    method,
    path: fullPath.split('?')[0],
    db,
    services,
  };
}

async function getKey(key: string): Promise<{ status: number; body: any }> {
  const full = `/api/v1/settings?key=${encodeURIComponent(key)}`;
  const res = await handleSystem(new Request(`http://localhost:3001${full}`), ctx(full, 'GET'));
  return { status: res!.status, body: await res!.json() };
}

async function postKey(key: string, value: string): Promise<{ status: number; body: any }> {
  const res = await handleSystem(
    new Request('http://localhost:3001/api/v1/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, value }),
    }),
    ctx('/api/v1/settings', 'POST'),
  );
  return { status: res!.status, body: await res!.json() };
}

describe('settings round-trip: ui.colorFavorites', () => {
  it('fresh DB default is null (no favorites yet)', async () => {
    const { status, body } = await getKey(FAV_KEY);
    expect(status).toBe(200);
    expect(body.key).toBe(FAV_KEY);
    expect(body.value).toBeNull();
  });

  it('POST a JSON array then GET reads it back verbatim', async () => {
    const posted = await postKey(FAV_KEY, JSON.stringify(['#123abc', '#ff8800']));
    expect(posted.status).toBe(200);
    const { body } = await getKey(FAV_KEY);
    expect(JSON.parse(body.value)).toEqual(['#123abc', '#ff8800']);
  });

  it('overwriting the list persists (unstar path)', async () => {
    await postKey(FAV_KEY, JSON.stringify(['#123abc']));
    await postKey(FAV_KEY, JSON.stringify([]));
    const { body } = await getKey(FAV_KEY);
    expect(JSON.parse(body.value)).toEqual([]);
  });

  it('DB value matches the API echo (single source of truth)', async () => {
    await postKey(FAV_KEY, JSON.stringify(['#123abc']));
    expect(db.getSetting(FAV_KEY)).toBe(JSON.stringify(['#123abc']));
  });
});
