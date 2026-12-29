/**
 * page-layouts.test.ts — validación de `pages.data.layouts` en el camino
 * real de escritura (PUT /api/v1/pages/:id), solo páginas libres.
 *
 * Hermético: DB real en tmp + página libre con 2 widgets (ids conocidos).
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-pagelayouts-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { PluginLoader } from '../plugin-loader';
import { ActionRunner } from '../action-runner';
import { setupAPIRoutes } from '../api/routes';

let loader: PluginLoader;
let runner: ActionRunner;
let freePageId: string;
let classicPageId: string;
let widgetA: string;
let widgetB: string;

const noopWs = {
  broadcast: () => {},
  broadcastButtonsReordered: () => {},
  broadcastButtonUpdate: () => {},
  broadcastButtonDeleted: () => {},
};

function req(method: string, url: string, body?: unknown): Request {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function api(method: string, url: string, body?: unknown) {
  const services: any = { wsManager: noopWs, pluginLoader: loader, actionRunner: runner, windowWatcher: {} };
  const res = await setupAPIRoutes(req(method, url, body), services);
  let json: any = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, json };
}

const layoutOk = () => ({
  phone: {
    cols: 4, rows: 8, scroll: true,
    at: { [widgetA]: [0, 0, 2, 1], [widgetB]: [0, 1, 4, 1] },
  },
});

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  const suffix = Math.random().toString(36).slice(2, 8);
  const db = new DatabaseService();
  const profileId = `prof-layouts-${suffix}`;
  freePageId = `page-free-${suffix}`;
  classicPageId = `page-classic-${suffix}`;
  widgetA = `w-a-${suffix}`;
  widgetB = `w-b-${suffix}`;
  db.createProfile({ id: profileId, name: 'Layouts', data: {} });
  db.createPage({
    id: freePageId, profile_id: profileId, name: 'Libre',
    order_idx: 0, is_folder: 0, grid_cols: 8, grid_rows: 4,
    data: { layoutMode: 'gridstack' },
  } as any);
  db.createPage({
    id: classicPageId, profile_id: profileId, name: 'Fija',
    order_idx: 1, is_folder: 0, grid_cols: 5, grid_rows: 3,
    data: {},
  } as any);
  db.createButton({ id: widgetA, page_id: freePageId, position: 0, x: 0, y: 0, w: 2, h: 1, data: {} } as any);
  db.createButton({ id: widgetB, page_id: freePageId, position: 1, x: 2, y: 0, w: 2, h: 1, data: {} } as any);

  loader = new PluginLoader();
  try { await (loader as any).watcher?.close(); } catch {}
  (loader as any).watcher = undefined;
  runner = new ActionRunner({} as any);
});

afterAll(() => {
  try { runner.dispose(); } catch {}
  try { (loader as any).dispose?.(); } catch {}
});

const putData = (pageId: string, data: any) => api('PUT', `/api/v1/pages/${pageId}`, { data });

describe('page layouts: validación en PUT /pages/:id', () => {
  it('layout válido en página libre pasa y persiste en data', async () => {
    const res = await putData(freePageId, { layoutMode: 'gridstack', layouts: layoutOk() });
    expect(res.status).toBe(200);
    const got = await api('GET', `/api/v1/pages/${freePageId}`);
    const data = typeof got.json.data === 'string' ? JSON.parse(got.json.data) : got.json.data;
    expect(data.layouts.phone.at[widgetA]).toEqual([0, 0, 2, 1]);
  });

  it('sin layouts todo igual que hoy (200)', async () => {
    const res = await putData(freePageId, { layoutMode: 'gridstack' });
    expect(res.status).toBe(200);
  });

  it('solape entre cajas del mismo layout se rechaza (400)', async () => {
    const res = await putData(freePageId, {
      layoutMode: 'gridstack',
      layouts: { phone: { cols: 4, rows: 8, scroll: true, at: { [widgetA]: [0, 0, 2, 2], [widgetB]: [1, 1, 2, 1] } } },
    });
    expect(res.status).toBe(400);
    expect(String(res.json?.error ?? '')).toMatch(/overlap/);
  });

  it('widget desconocido en at se rechaza (400)', async () => {
    const res = await putData(freePageId, {
      layoutMode: 'gridstack',
      layouts: { phone: { cols: 4, rows: 8, at: { 'no-existe': [0, 0, 1, 1] } } },
    });
    expect(res.status).toBe(400);
    expect(String(res.json?.error ?? '')).toMatch(/unknown widget/);
  });

  it('más de 8 layouts se rechaza (400)', async () => {
    const layouts: Record<string, any> = {};
    for (let i = 0; i < 9; i++) layouts[`l${i}`] = { cols: 4, rows: 8, at: {} };
    const res = await putData(freePageId, { layoutMode: 'gridstack', layouts });
    expect(res.status).toBe(400);
    expect(String(res.json?.error ?? '')).toMatch(/at most 8/);
  });

  it('caja fuera de bounds se rechaza (400)', async () => {
    const res = await putData(freePageId, {
      layoutMode: 'gridstack',
      layouts: { phone: { cols: 4, rows: 8, at: { [widgetA]: [3, 7, 2, 2] } } },
    });
    expect(res.status).toBe(400);
    expect(String(res.json?.error ?? '')).toMatch(/out of bounds/);
  });

  it('página classic con layouts se rechaza (400)', async () => {
    const res = await putData(classicPageId, { layouts: { phone: { cols: 4, rows: 8, at: {} } } });
    expect(res.status).toBe(400);
    expect(String(res.json?.error ?? '')).toMatch(/free or cells/);
  });

  it('en POST (página nueva sin widgets) layouts se rechaza (400)', async () => {
    const res = await api('POST', '/api/v1/pages', {
      profile_id: (await api('GET', `/api/v1/pages/${freePageId}`)).json.profile_id,
      name: `Nueva ${Math.random()}`,
      data: { layoutMode: 'gridstack', layouts: { phone: { cols: 4, rows: 8, at: {} } } },
    });
    expect(res.status).toBe(400);
  });

  it('borrar un widget lo retira de los at[] guardados', async () => {
    const ok = await putData(freePageId, { layoutMode: 'gridstack', layouts: layoutOk() });
    expect(ok.status).toBe(200);
    const db = new DatabaseService();
    db.deleteButton(widgetB);
    const got = await api('GET', `/api/v1/pages/${freePageId}`);
    const data = typeof got.json.data === 'string' ? JSON.parse(got.json.data) : got.json.data;
    expect(data.layouts.phone.at[widgetB]).toBeUndefined();
    expect(data.layouts.phone.at[widgetA]).toEqual([0, 0, 2, 1]);
  });
});
