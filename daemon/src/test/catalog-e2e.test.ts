/**
 * catalog-e2e.test.ts — E2E del catálogo a nivel HTTP (handleCatalog) + integridad.
 *
 * Cubre, sin DB real (fake best-effort como hace el handler):
 * 1. Tamper del manifest: copiar un manifest vivo y modificarlo hace que
 *    `verifyCatalogChecksum` falle (valid: false).
 * 2. GET /api/v1/catalog/:id inexistente → 404 con mensaje de error.
 * 3. Filtros combinados q + category + compatible (a nivel HTTP y puro).
 * 4. Un plugin deshabilitado (enabled=0 en DB) aparece como
 *    installed:true pero enabled:false, tanto en lista como en detalle.
 */
import { describe, it, expect } from 'bun:test';
import { handleCatalog } from '../api/catalog';
import {
  getCatalog,
  getCatalogEntry,
  searchCatalog,
  verifyCatalogChecksum,
} from '../catalog';
import { getNativeManifests } from '../plugins/index';
import type { DatabaseService } from '../db';

type CatalogBody = {
  total: number;
  plugins: Array<{
    id: string;
    category: string;
    compatible: boolean;
    installed: boolean;
    enabled: boolean;
    installedVersion: string | null;
    name: string;
  }>;
};

/** Fake mínimo de DatabaseService: solo lo que `handleCatalog` usa (best-effort).
 *  Las filas pueden traer manifest/source_type/previous_version (merge T1.2). */
function fakeDb(rows: Array<Record<string, unknown> & { id: string; enabled: number; version?: string }>) {
  return {
    getPlugins: () => rows.map((r) => ({ version: '1.0.0', ...r })),
    getPlugin: (id: string) => {
      const r = rows.find((x) => x.id === id);
      return r ? { version: '1.0.0', ...r } : null;
    },
  } as unknown as DatabaseService;
}

async function get(path: string, db?: DatabaseService) {
  const url = new URL(path, 'http://localhost');
  const res = await handleCatalog(new Request(url.toString()), {
    url,
    method: 'GET',
    path: url.pathname,
    db: (db ?? fakeDb([])) as DatabaseService,
    services: {} as never,
  });
  if (!res) throw new Error(`handleCatalog no maneja ${path}`);
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

describe('catalog e2e: integridad sha256 ante manipulación', () => {
  it('una copia modificada del manifest vivo falla la verificación', () => {
    const entry = getCatalogEntry('shell');
    expect(entry).not.toBeNull();
    const live = getNativeManifests().find((m: unknown) => (m as { id: string })?.id === 'shell') as Record<string, unknown>;
    expect(live).toBeDefined();

    const ok = verifyCatalogChecksum(entry!, live);
    expect(ok).toMatchObject({ id: 'shell', algorithm: 'sha256', valid: true });
    expect(ok.sha256).toBe(entry!.checksum);

    // Copia manipulada (p. ej. atacante edita la descripción): debe fallar.
    const tampered = { ...live, description: 'manipulado por un tercero' };
    const bad = verifyCatalogChecksum(entry!, tampered);
    expect(bad.valid).toBe(false);
    expect(bad.sha256).not.toBe(entry!.checksum);
  });

  it('GET /:id/checksum del daemon refleja el manifest vivo (válido sin tamper)', async () => {
    const { status, body } = await get('/api/v1/catalog/shell/checksum');
    expect(status).toBe(200);
    expect(body).toMatchObject({ id: 'shell', algorithm: 'sha256', valid: true });
    expect(body['sha256']).toBe(body['catalogChecksum']);
  });
});

describe('catalog e2e: GET /:id inexistente → 404', () => {
  it('detalle de un id fuera del catálogo responde 404', async () => {
    const { status, body } = await get('/api/v1/catalog/no-existe-xyz');
    expect(status).toBe(404);
    expect(String((body as { error?: string }).error ?? '')).toMatch(/no-existe-xyz/);
  });

  it('checksum de un id fuera del catálogo también responde 404', async () => {
    const { status } = await get('/api/v1/catalog/no-existe-xyz/checksum');
    expect(status).toBe(404);
  });

  it('un subrecurso desconocido responde 404', async () => {
    const { status } = await get('/api/v1/catalog/shell/inventado');
    expect(status).toBe(404);
  });
});

describe('catalog e2e: filtros combinados q + category + compatible', () => {
  it('a nivel HTTP: q + category + compatible=true solo devuelve compatibles de esa categoría', async () => {
    const { status, body } = await get('/api/v1/catalog?q=luz&category=integrations&compatible=true');
    expect(status).toBe(200);
    const list = body as unknown as CatalogBody;
    expect(list.total).toBeGreaterThan(0);
    expect(list.plugins.length).toBe(list.total);
    for (const p of list.plugins) {
      expect(p.category).toBe('integrations');
      expect(p.compatible).toBe(true);
    }
    expect(list.plugins.some((p) => p.id === 'homeassistant')).toBe(true);
  });

  it('combinación pura determinista: el incompatible sintético queda excluido', () => {
    const { entries } = getCatalog();
    // Base garantizada compatible (minVersion 0.0.0): el engine de los
    // nativos (^1.5.0) los haría incompatibles con appVersion 1.0.0.
    const compatBase = { ...entries[0], compatibility: { os: ['win32'], minVersion: '0.0.0' } };
    const future = {
      ...compatBase,
      id: 'futuro-e2e',
      name: 'Futuro E2E',
      compatibility: { os: ['win32'], minVersion: '99.0.0' },
    };
    const withFuture = [...entries, compatBase, future];
    const needle = 'futuro-e2e'; // q que solo casa con la entrada sintética
    const found = searchCatalog(withFuture, {
      q: needle,
      category: future.category,
      compatible: true,
      appVersion: '1.0.0',
    });
    expect(found.some((e) => e.id === 'futuro-e2e')).toBe(false);
    const onlyIncompat = searchCatalog(withFuture, {
      q: needle,
      category: future.category,
      compatible: false,
      appVersion: '1.0.0',
    });
    expect(onlyIncompat.map((e) => e.id)).toEqual(['futuro-e2e']);
  });
});

describe('catalog e2e: plugin deshabilitado → installed pero no enabled', () => {
  const rows = [
    { id: 'obs', enabled: 0, version: '2.0.1' },
    { id: 'shell', enabled: 1, version: '1.0.0' },
  ];

  it('en la lista: obs installed:true/enabled:false, shell enabled:true', async () => {
    const { status, body } = await get('/api/v1/catalog', fakeDb(rows));
    expect(status).toBe(200);
    const list = body as unknown as CatalogBody;
    const byId = new Map(list.plugins.map((p) => [p.id, p]));
    expect(byId.get('obs')).toMatchObject({ installed: true, enabled: false, installedVersion: '2.0.1' });
    expect(byId.get('shell')).toMatchObject({ installed: true, enabled: true });
  });

  it('en el detalle: GET /obs conserva installed:true/enabled:false', async () => {
    const { status, body } = await get('/api/v1/catalog/obs', fakeDb(rows));
    expect(status).toBe(200);
    expect(body).toMatchObject({ id: 'obs', installed: true, enabled: false, installedVersion: '2.0.1' });
  });

  it('sin DB (best-effort): todo aparece como no instalado', async () => {
    const { status, body } = await get('/api/v1/catalog/obs', fakeDb([]));
    expect(status).toBe(200);
    expect(body).toMatchObject({ id: 'obs', installed: false, enabled: false });
  });
});

describe('catalog e2e: mergeado tienda T1.2 (externos en la API)', () => {
  const extManifest = {
    id: 'com.ejemplo.mi-plugin', name: 'Mi Plugin', version: '1.2.0',
    description: 'Externo de ejemplo', author: 'Alguien', permissions: ['shell'],
    actions: [{ id: 'saludo', name: 'Saludar', size: { w: 2, h: 1 } }],
  };
  const rows = [
    { id: extManifest.id, enabled: 1, version: '1.2.0', source_type: 'zip', previous_version: '1.1.0', manifest: extManifest },
    { id: 'obs', enabled: 1, version: '2.0.1', source_type: 'builtin' },
  ];

  it('la lista incluye el externo con source external y conserva builtins', async () => {
    const { status, body } = await get('/api/v1/catalog', fakeDb(rows));
    expect(status).toBe(200);
    const list = body as unknown as { plugins: Array<Record<string, any>> };
    const ext = list.plugins.find((p) => p.id === extManifest.id);
    expect(ext).toBeDefined();
    expect(ext).toMatchObject({
      source: 'external', installed: true, enabled: true, installedVersion: '1.2.0',
      previousVersion: '1.1.0', rollbackAvailable: true,
    });
    expect(ext!.actions[0].size).toEqual({ w: 2, h: 1 });
    expect(list.plugins.find((p) => p.id === 'obs')?.source).toBe('builtin');
  });

  it('el detalle del externo resuelve y su checksum valida contra su manifest', async () => {
    const { status, body } = await get(`/api/v1/catalog/${encodeURIComponent(extManifest.id)}`, fakeDb(rows));
    expect(status).toBe(200);
    expect(body).toMatchObject({ id: extManifest.id, source: 'external', installed: true, enabled: true });
    const sum = await get(`/api/v1/catalog/${encodeURIComponent(extManifest.id)}/checksum`, fakeDb(rows));
    expect(sum.status).toBe(200);
    expect(sum.body).toMatchObject({ id: extManifest.id, valid: true });
  });
});
