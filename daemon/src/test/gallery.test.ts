/**
 * gallery.test.ts — demo template gallery (1 click).
 *
 * Covers: GET lists the 3 seed templates (default/work/gaming) with
 * per-page counts, POST install creates a new profile with fresh IDs
 * (without overwriting the seed), unique names under collisions and a 400 for
 * an unknown template.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-gallery-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import { handleGallery } from '../api/gallery';

let db: DatabaseService;

function ctx(method: string, p: string, body?: any): any {
  const req: any = {
    json: async () => body ?? {},
  };
  return {
    url: new URL(`http://localhost${p}`),
    method,
    path: p,
    db,
    services: {},
    _req: req,
  };
}

async function call(method: string, p: string, body?: any) {
  const c = ctx(method, p, body);
  const res = await handleGallery(c._req, c);
  const json = await res!.json();
  return { status: res!.status, json };
}

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
});

describe('gallery', () => {
  it('GET lista las plantillas semilla con conteos', async () => {
    const { status, json } = await call('GET', '/api/v1/gallery');
    expect(status).toBe(200);
    expect(Array.isArray(json.templates)).toBe(true);
    expect(json.templates.map((t: any) => t.id).sort()).toEqual(['default', 'gaming', 'work']);
    for (const t of json.templates) {
      expect(t.pages.length).toBe(5);
      expect(t.counts.pages).toBe(5);
      expect(t.counts.buttons).toBeGreaterThan(0);
    }
  });

  it('install crea un perfil nuevo con botones y nombre único', async () => {
    const before = db.getProfiles().length;
    const first = await call('POST', '/api/v1/gallery/install', { templateId: 'work' });
    expect(first.status).toBe(201);
    expect(typeof first.json.profileId).toBe('string');
    expect(db.getProfiles().length).toBe(before + 1);
    const pages = db.getPagesByProfile(first.json.profileId);
    expect(pages.length).toBe(5);
    const totalButtons = pages.reduce((n, pg) => n + db.getButtonsByPage(pg.id).length, 0);
    expect(totalButtons).toBeGreaterThan(0);
    // The original seed is not touched.
    expect(db.getProfile('work')).toBeDefined();

    const second = await call('POST', '/api/v1/gallery/install', { templateId: 'work' });
    expect(second.status).toBe(201);
    expect(second.json.profileName).not.toBe(first.json.profileName);
  });

  it('install rechaza plantillas desconocidas', async () => {
    const { status } = await call('POST', '/api/v1/gallery/install', { templateId: 'simracing' });
    expect(status).toBe(400);
    const empty = await call('POST', '/api/v1/gallery/install', {});
    expect(empty.status).toBe(400);
  });
});
