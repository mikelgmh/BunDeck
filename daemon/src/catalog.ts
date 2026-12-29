/**
 * Catálogo local de plugins (offline-first).
 *
 * Genera el índice buscable a partir de `getNativeManifests()` (daemon/src/plugins),
 * sin red ni DB nueva: el catálogo se construye en memoria y se cachea en el
 * proceso. Cada entrada resume id/name/version/description/author/category/type,
 * permissions, actions, compatibility (os/minVersion), keywords y el sha256 del
 * manifest para verificación de integridad.
 *
 * La validación reutiliza `plugin-system/validator.ts` (campos requeridos,
 * permisos conocidos, semver) para no duplicar reglas.
 */

import { createHash } from 'node:crypto';
import { getNativeManifests } from './plugins/index';
import { getVersion } from './version';
import { validateManifest, satisfiesEngine, compareSemver } from './plugin-system/validator';

export interface CatalogActionSummary {
  id: string;
  name: string;
  description: string;
  /** Tamaño libre RESUELTO (explícito del manifest > default por tipo > 1×1).
   *  Espejo daemon de `resolveActionSize` (web/src/utils/actionSize.ts). */
  size: { w: number; h: number };
  icon?: string;
  surface?: string;
  component?: string;
}

export interface CatalogWidgetDetail {
  id: string;
  kind: string;
  title?: string;
  description?: string;
  sourceAction?: string;
  /** Tamaño libre resuelto (misma regla que las acciones). */
  size: { w: number; h: number };
}

export interface CatalogCompatibility {
  /** SO donde funciona el plugin (valores estilo process.platform). */
  os: string[];
  /** Versión mínima de la app (daemon) requerida. */
  minVersion: string;
}

export interface CatalogEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  /** Categoría funcional: system | integrations | media | input | utility. */
  category: string;
  /** Origen del plugin: 'builtin' (nativo embebido). */
  type: string;
  permissions: string[];
  actions: CatalogActionSummary[];
  compatibility: CatalogCompatibility;
  keywords: string[];
  /** sha256 (hex) del manifest canónico — verificación de integridad. */
  checksum: string;
  validation: { valid: boolean; errors: string[]; warnings: string[] };
  /** Contrato público v2.2 (opcionales para no romper consumidores). */
  apiVersion?: string;
  engine?: string;
  /** Ids de widgets (forma histórica; se conserva por compatibilidad). */
  widgets?: string[];
  /** Detalle de widgets con kind/title/size resuelto (tienda T1, aditivo). */
  widgetDetails?: CatalogWidgetDetail[];
  /** Origen en esta máquina (tienda T1): `builtin` nativo, `external` instalado
   *  desde fuera, `override` externo sobre un builtin (una sola entrada gana). */
  source?: 'builtin' | 'external' | 'override';
  installed?: boolean;
  enabled?: boolean;
  installedVersion?: string | null;
  previousVersion?: string | null;
  /** True si el registro guarda versión previa (rollback de un nivel). */
  rollbackAvailable?: boolean;
  /** Icono declarado en el manifest (nombre), si lo trae. */
  icon?: string;
}

export interface CatalogSearchOptions {
  q?: string;
  category?: string;
  /** Origen en la máquina: builtin | external | override (tienda T1). */
  source?: string;
  /** true = solo compatibles con appVersion, false = solo incompatibles. */
  compatible?: boolean;
  appVersion?: string;
}

/** Categorías conocidas (usadas por la UI para los filtros). */
export const CATALOG_CATEGORIES = ['system', 'integrations', 'media', 'input', 'utility'] as const;

/** Permisos que marcan un plugin como privilegiado (aviso en UI). */
export const PRIVILEGED_PERMISSIONS = new Set(['shell', 'system', 'filesystem']);

/** Categoría por id de plugin nativo (los manifests aún no declaran `category`). */
const CATEGORY_BY_ID: Record<string, string> = {
  shell: 'system',
  'open-app': 'system',
  'pc-vitals': 'system',
  'audio-mixer': 'system',
  homeassistant: 'integrations',
  spotify: 'integrations',
  obs: 'integrations',
  twitch: 'integrations',
  youtube: 'integrations',
  weather: 'integrations',
  http: 'integrations',
  email: 'utility',
  calendar: 'utility',
  multimedia: 'media',
  browser: 'media',
  hotkey: 'input',
  'type-text': 'input',
  'input-macro': 'input',
  page: 'utility',
  utility: 'utility',
};

const DEFAULT_OS = ['win32', 'linux', 'darwin'];

/** JSON canónico: claves ordenadas para que el sha256 sea estable. */
export function stableStringify(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** sha256 hex del manifest (integridad). */
export function manifestChecksum(manifest: any): string {
  return createHash('sha256').update(stableStringify(manifest)).digest('hex');
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Categoría: respeta `category`/`type` declarados, si no infiere por id/permisos. */
export function inferCategory(manifest: any): string {
  const declared =
    (typeof manifest?.category === 'string' && manifest.category) ||
    (typeof manifest?.type === 'string' &&
      CATALOG_CATEGORIES.includes(manifest.type as (typeof CATALOG_CATEGORIES)[number]) &&
      manifest.type) ||
    '';
  if (declared) return declared;
  if (manifest?.id && CATEGORY_BY_ID[manifest.id]) return CATEGORY_BY_ID[manifest.id];
  const perms = asStringArray(manifest?.permissions);
  if (perms.some((p) => p === 'shell' || p === 'system' || p === 'process')) return 'system';
  if (perms.some((p) => p === 'network' || p === 'http')) return 'integrations';
  if (perms.some((p) => p === 'keyboard' || p === 'input' || p === 'hotkey')) return 'input';
  if (perms.some((p) => p === 'multimedia' || p === 'browser' || p === 'monitoring')) return 'media';
  return 'utility';
}

/** Compatibilidad: respeta `os`/`minVersion`/`engine`/`compatibility` si existen. */
export function inferCompatibility(manifest: any): CatalogCompatibility {
  const compat = manifest?.compatibility && typeof manifest.compatibility === 'object' ? manifest.compatibility : {};
  const os = asStringArray(manifest?.os).length > 0 ? asStringArray(manifest.os) : asStringArray(compat.os);
  const minVersion =
    (typeof manifest?.minVersion === 'string' && manifest.minVersion) ||
    (typeof compat.minVersion === 'string' && compat.minVersion) ||
    (typeof manifest?.engine === 'string' && manifest.engine) ||
    '0.0.0';
  return { os: os.length > 0 ? os : [...DEFAULT_OS], minVersion };
}

/** Keywords en minúsculas desde id/nombre/descripción/acciones (para `?q=`). */
export function extractKeywords(manifest: any): string[] {
  const bag = new Set<string>();
  const push = (text: unknown) => {
    if (typeof text !== 'string') return;
    for (const tok of text
      .toLowerCase()
      .split(/[^a-z0-9áéíóúñü]+/i)
      .map((t) => t.trim())
      .filter((t) => t.length > 1)) {
      bag.add(tok);
    }
  };
  push(manifest?.id);
  push(manifest?.name);
  push(manifest?.description);
  for (const a of Array.isArray(manifest?.actions) ? manifest.actions : []) {
    push(a?.id);
    push(a?.name);
    push(a?.description);
  }
  for (const p of asStringArray(manifest?.permissions)) bag.add(p.toLowerCase());
  bag.add(inferCategory(manifest));
  return [...bag].sort();
}

/** Tamaño explícito válido (`size` con enteros 1-24), o null. Espejo de
 *  `explicitActionSize` (web). Lo inválido cae al default en vez de romper. */
export function explicitCatalogSize(v: unknown): { w: number; h: number } | null {
  const s = v as any;
  if (!s || typeof s !== 'object') return null;
  const ok = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 24;
  return ok(s.w) && ok(s.h) ? { w: s.w, h: s.h } : null;
}

/** Tamaño libre resuelto para una acción/widget del manifiesto: explícito >
 *  default por tipo (slider 2×1, espejo de `FREE_KIND_DEFAULT_SIZES`) > 1×1. */
export function resolveCatalogSize(adata: any): { w: number; h: number } {
  const explicit = explicitCatalogSize(adata?.size);
  if (explicit) return explicit;
  const kind = adata?.widgetKind ?? adata?.kind;
  return kind === 'slider' ? { w: 2, h: 1 } : { w: 1, h: 1 };
}

export function toCatalogEntry(manifest: any): CatalogEntry {
  const actions = Array.isArray(manifest?.actions) ? manifest.actions : [];
  const entry: CatalogEntry = {
    id: String(manifest?.id ?? 'unknown'),
    name: String(manifest?.name ?? manifest?.id ?? 'unknown'),
    version: String(manifest?.version ?? '0.0.0'),
    description: String(manifest?.description ?? ''),
    author: String(manifest?.author ?? 'BunDeck'),
    category: inferCategory(manifest),
    type: 'builtin',
    permissions: asStringArray(manifest?.permissions),
    actions: actions.map((a: any) => ({
      id: String(a?.id ?? ''),
      name: String(a?.name ?? a?.id ?? ''),
      description: String(a?.description ?? ''),
      size: resolveCatalogSize(a),
      ...(typeof a?.icon === 'string' ? { icon: a.icon } : {}),
      ...(typeof a?.surface === 'string' ? { surface: a.surface } : {}),
      ...(typeof a?.component === 'string' ? { component: a.component } : {}),
    })),
    compatibility: inferCompatibility(manifest),
    keywords: extractKeywords(manifest),
    checksum: manifestChecksum(manifest),
    validation: validateManifest(manifest),
    apiVersion: typeof manifest?.apiVersion === 'string' ? manifest.apiVersion : undefined,
    engine: typeof manifest?.engine === 'string' ? manifest.engine : undefined,
    ...(typeof manifest?.icon === 'string' ? { icon: manifest.icon } : {}),
    widgets: Array.isArray(manifest?.widgets) ? manifest.widgets.map((w: any) => String(w?.id ?? '')) : undefined,
    widgetDetails: Array.isArray(manifest?.widgets)
      ? manifest.widgets.map((w: any) => ({
          id: String(w?.id ?? ''),
          kind: String(w?.kind ?? ''),
          ...(typeof w?.title === 'string' ? { title: w.title } : {}),
          ...(typeof w?.description === 'string' ? { description: w.description } : {}),
          ...(typeof w?.sourceAction === 'string' ? { sourceAction: w.sourceAction } : {}),
          size: resolveCatalogSize(w),
        }))
      : undefined,
  };
  return entry;
}

/** ¿El plugin es compatible con esta versión de la app? (engine/minVersion). */
export function isCompatible(entry: Pick<CatalogEntry, 'compatibility'>, appVersion: string): boolean {
  const min = entry.compatibility?.minVersion;
  if (!min || min === '0.0.0' || min === '*' || min.toLowerCase() === 'x') return true;
  try {
    // minVersion puede ser semver exacta o rango engine (^, ~, >=).
    return satisfiesEngine(min, appVersion);
  } catch {
    return true;
  }
}

// --- Caché en memoria (sin DB nueva; se regenera al reiniciar el daemon) ---

let cachedEntries: CatalogEntry[] | null = null;
let cachedAt = 0;

export function buildCatalog(): CatalogEntry[] {
  return getNativeManifests().map(toCatalogEntry);
}

/** Índice cacheado; `force=true` lo reconstruye (p.ej. tras instalar plugins). */
export function getCatalog(force = false): { entries: CatalogEntry[]; generatedAt: number } {
  if (!cachedEntries || force) {
    cachedEntries = buildCatalog();
    cachedAt = Date.now();
  }
  return { entries: cachedEntries, generatedAt: cachedAt };
}

export function invalidateCatalog(): void {
  cachedEntries = null;
  cachedAt = 0;
}

export function getCatalogEntry(id: string): CatalogEntry | null {
  const { entries } = getCatalog();
  return entries.find((e) => e.id === id) ?? null;
}

// --- Catálogo mergeado con la DB (tienda T1, aditivo y sin red) ----------------

function recordManifest(rec: any): any | null {
  const m = rec?.manifest;
  if (!m) return null;
  if (typeof m === 'string') {
    try { const p = JSON.parse(m); return p && typeof p === 'object' ? p : null; } catch { return null; }
  }
  return typeof m === 'object' ? m : null;
}

/**
 * Fusiona las entradas builtin con los registros de la DB (`db.getPlugins()`).
 * Función pura (testeable sin DB):
 * - builtin sin registro externo → entrada builtin tal cual (+ estado si hay registro builtin).
 * - builtin con registro `source_type != 'builtin'` → UNA entrada `override` con el manifest externo.
 * - registro sin entrada builtin → entrada `external` desde su manifest (sin manifest usable se omite).
 * Sin red: ningún estado "actualizable" se calcula aquí (eso es `plugin-updates.ts`); solo se
 * expone `previousVersion/rollbackAvailable` si el registro ya lo trae.
 */
export function mergeCatalogWithRecords(entries: CatalogEntry[], records: any[] | null | undefined): CatalogEntry[] {
  const byId = new Map<string, CatalogEntry>();
  for (const e of entries) byId.set(e.id, { ...e, source: e.source ?? 'builtin' });
  for (const rec of records ?? []) {
    const manifest = recordManifest(rec);
    const id = String(manifest?.id ?? rec?.id ?? '');
    if (!id || id === 'unknown') continue;
    const base = {
      installed: true,
      enabled: Number(rec?.enabled) === 1,
      installedVersion: (rec?.version ?? manifest?.version ?? null) as string | null,
      previousVersion: (rec?.previous_version ?? null) as string | null,
    };
    const existing = byId.get(id);
    const isOverride = !!existing && !!rec?.source_type && rec.source_type !== 'builtin';
    if (existing && !isOverride) {
      byId.set(id, { ...existing, source: 'builtin', ...base, rollbackAvailable: !!base.previousVersion });
      continue;
    }
    if (!manifest) continue; // externo sin manifest usable: no se puede construir la ficha
    const entry = toCatalogEntry(manifest);
    byId.set(id, {
      ...entry,
      source: isOverride ? 'override' : 'external',
      ...base,
      rollbackAvailable: !!base.previousVersion,
    });
  }
  return [...byId.values()];
}

/** Catálogo builtin (cacheado) mergeado con registros DB pasados por el llamador. */
export function buildMergedCatalog(records: any[] | null | undefined): CatalogEntry[] {
  return mergeCatalogWithRecords(getCatalog().entries, records);
}

/** Búsqueda/filtros puros sobre entradas (la API añade installed/enabled de la DB). */
export function searchCatalog(entries: CatalogEntry[], opts: CatalogSearchOptions = {}): CatalogEntry[] {
  const appVersion = opts.appVersion ?? getVersion();
  let out = entries;
  if (opts.category) {
    const cat = opts.category.toLowerCase();
    out = out.filter((e) => e.category === cat);
  }
  if (opts.compatible !== undefined) {
    out = out.filter((e) => isCompatible(e, appVersion) === opts.compatible);
  }
  if (opts.source) {
    const src = opts.source.toLowerCase();
    out = out.filter((e) => (e.source ?? 'builtin') === src);
  }
  const q = (opts.q ?? '').trim().toLowerCase();
  if (q) {
    const tokens = q.split(/\s+/);
    out = out.filter((e) => {
      const hay = `${e.id} ${e.name} ${e.description} ${e.author} ${e.category} ${e.keywords.join(' ')} ${e.actions.map((a) => `${a.id} ${a.name} ${a.description}`).join(' ')}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }
  return out;
}

/** Verifica la integridad: recomputa el sha256 y lo compara con el del catálogo. */
export function verifyCatalogChecksum(entry: CatalogEntry, manifest: any): { id: string; algorithm: string; sha256: string; valid: boolean } {
  const sha256 = manifestChecksum(manifest);
  return { id: entry.id, algorithm: 'sha256', sha256, valid: sha256 === entry.checksum };
}

// --- Instalación versionada (git/zip/directory) ---

/** ¿El `ref` es un rango de versiones (no rama/tag literal)? */
export function isVersionRangeRef(ref: string): boolean {
  const r = ref.trim();
  if (r === '*' || r.toLowerCase() === 'x' || r.toLowerCase() === 'latest') return true;
  return /^[\^~>=<]/.test(r);
}

/** Normaliza un tag git a semver (`v1.2.3` → `1.2.3`, ignora sufijos). */
export function tagToVersion(tag: string): string | null {
  const clean = tag.trim().replace(/^[=vV\s]+/, '');
  const m = /^(\d+\.\d+\.\d+)/.exec(clean);
  return m ? m[1] : null;
}

/**
 * Elige el mejor tag para un rango de versión (instalación versionada).
 * Devuelve el tag ORIGINAL (no normalizado) más alto que satisfaga el rango,
 * o null si ninguno cuadra. Función pura (testeable).
 */
export function pickBestTag(tags: string[], range: string): string | null {
  let best: string | null = null;
  let bestVer: string | null = null;
  for (const tag of tags) {
    const ver = tagToVersion(tag);
    if (!ver) continue;
    let ok = true;
    try {
      ok = satisfiesEngine(range.trim() || '*', ver);
    } catch {
      ok = true;
    }
    // satisfiesEngine(range, ver) chequea ver >= range-base: para elegir tag
    // hay que invertir → comprobar que el rango se cumple tomando el tag como
    // "current". OJO: para '^1.2.3' con ver='1.9.0' da true (correcto).
    if (!ok) continue;
    if (!bestVer || compareSemver(ver, bestVer) > 0) {
      best = tag;
      bestVer = ver;
    }
  }
  return best;
}
