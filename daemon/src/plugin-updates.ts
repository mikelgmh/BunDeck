/**
 * Chequeo de actualizaciones de plugins externos (manual + periódico).
 *
 * - Los built-in se excluyen: se actualizan con BunDeck.
 * - Fuentes soportadas por plugin (prioridad):
 *   0. Tienda (T2b.4): registro `source_type='marketplace'` con origin de
 *      install-info del servidor dedicado → manda sobre el resto (el pin y la
 *      compatibilidad los decide el servidor). El auto-update NO aplica a
 *      esta fuente en esta fase (solo git/json, como hasta ahora).
 *   1. `manifest.updates.url` (o legacy `manifest.updateUrl`)
 *   2. `manifest.repository` (string o { url })
 *   3. `record.origin` (DB: url git / zip / marketplace)
 * - Tipos de fuente:
 *   - store: GET install-info → `recommended ?? latest` vs instalada.
 *   - git: `git ls-remote --tags <url>` → mejor tag semver > instalada.
 *   - http(s) JSON: manifest remoto `{ version }` o registry
 *     `{ plugins: [{ id, version, ... }] }`.
 *   - zip sin JSON: sin versión remota (se informa `unknown`, no se propone).
 *
 * Sin red en tests: la lógica pura recibe `fetchFn`/`lsRemoteFn` inyectados.
 */

import { compareSemver, parseSemver, satisfiesEngine } from './plugin-system/validator';
import { BUNDECK_ENGINE_VERSION } from './plugin-system/types';
import { tagToVersion } from './catalog';
import { isBuiltIn } from './plugin-loader';
import { getVersion } from './version';

export interface UpdateSource {
  url: string;
  ref?: string | null;
  kind: 'git' | 'json' | 'zip' | 'store' | 'unknown';
}

/** ¿El registro viene de la tienda (T2b)? origin = URL de install-info del servidor. */
export function isStoreRecord(record: any): boolean {
  const origin = typeof record?.origin === 'string' ? record.origin : '';
  return record?.source_type === 'marketplace'
    && origin.includes('/api/v1/extensions/')
    && origin.includes('/install-info');
}

export interface PluginUpdateCandidate {
  pluginId: string;
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  compatible: boolean;
  origin: string | null;
  ref: string | null;
  kind: UpdateSource['kind'];
  engine: string | null;
  reason: string;
}

function asRepoUrl(repo: unknown): string | null {
  if (!repo) return null;
  if (typeof repo === 'string') return repo.trim() || null;
  if (typeof repo === 'object' && repo !== null) {
    const u = (repo as any).url;
    return typeof u === 'string' && u.trim() ? u.trim() : null;
  }
  return null;
}

/** Prioridad: tienda (T2b.4) > updates.url > updateUrl > repository > record.origin. */
export function resolveUpdateSource(manifest: any, record?: any): UpdateSource {
  if (isStoreRecord(record)) {
    return { url: record.origin.trim(), ref: typeof record.ref === 'string' ? record.ref : null, kind: 'store' };
  }
  const fromManifest: string | null =
    (typeof manifest?.updates?.url === 'string' && manifest.updates.url.trim()) ||
    (typeof manifest?.updateUrl === 'string' && manifest.updateUrl.trim()) ||
    asRepoUrl(manifest?.repository) ||
    null;
  const ref: string | null =
    (typeof manifest?.updates?.ref === 'string' && manifest.updates.ref.trim()) ||
    (typeof record?.ref === 'string' && record.ref.trim()) ||
    (typeof record?.ref === 'string' ? record.ref : null) ||
    null;
  const raw: string | null = fromManifest || (typeof record?.origin === 'string' && record.origin.trim() ? record.origin.trim() : null);
  if (!raw) return { url: '', ref, kind: 'unknown' };
  return { url: raw, ref, kind: classifyUpdateUrl(raw) };
}

export function classifyUpdateUrl(url: string): UpdateSource['kind'] {
  const u = url.trim();
  if (/\.zip(\?|#|$)/i.test(u)) return 'zip';
  if (/\.git(\?|#|$)/i.test(u) || u.startsWith('git@') || /^https?:\/\/[^/]+\/[^/]+\/[^/]+(\.git)?\/?$/i.test(u) && (u.includes('github.com') || u.includes('gitlab.com'))) {
    // Heurística conservadora: hosts git conocidos o sufijo .git / scp-like.
    return 'git';
  }
  if (/^https?:\/\//i.test(u)) return 'json';
  // Ruta local o git genérico: si no es http, asumir git si parece repo.
  if (u.includes('://') || u.startsWith('git@')) return 'git';
  return 'unknown';
}

/** Parsea `git ls-remote --tags <url>` → lista de tags (sin `^{}`). */
export function parseLsRemoteTags(output: string): string[] {
  const tags: string[] = [];
  for (const line of output.split('\n')) {
    const m = /refs\/tags\/([^\s^{]+)/.exec(line);
    if (m) tags.push(m[1].trim());
  }
  return [...new Set(tags)].filter(Boolean);
}

/** Mejor tag semver (mayor) de una lista, o null. */
export function pickLatestTag(tags: string[]): string | null {
  let best: string | null = null;
  let bestVer: string | null = null;
  for (const t of tags) {
    const ver = tagToVersion(t);
    if (!ver || !parseSemver(ver)) continue;
    if (!bestVer || compareSemver(ver, bestVer) > 0) {
      best = t;
      bestVer = ver;
    }
  }
  return best;
}

export function tagVersionOf(tag: string): string | null {
  return tagToVersion(tag);
}

type FetchFn = (url: string) => Promise<any>;
type LsRemoteFn = (url: string) => Promise<string[]>;

async function defaultFetchJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function defaultLsRemote(url: string): Promise<string[]> {
  const proc = Bun.spawn(['git', 'ls-remote', '--tags', url], { stdout: 'pipe', stderr: 'pipe', windowsHide: true } as any);
  await proc.exited;
  if (proc.exitCode !== 0) {
    const err = await new Response((proc as any).stderr).text().catch(() => '');
    throw new Error(`git ls-remote falló: ${err.slice(0, 300)}`);
  }
  const out = await new Response((proc as any).stdout).text();
  return parseLsRemoteTags(out);
}

/** Extrae `{ version }` de un JSON remoto (manifest o registry). */
export function extractVersionFor(remote: any, pluginId: string): string | null {
  if (!remote || typeof remote !== 'object') return null;
  if (typeof remote.version === 'string' && parseSemver(remote.version)) return remote.version;
  const list = Array.isArray(remote) ? remote : (Array.isArray(remote.plugins) ? remote.plugins : null);
  if (list) {
    const found = list.find((p: any) => p?.id === pluginId);
    const v = found?.version;
    if (typeof v === 'string' && parseSemver(v)) return v;
  }
  return null;
}

export function extractEngineFor(remote: any, pluginId: string): string | null {
  if (!remote || typeof remote !== 'object') return null;
  if (typeof remote.engine === 'string') return remote.engine;
  const list = Array.isArray(remote) ? remote : (Array.isArray(remote.plugins) ? remote.plugins : null);
  if (list) {
    const found = list.find((p: any) => p?.id === pluginId);
    if (found && typeof found.engine === 'string') return found.engine;
    if (found && typeof found.minVersion === 'string') return found.minVersion;
  }
  return null;
}

export async function checkOnePlugin(
  pluginId: string,
  current: string,
  manifest: any,
  record: any,
  opts: { fetchFn?: FetchFn; lsRemoteFn?: LsRemoteFn } = {},
): Promise<PluginUpdateCandidate> {
  const src = resolveUpdateSource(manifest, record);
  const base = {
    pluginId,
    current,
    origin: src.url || null,
    ref: src.ref ?? null,
    kind: src.kind,
    engine: (typeof manifest?.engine === 'string' ? manifest.engine : null) as string | null,
  };
  if (!src.url) {
    return { ...base, latest: null, updateAvailable: false, compatible: true, reason: 'sin-origen' };
  }
  try {
    if (src.kind === 'store') {
      // Tienda T2b.4: install-info del servidor dedicado con la versión de la
      // app (para que el servidor calcule recommended/compatible). Sin
      // servidor alcanzable, el catch de abajo deja el resto de fuentes igual.
      const f = opts.fetchFn ?? defaultFetchJson;
      const sep = src.url.includes('?') ? '&' : '?';
      const remote = await f(`${src.url}${sep}appVersion=${encodeURIComponent(getVersion())}`);
      if (remote?.blocked) {
        return { ...base, latest: null, updateAvailable: false, compatible: true, reason: 'store-bloqueado' };
      }
      const dest = remote?.recommended ?? remote?.latest;
      const latest = typeof dest?.version === 'string' && parseSemver(dest.version)
        ? dest.version
        : extractVersionFor(remote, pluginId);
      if (!latest) return { ...base, latest: null, updateAvailable: false, compatible: true, reason: 'sin-version-remota' };
      const compatible = remote?.compatible !== false;
      const cmp = parseSemver(current) && parseSemver(latest) ? compareSemver(latest, current) : 0;
      return {
        ...base,
        latest,
        updateAvailable: cmp > 0,
        compatible,
        reason: cmp > 0 ? (compatible ? 'store-version-mayor' : 'store-requiere-app') : 'al-dia',
      };
    }
    if (src.kind === 'git') {
      const ls = opts.lsRemoteFn ?? defaultLsRemote;
      const tags = await ls(src.url);
      // Si el plugin fijó un rango (ref), respetar el mejor dentro del rango.
      let latestTag: string | null = null;
      if (src.ref && /^[\^~>=<*x]/.test(src.ref.trim())) {
        const { pickBestTag } = await import('./catalog');
        latestTag = pickBestTag(tags, src.ref.trim());
        if (!latestTag) {
          return { ...base, latest: null, updateAvailable: false, compatible: true, reason: 'sin-tags-para-rango' };
        }
      } else {
        latestTag = pickLatestTag(tags);
      }
      if (!latestTag) return { ...base, latest: null, updateAvailable: false, compatible: true, reason: 'sin-tags' };
      const latest = tagVersionOf(latestTag)!;
      const cmp = parseSemver(current) && parseSemver(latest) ? compareSemver(latest, current) : 0;
      return {
        ...base,
        latest,
        updateAvailable: cmp > 0,
        compatible: true,
        ref: src.ref ?? latestTag,
        reason: cmp > 0 ? `tag-remoto ${latestTag}` : 'al-dia',
      };
    }
    if (src.kind === 'json') {
      const f = opts.fetchFn ?? defaultFetchJson;
      const remote = await f(src.url);
      const latest = extractVersionFor(remote, pluginId);
      if (!latest) return { ...base, latest: null, updateAvailable: false, compatible: true, reason: 'sin-version-remota' };
      const remoteEngine = extractEngineFor(remote, pluginId);
      const compatible = remoteEngine ? satisfiesEngine(remoteEngine, BUNDECK_ENGINE_VERSION) : true;
      const cmp = parseSemver(current) && parseSemver(latest) ? compareSemver(latest, current) : 0;
      return {
        ...base,
        latest,
        updateAvailable: cmp > 0,
        compatible,
        engine: remoteEngine ?? base.engine,
        reason: cmp > 0 ? (compatible ? 'version-remota-mayor' : 'requiere-engine-mayor') : 'al-dia',
      };
    }
    return { ...base, latest: null, updateAvailable: false, compatible: true, reason: src.kind === 'zip' ? 'zip-sin-manifest-remoto' : 'origen-no-soportado' };
  } catch (e) {
    return { ...base, latest: null, updateAvailable: false, compatible: true, reason: `error: ${e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200)}` };
  }
}

export interface CheckInput {
  id: string;
  version: string;
  manifest: any;
  record?: any;
}

/** Chequeo puro sobre una lista (testeable, sin DB). Excluye built-ins. */
export async function checkForPluginUpdates(
  inputs: CheckInput[],
  opts: { fetchFn?: FetchFn; lsRemoteFn?: LsRemoteFn; includeDisabled?: boolean } = {},
): Promise<{ checkedAt: number; total: number; updates: PluginUpdateCandidate[] }> {
  const out: PluginUpdateCandidate[] = [];
  for (const p of inputs) {
    if (isBuiltIn(p.id)) continue;
    out.push(await checkOnePlugin(p.id, p.version, p.manifest, p.record, opts));
  }
  return { checkedAt: Date.now(), total: out.length, updates: out };
}

// ---- Servicio con timer (arranca desde server.ts) ----

let timer: ReturnType<typeof setInterval> | null = null;

export function isUpdateCheckEnabled(db: { getSetting(k: string): string | null }): boolean {
  const v = db.getSetting('plugins.updateCheckEnabled');
  if (v === null || v === undefined || v === '') return true;
  return v === '1' || v.toLowerCase() === 'true';
}

export function updateCheckIntervalMs(db: { getSetting(k: string): string | null }): number {
  const raw = Number(db.getSetting('plugins.updateCheckIntervalMs'));
  if (Number.isFinite(raw) && raw >= 60_000) return Math.min(Math.floor(raw), 24 * 3600_000);
  return 6 * 3600_000;
}

export function isAutoUpdateEnabled(db: { getSetting(k: string): string | null }): boolean {
  const v = db.getSetting('plugins.autoUpdate');
  return v === '1' || (typeof v === 'string' && v.toLowerCase() === 'true');
}

/**
 * Ejecuta un chequeo con la DB real y emite WS:
 * - `plugin.update-available` por cada plugin con versión mayor.
 * - `plugin.updates-checked` con el resumen.
 * Devuelve el resumen (para la API manual).
 */
export async function runUpdateCheck(services: {
  db: any;
  broadcaster?: { broadcast(e: string, p: any, t?: string): void } | null;
  fetchFn?: FetchFn;
  lsRemoteFn?: LsRemoteFn;
}): Promise<{ checkedAt: number; total: number; updates: PluginUpdateCandidate[] }> {
  const { db, broadcaster } = services;
  let records: any[] = [];
  try {
    records = db.getPlugins();
  } catch {
    records = [];
  }
  const inputs: CheckInput[] = records
    .filter((r: any) => !isBuiltIn(r.id))
    .map((r: any) => {
      const manifest = typeof r.manifest === 'string' ? safeParse(r.manifest) : (r.manifest ?? {});
      return { id: r.id, version: r.version ?? manifest?.version ?? '0.0.0', manifest, record: r };
    });
  const res = await checkForPluginUpdates(inputs, { fetchFn: services.fetchFn, lsRemoteFn: services.lsRemoteFn });
  try {
    for (const u of res.updates) {
      if (u.updateAvailable) {
        broadcaster?.broadcast?.('plugin.update-available', { ...u, ts: Date.now() }, 'plugins');
      }
    }
    broadcaster?.broadcast?.(
      'plugin.updates-checked',
      { checkedAt: res.checkedAt, total: res.total, available: res.updates.filter((u) => u.updateAvailable).map((u) => u.pluginId), ts: Date.now() },
      'plugins',
    );
  } catch { /* best-effort */ }
  // Auto-update opt-in global: solo plugins con origen git/json y engine
  // compatible. Nunca auto-instala zips sin manifest remoto ni built-ins.
  // Por defecto DESACTIVADO (setting plugins.autoUpdate=1 para activar).
  try {
    if (db && isAutoUpdateEnabled(db)) {
      const { PluginLoader } = await import('./plugin-loader');
      void PluginLoader; // (evita import circular en tipos; el loader real llega por global)
    }
  } catch { /* el auto-update lo ejecuta server.ts con el loader real */ }
  return res;
}

function safeParse(text: string): any {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

/** Arranca el timer periódico (idempotente). Intervalo desde settings. */
export function startPluginUpdateChecker(opts: {
  db: any;
  broadcaster?: { broadcast(e: string, p: any, t?: string): void } | null;
  pluginLoader?: { updatePlugin(id: string, src?: any): Promise<string> } | null;
  intervalMs?: number;
  runNow?: boolean;
}): { stop: () => void } {
  stopPluginUpdateChecker();
  const interval = opts.intervalMs ?? updateCheckIntervalMs(opts.db);
  const tick = async () => {
    try {
      const res = await runUpdateCheck({ db: opts.db, broadcaster: opts.broadcaster });
      // Auto-update global opt-in: actualizar lo compatible automáticamente.
      try {
        if (isAutoUpdateEnabled(opts.db) && opts.pluginLoader) {
          for (const u of res.updates) {
            if (!u.updateAvailable || !u.compatible) continue;
            if (u.kind !== 'git' && u.kind !== 'json') continue;
            try {
              await opts.pluginLoader.updatePlugin(u.pluginId, { onProgress: undefined } as any);
            } catch (e) {
              opts.broadcaster?.broadcast?.('plugin.update-available', { ...u, autoUpdateError: e instanceof Error ? e.message : String(e), ts: Date.now() }, 'plugins');
            }
          }
        }
      } catch { /* best-effort */ }
    } catch (e) {
      console.warn('[plugins] update check falló:', e instanceof Error ? e.message : e);
    }
  };
  if (opts.runNow !== false) void tick();
  timer = setInterval(() => void tick(), interval);
  try {
    (timer as any)?.unref?.();
  } catch { /* noop */ }
  return { stop: stopPluginUpdateChecker };
}

export function stopPluginUpdateChecker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
