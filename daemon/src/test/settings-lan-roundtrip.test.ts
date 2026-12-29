/**
 * settings-lan-roundtrip.test.ts — the LAN opt-in survives a settings
 * write/read cycle through the real API handler path.
 *
 * Guards the reported "toggle does not persist" symptom at the lowest
 * level: fresh DB default (null = secure off) plus POST/GET round-trips
 * for both values via handleSystem (the same code the panel calls).
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-settings-lan-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import { handleSystem } from '../api/system';

const LAN_KEY = 'network.lan_enabled';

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

describe('settings round-trip: network.lan_enabled', () => {
  it('fresh DB default is null (secure off), never an implicit on', async () => {
    const { status, body } = await getKey(LAN_KEY);
    expect(status).toBe(200);
    expect(body.key).toBe(LAN_KEY);
    expect(body.value).toBeNull();
  });

  it("POST '1' then GET reads back '1'", async () => {
    const posted = await postKey(LAN_KEY, '1');
    expect(posted.status).toBe(200);
    expect(posted.body.value).toBe('1');
    const { body } = await getKey(LAN_KEY);
    expect(body.value).toBe('1');
  });

  it("POST '0' then GET reads back '0' (re-disable persists too)", async () => {
    await postKey(LAN_KEY, '1');
    const posted = await postKey(LAN_KEY, '0');
    expect(posted.status).toBe(200);
    const { body } = await getKey(LAN_KEY);
    expect(body.value).toBe('0');
  });

  it('DB value matches the API echo (single source of truth)', async () => {
    await postKey(LAN_KEY, '1');
    expect(db.getSetting(LAN_KEY)).toBe('1');
  });
});
