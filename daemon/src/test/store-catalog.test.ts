/**
 * store-catalog.test.ts — cliente del servidor marketplace (T2b.1):
 * fusión remoto+local, offline honesto, sin configurar, caché y topes.
 * Todo con fetch inyectado (sin red real).
 */
import { describe, it, expect, beforeEach } from 'bun:test';
import {
  getStoreCatalog, clearStoreCatalogCache, resolveStoreServerUrl, STORE_MAX_ENTRIES,
} from '../api/store';

function fakeDb(opts: { setting?: string | null; records?: any[] } = {}) {
  return {
    getSetting: (k: string) => (k === 'store.server_url' ? (opts.setting ?? null) : null),
    getPlugins: () => opts.records ?? [],
    getPlugin: (id: string) => (opts.records ?? []).find((r: any) => r.id === id) ?? null,
  };
}

function card(slug: string, version: string | null, extra: Record<string, any> = {}) {
  return {
    slug, title: slug, summary: '', logo: null, author: 'Alguien', category: 'utility',
    tags: [], builtin: false, version, downloads: 0, likes: 0, updated_at: null,
    url: `https://market.example/extensions/${slug}`, ...extra,
  };
}

function fetchReturning(pages: any[][]) {
  let calls = 0;
  const fn = async (url: string) => {
    calls++;
    const page = Number(new URL(url).searchParams.get('page') ?? '1');
    const items = pages[page - 1] ?? [];
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ items, total: pages.flat().length, page, perPage: 100 }),
      json: async () => ({ items }),
    } as any;
  };
  return { fn: fn as any, calls: () => calls };
}

beforeEach(() => {
  clearStoreCatalogCache();
  delete process.env.BUNDECK_STORE_URL;
});

describe('getStoreCatalog (T2b.1)', () => {
  it('sin servidor configurado: configured:false y ni llama a fetch', async () => {
    let called = false;
    const out = await getStoreCatalog(fakeDb({ setting: '' }) as any, {
      fetchFn: async () => { called = true; throw new Error('no debería'); },
    });
    expect(out).toEqual({ configured: false, plugins: [] });
    expect(called).toBe(false);
    expect(resolveStoreServerUrl(fakeDb({ setting: null }) as any)).toBe('');
  });

  it('fusiona remoto con estado local: instalado, builtin remoto y updateAvailable', async () => {
    const extManifest = {
      id: 'com.ejemplo.x', name: 'X', version: '1.0.0', permissions: [], actions: [{ id: 'a', name: 'A' }],
    };
    const db = fakeDb({
      setting: 'https://market.example/',
      records: [
        { id: 'obs', version: '2.0.1', enabled: 1, source_type: 'builtin' },
        { id: 'com.ejemplo.x', version: '1.0.0', enabled: 0, source_type: 'zip', manifest: extManifest },
      ],
    });
    const { fn } = fetchReturning([[
      card('obs', '9.9.9', { builtin: true, title: 'OBS Studio' }),
      card('com.ejemplo.x', '1.0.0'),
      card('nuevo-plugin', '0.5.0'),
    ]]);
    const out = await getStoreCatalog(db as any, { fetchFn: fn });
    expect(out.configured).toBe(true);
    expect(out.offline).toBe(false);
    const bySlug = new Map(out.plugins.map((p: any) => [p.slug, p]));
    expect(bySlug.get('obs')).toMatchObject({
      remote: true, installed: true, enabled: true, installedVersion: '2.0.1', updateAvailable: true,
    });
    expect(bySlug.get('com.ejemplo.x')).toMatchObject({
      remote: true, installed: true, enabled: false, installedVersion: '1.0.0', updateAvailable: false,
    });
    expect(bySlug.get('nuevo-plugin')).toMatchObject({ remote: true, installed: false, updateAvailable: false });
  });

  it('servidor inalcanzable: offline:true sin lanzar', async () => {
    const out = await getStoreCatalog(fakeDb({ setting: 'https://market.example' }) as any, {
      fetchFn: async () => { throw new Error('ECONNREFUSED'); },
    });
    expect(out).toEqual({ configured: true, offline: true, plugins: [] });
  });

  it('respeta la paginación del servidor hasta el tope de entradas', async () => {
    const pageOf = (from: number, n: number) => Array.from({ length: n }, (_, i) => card(`p-${from + i}`, '1.0.0'));
    const { fn, calls } = fetchReturning([pageOf(0, 100), pageOf(100, 100), pageOf(200, 3)]);
    const out = await getStoreCatalog(fakeDb({ setting: 'https://market.example' }) as any, { fetchFn: fn });
    expect(out.plugins).toHaveLength(203);
    expect(calls()).toBe(3);

    clearStoreCatalogCache();
    // Servidor que siempre devuelve pagina llena: se corta en STORE_MAX_ENTRIES.
    const endless = fetchReturning(Array.from({ length: 20 }, (_, p) => pageOf(p * 100, 100)));
    const capped = await getStoreCatalog(fakeDb({ setting: 'https://market.example' }) as any, { fetchFn: endless.fn });
    expect(capped.plugins).toHaveLength(STORE_MAX_ENTRIES);
    expect(endless.calls()).toBeLessThanOrEqual(6);
  });

  it('cachea 5 min por URL base y ?fresh reconsulta', async () => {
    const { fn, calls } = fetchReturning([[card('uno', '1.0.0')]]);
    const db = fakeDb({ setting: 'https://market.example' }) as any;
    const t0 = Date.now();
    await getStoreCatalog(db, { fetchFn: fn, now: t0 });
    await getStoreCatalog(db, { fetchFn: fn, now: t0 + 60_000 });
    expect(calls()).toBe(1);
    await getStoreCatalog(db, { fetchFn: fn, now: t0 + 60_000, fresh: true });
    expect(calls()).toBe(2);
    await getStoreCatalog(db, { fetchFn: fn, now: t0 + 6 * 60_000 });
    expect(calls()).toBe(3);
  });
});
