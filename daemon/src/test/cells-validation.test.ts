/**
 * cells-validation.test.ts — fits de daemon para páginas CELDAS (fase final
 * item 253): bounds cols×rows declarados + sin solapes, solo en la API del
 * editor. Libre no valida filas (crecen) ni solapes nuevos; classic intacto.
 *
 * Hermético: DB real en tmp + páginas celdas/libre/clásica propias.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-cells-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { PluginLoader } from '../plugin-loader';
import { ActionRunner } from '../action-runner';
import { setupAPIRoutes } from '../api/routes';

let loader: PluginLoader;
let runner: ActionRunner;
let cellsPageId: string;
let freePageId: string;
let classicPageId: string;
let widgetA = '';
let widgetB = '';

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

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  const suffix = Math.random().toString(36).slice(2, 8);
  const db = new DatabaseService();
  const profileId = `prof-cells-${suffix}`;
  cellsPageId = `page-cells-${suffix}`;
  freePageId = `page-free-${suffix}`;
  classicPageId = `page-classic-${suffix}`;
  db.createProfile({ id: profileId, name: 'Cells', data: {} });
  db.createPage({
    id: cellsPageId, profile_id: profileId, name: 'Celdas',
    order_idx: 0, is_folder: 0, grid_cols: 4, grid_rows: 2,
    data: { layoutMode: 'cells' },
  } as any);
  db.createPage({
    id: freePageId, profile_id: profileId, name: 'Libre',
    order_idx: 1, is_folder: 0, grid_cols: 4, grid_rows: 2,
    data: { layoutMode: 'gridstack' },
  } as any);
  db.createPage({
    id: classicPageId, profile_id: profileId, name: 'Fija',
    order_idx: 2, is_folder: 0, grid_cols: 4, grid_rows: 2,
    data: {},
  } as any);

  loader = new PluginLoader();
  try { await (loader as any).watcher?.close(); } catch {}
  (loader as any).watcher = undefined;
  runner = new ActionRunner({} as any);

  const a = await api('POST', '/api/v1/buttons', {
    page_id: cellsPageId, position: 0, x: 0, y: 0, w: 2, h: 1, data: {},
  });
  expect(a.status).toBe(201);
  widgetA = a.json.id;
  const b = await api('POST', '/api/v1/buttons', {
    page_id: cellsPageId, position: 1, x: 2, y: 0, w: 2, h: 1, data: {},
  });
  expect(b.status).toBe(201);
  widgetB = b.json.id;
});

afterAll(() => {
  try { runner.dispose(); } catch {}
  try { (loader as any).dispose?.(); } catch {}
});

describe('celdas: validación fits en la API del editor', () => {
  it('widget fuera de las rows declaradas se rechaza (400)', async () => {
    const res = await api('POST', '/api/v1/buttons', {
      page_id: cellsPageId, position: 9, x: 0, y: 1, w: 1, h: 2, data: {},
    });
    expect(res.status).toBe(400);
    expect(String(res.json?.error ?? '')).toMatch(/celdas/);
  });

  it('widget solapando a otro se rechaza (400), también al mover por PUT', async () => {
    const post = await api('POST', '/api/v1/buttons', {
      page_id: cellsPageId, position: 10, x: 1, y: 0, w: 1, h: 1, data: {},
    });
    expect(post.status).toBe(400);

    const put = await api('PUT', `/api/v1/buttons/${widgetB}`, { x: 1, y: 0 });
    expect(put.status).toBe(400);
    expect(String(put.json?.error ?? '')).toMatch(/solapa/);
  });

  it('mover a un hueco libre en celdas pasa (200)', async () => {
    const put = await api('PUT', `/api/v1/buttons/${widgetB}`, { x: 2, y: 1, w: 2, h: 1 });
    expect(put.status).toBe(200);
    // Restaurar para los siguientes tests.
    const back = await api('PUT', `/api/v1/buttons/${widgetB}`, { x: 2, y: 0, w: 2, h: 1 });
    expect(back.status).toBe(200);
  });

  it('el mismo payload fuera de rows en LIBRE se acepta (las filas crecen)', async () => {
    const res = await api('POST', '/api/v1/buttons', {
      page_id: freePageId, position: 0, x: 0, y: 5, w: 1, h: 2, data: {},
    });
    expect(res.status).toBe(201);
  });

  it('classic conserva su validación actual (geometría libre aceptada como hoy)', async () => {
    const res = await api('POST', '/api/v1/buttons', {
      page_id: classicPageId, position: 0, x: 0, y: 0, w: 2, h: 1, data: {},
    });
    expect(res.status).toBe(201);
  });

  it('reducir rows de una celdas por debajo de un widget se rechaza (400)', async () => {
    // widgetA y widgetB están en y=0 (h=1): bajar a rows=1 cabe; usar un
    // widget en la fila 1 para forzar el rechazo: mover B a y=1 primero.
    const mv = await api('PUT', `/api/v1/buttons/${widgetB}`, { x: 2, y: 1, w: 2, h: 1 });
    expect(mv.status).toBe(200);
    const shrink = await api('PUT', `/api/v1/pages/${cellsPageId}`, { grid_rows: 1 });
    expect(shrink.status).toBe(400);
    expect(String(shrink.json?.error ?? '')).toMatch(/filas declaradas/);
    const back = await api('PUT', `/api/v1/buttons/${widgetB}`, { x: 2, y: 0, w: 2, h: 1 });
    expect(back.status).toBe(200);
  });

  it('layouts por dispositivo también validan en una página celdas', async () => {
    const res = await api('PUT', `/api/v1/pages/${cellsPageId}`, {
      data: {
        layoutMode: 'cells',
        layouts: { phone: { cols: 4, rows: 8, scroll: true, at: { [widgetA]: [0, 0, 4, 1] } } },
      },
    });
    expect(res.status).toBe(200);
  });
});
