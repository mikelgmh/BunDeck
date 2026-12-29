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

const PRIVILEGED_PERMISSIONS = ['shell', 'system', 'filesystem'];

export interface StoreInstallDeps {
  db: StoreDbLike & { upsertPluginRecord?: (rec: any) => void; getPlugin?: (id: string) => any };
  loader: {
    installPluginFromGit(url: string, opts?: any): Promise<string>;
    installPluginFromUrl(url: string, opts?: any): Promise<string>;
  };
  fetchFn?: FetchFn;
  onProgress?: (slug: string, stage: string, message: string) => void;
  onInstalled?: (pluginId: string) => void;
}

export interface StoreInstallBody {
  slug?: unknown;
  tag?: unknown;
  confirmPrivileged?: unknown;
  confirmIncompatible?: unknown;
}

function installFailure(status: number, payload: Record<string, unknown>) {
  return { status, payload };
}

/**
 * Instalación resuelta en servidor: el cliente (web) solo manda slug/tag y
 * confirmaciones; la fuente sale SIEMPRE del install-info del servidor.
 * Devuelve {status, payload} sin lanzar (salvo errores del loader mapeados).
 */
export async function installFromStore(
  deps: StoreInstallDeps,
  body: StoreInstallBody,
): Promise<{ status: number; payload: any }> {
  const base = resolveStoreServerUrl(deps.db);
  if (!base) return installFailure(503, { error: 'store_not_configured' });
  const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
  if (!slug) return installFailure(400, { error: 'slug_required' });
  const fetchFn = deps.fetchFn ?? fetch;
  const encSlug = encodeURIComponent(slug);

  let info: any;
  try {
    info = await fetchJsonCapped(
      `${base}/api/v1/extensions/${encSlug}/install-info?appVersion=${encodeURIComponent(getVersion())}`, fetchFn,
    );
  } catch (e: any) {
    if (e?.status === 404) return installFailure(404, { error: 'not_found', slug });
    return installFailure(502, { error: 'store_unreachable', slug });
  }

  if (info?.blocked) {
    return installFailure(403, { error: 'blocked', slug, reason: info.blocked.reason ?? 'blocked' });
  }
  if (info?.builtin) {
    return installFailure(400, { error: 'builtin_not_installable', slug });
  }

  const releases: any[] = Array.isArray(info?.releases) ? info.releases : [];
  const wantedTag = typeof body.tag === 'string' && body.tag.trim() ? body.tag.trim() : null;
  const chosen = wantedTag
    ? releases.find((r) => r?.tag === wantedTag) ?? null
    : (info?.recommended ?? info?.latest ?? releases[0] ?? null);
  if (wantedTag && !chosen) {
    return installFailure(404, { error: 'release_not_found', slug, tag: wantedTag, available: releases.map((r) => r.tag) });
  }
  if (!chosen) return installFailure(404, { error: 'no_release', slug });

  if (info?.compatible === false && body.confirmIncompatible !== true) {
    return installFailure(409, {
      error: 'incompatible', slug, tag: chosen.tag, version: chosen.version,
      warning: info?.warning ?? null,
    });
  }

  const source = chosen?.source ?? {};
  const origin = `${base}/api/v1/extensions/${encSlug}/install-info`;
  const prog = (stage: string, message: string) => {
    try { deps.onProgress?.(slug, stage, message); } catch { /* progreso best-effort */ }
  };
  const onValidatedManifest = (manifest: any) => {
    const perms = (Array.isArray(manifest?.permissions) ? manifest.permissions : [])
      .filter((p: string) => PRIVILEGED_PERMISSIONS.includes(p));
    if (perms.length && body.confirmPrivileged !== true) {
      const err = new Error(`Plugin privilegiado (${perms.join(', ')}) requiere confirmación`) as Error & { code?: string; permissions?: string[]; version?: string };
      err.code = 'privileged_confirmation_required';
      err.permissions = perms;
      err.version = typeof manifest?.version === 'string' ? manifest.version : chosen.version;
      throw err;
    }
  };

  let id: string;
  try {
    if (source.type === 'git') {
      if (typeof source.url !== 'string' || !source.url) {
        return installFailure(502, { error: 'bad_source', slug, tag: chosen.tag });
      }
      id = await deps.loader.installPluginFromGit(source.url, {
        ref: typeof source.ref === 'string' ? source.ref : chosen.tag,
        ...(typeof source.commit === 'string' && source.commit ? { expectedCommit: source.commit } : {}),
        onValidatedManifest,
        onProgress: prog,
      });
      // Origen "desde tienda": marketplace + URL de install-info (sin tokens),
      // para que plugin-updates reconozca la fuente store tras reinicios.
      try { deps.db.upsertPluginRecord?.({ id, source_type: 'marketplace', origin, ref: chosen.tag } as any); } catch { /* best-effort */ }
    } else if (source.type === 'zip') {
      if (typeof source.url !== 'string' || !source.url) {
        return installFailure(502, { error: 'bad_source', slug, tag: chosen.tag });
      }
      // Pin de destino: si el release trae sha fijado y la URL es el endpoint
      // de descarga del servidor, exigir el salto final a /zip/<sha>.
      const expectSha = typeof chosen.sha === 'string' && chosen.sha ? chosen.sha : null;
      const expectFinal = expectSha && source.url.includes('/download/')
        ? `/zip/${expectSha}` : undefined;
      id = await deps.loader.installPluginFromUrl(source.url, {
        checksum: typeof source.sha256 === 'string' && source.sha256 ? source.sha256 : undefined,
        sourceType: 'marketplace',
        origin,
        ref: chosen.tag,
        ...(Boolean(expectFinal) ? { expectFinalUrlSubstring: expectFinal } : {}),
        onValidatedManifest,
        onProgress: prog,
      });
    } else {
      return installFailure(502, { error: 'bad_source', slug, tag: chosen.tag });
    }
  } catch (e: any) {
    if (e?.code === 'privileged_confirmation_required') {
      return installFailure(409, {
        error: 'privileged_confirmation_required', slug,
        version: e.version ?? chosen.version, permissions: e.permissions ?? [],
      });
    }
    if (e?.code === 'commit_mismatch') {
      return installFailure(409, { error: 'commit_mismatch', slug, tag: chosen.tag, expected: source.commit ?? null, message: e.message });
    }
    if (e?.code === 'destination_mismatch') {
      return installFailure(409, { error: 'destination_mismatch', slug, tag: chosen.tag, message: e.message });
    }
    if (/checksum del zip/i.test(String(e?.message ?? ''))) {
      return installFailure(409, { error: 'checksum_mismatch', slug, tag: chosen.tag });
    }
    return installFailure(400, { error: String(e?.message ?? 'install_failed'), slug, tag: chosen?.tag });
  }

  clearStoreCatalogCache();
  try { deps.onInstalled?.(id); } catch { /* broadcast best-effort */ }
  return {
    status: 201,
    payload: { success: true, pluginId: id, slug, version: chosen.version, tag: chosen.tag, sourceType: source.type },
  };
}

export const handleStore: ApiHandler = async (_req, { url, method, path, db, services }) => {
  if (path === '/api/v1/store/catalog' && method === 'GET') {
    const fresh = url.searchParams.get('fresh') === '1';
    const payload = await getStoreCatalog(db as StoreDbLike, { fresh });
    return jsonResponse(payload);
  }
  if (path === '/api/v1/store/install' && method === 'POST') {
    let body: StoreInstallBody = {};
    try { body = (await _req.json()) ?? {}; } catch { return jsonResponse({ error: 'invalid_body' }, 400); }
    const loader: any = (services as any)?.pluginLoader;
    if (!loader) return jsonResponse({ error: 'plugin_loader_unavailable' }, 503);
    const ws: any = (services as any)?.wsManager;
    const { status, payload } = await installFromStore({
      db: db as any,
      loader,
      onProgress: (slug, stage, message) => {
        try { ws?.broadcast?.('plugin.install-progress', { key: slug, stage, message, ts: Date.now() }, 'plugins'); } catch { /* noop */ }
      },
      onInstalled: (pluginId) => {
        try {
          const plugin = typeof db.getPlugin === 'function' ? db.getPlugin(pluginId) : null;
          ws?.broadcastPluginInstalled?.(pluginId, plugin);
        } catch { /* noop */ }
      },
    }, body);
    return jsonResponse(payload, status);
  }
  return null;
};
