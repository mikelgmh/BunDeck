/**
 * Cliente del servidor marketplace dedicado (tienda T2b) — convive con el
 * proxy histórico `/api/v1/marketplace` (registry JSON, en api/plugins.ts),
 * que NO se reutiliza aquí: otra forma, otro setting.
 *
 * Config (mismo patrón que `marketplace.registry_url`):
 *   setting `store.server_url` || env `BUNDECK_STORE_URL` || '' (sin servidor).
 *
 * Endpoints del daemon:
 *   GET  /api/v1/store/catalog  → {configured, offline?, plugins[]} fusionado
 *        (remoto del servidor dedicado + estado local T1). Nunca 500 por el remoto.
 *   POST /api/v1/store/install  → instalación resuelta en servidor (T2b.2).
 */
import { buildMergedCatalog } from '../catalog';
import { compareSemver, parseSemver } from '../plugin-system/validator';
import { getVersion } from '../version';
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';

export const STORE_TIMEOUT_MS = 8_000;
export const STORE_MAX_BYTES = 2_000_000;
export const STORE_CACHE_TTL_MS = 5 * 60_000;
export const STORE_MAX_ENTRIES = 500;
const STORE_PER_PAGE = 100;

type FetchFn = (url: string, init?: any) => Promise<any>;

export interface StoreDbLike {
  getSetting(key: string): string | null;
  getPlugins(): any[];
  getPlugin?(id: string): any;
}

export function resolveStoreServerUrl(db: StoreDbLike): string {
  let fromSetting = '';
  try { fromSetting = db.getSetting('store.server_url') ?? ''; } catch { /* sin DB */ }
  const raw = fromSetting.trim() || (process.env.BUNDECK_STORE_URL ?? '').trim();
  return raw.replace(/\/+$/, '');
}

/** GET JSON con timeout y tope de tamaño (lee texto y corta antes de parsear). */
export async function fetchJsonCapped(url: string, fetchFn: FetchFn): Promise<any> {
  const res = await fetchFn(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(STORE_TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const text = await res.text();
  if (text.length > STORE_MAX_BYTES) throw new Error('Respuesta del servidor marketplace demasiado grande');
  return JSON.parse(text);
}

// Caché en memoria del catálogo remoto (5 min, como el proxy de shares de DashHub).
let catalogCache: { at: number; base: string; payload: any } | null = null;
export function clearStoreCatalogCache(): void { catalogCache = null; }

export async function getStoreCatalog(
  db: StoreDbLike,
  opts: { fetchFn?: FetchFn; fresh?: boolean; now?: number } = {},
): Promise<any> {
  const base = resolveStoreServerUrl(db);
  if (!base) return { configured: false, plugins: [] };
  const now = opts.now ?? Date.now();
  if (!opts.fresh && catalogCache && catalogCache.base === base && now - catalogCache.at < STORE_CACHE_TTL_MS) {
    return catalogCache.payload;
  }
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const remote: any[] = [];
    for (let page = 1; remote.length < STORE_MAX_ENTRIES; page++) {
      const data = await fetchJsonCapped(
        `${base}/api/v1/extensions?page=${page}&perPage=${STORE_PER_PAGE}&sort=downloads`, fetchFn,
      );
      const items: any[] = Array.isArray(data?.items) ? data.items : [];
      remote.push(...items);
      if (items.length < STORE_PER_PAGE) break;
      if (typeof data?.total === 'number' && remote.length >= data.total) break;
    }
    let records: any[] | null = null;
    try { records = db.getPlugins(); } catch { /* sin DB: todo aparece no instalado */ }
    const localById = new Map(buildMergedCatalog(records).map((e) => [e.id, e]));
    const plugins = remote.slice(0, STORE_MAX_ENTRIES).map((card: any) => {
      const local = localById.get(String(card?.slug ?? ''));
      const installedVersion = local?.installedVersion ?? null;
      const remoteVersion = typeof card?.version === 'string' ? card.version : null;
      const updateAvailable = !!(
        local?.installed && remoteVersion && installedVersion &&
        parseSemver(remoteVersion) && parseSemver(installedVersion) &&
        (compareSemver(remoteVersion, installedVersion) ?? 0) > 0
      );
      return {
        ...card,
        remote: true,
        installed: local?.installed ?? false,
        enabled: local?.enabled ?? false,
        installedVersion,
        previousVersion: local?.previousVersion ?? null,
        updateAvailable,
      };
    });
    const payload = { configured: true, offline: false, plugins };
    catalogCache = { at: now, base, payload };
    return payload;
  } catch {
    return { configured: true, offline: true, plugins: [] };
  }
}

export const handleStore: ApiHandler = async (_req, { url, method, path, db }) => {
  if (path === '/api/v1/store/catalog' && method === 'GET') {
    const fresh = url.searchParams.get('fresh') === '1';
    const payload = await getStoreCatalog(db as StoreDbLike, { fresh });
    return jsonResponse(payload);
  }
  return null;
};
