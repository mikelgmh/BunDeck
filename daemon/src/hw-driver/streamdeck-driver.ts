import type { StreamDeck } from '@elgato-stream-deck/node';
import { existsSync } from 'node:fs';
import { DatabaseService } from '../db';
import { DECK_MODELS, resolveAssignedPageForDevice, resolveLiveDeckModelId } from '../devices';
import type { PressType } from '../flow/types';
import { PressTracker, type PressOutcome } from '../flow/press-tracker';
import { buttonHasTrigger, encoderHasTrigger } from '../flow/migrate';
import type { Env } from '../variables/expressions';
import { renderTemplate, templateVarNames } from '../variables/templates';
import { getVariableStore } from '../variables/store';
import {
  DEFAULT_KEY_BG,
  DEFAULT_KEY_FG,
  displayNeedsLiveUpdate,
  getDaemonDisplayEnv,
  resolvedSignature,
  resolveKeyDisplay,
} from './key-display';
import {
  DeviceIdleTracker,
  dimLevelFor,
  displaySettingKey,
  normalizeBrightness,
  resolveEffectiveDisplaySettings,
  validateDisplayPatch,
  type DeviceDisplaySettings,
} from './device-display';

import {
  candidateHidDirs,
  classifyHidModuleError,
  findHidEntry,
  getHidStatus,
  hidNodeLibEntryFor,
  hidUnavailableMessage,
  setHidStatus,
  type HidStatus,
} from './hid-support';

// Carga perezosa de las libs nativas (node-hid): si faltan o fallan,
// el driver queda "sin hardware" en vez de tumbar el daemon/API.
//
// Orden de carga (ver hid-support.ts): primero el import empaquetado
// (dev: node_modules en su ruta original); si lanza, fallback a la
// carpeta `hid/` shipped junto al exe, por ruta absoluta (el binario
// `--compile` no incrusta `.node` y no resuelve bare specifiers).
let elgatoMod: any = null;
let elgatoFailed = false;
/** Cuándo se marcó el fallo (para reintentar load real tras un cooldown). */
let elgatoFailedAt = 0;
/**
 * Cooldown del cache de "sin binding": evita re-importar en cada poll de
 * status, pero NO es permanente (el USB puede no estar listo en autostart).
 * `connect()` / `tryReconnectIfNeeded()` lo puentean vía resetElgatoCache().
 */
const ELGATO_FAILED_RETRY_MS = 30_000;
/** Reintenta el load real del binding en el próximo getElgato/list/connect. */
export function resetElgatoCache(): void {
  elgatoMod = null;
  elgatoFailed = false;
  elgatoFailedAt = 0;
}
/** Solo tests/diagnóstico: estado del caché del módulo Elgato. */
export function __getElgatoCacheStateForTests(): { hasMod: boolean; failed: boolean } {
  return { hasMod: !!elgatoMod, failed: elgatoFailed };
}
/** Re-export del estado HID para la API (`/health`, status). Sin SQL. */
export function getHidSupportStatus(): HidStatus {
  return getHidStatus();
}
async function loadExternalElgato(): Promise<any> {
  const candidates = candidateHidDirs({ execPath: process.execPath, sourceDir: import.meta.dir });
  const found = findHidEntry(candidates, existsSync);
  if (!found) {
    throw new Error(
      `hid/ no encontrado (buscado en: ${candidates.join(', ') || '(sin candidatos)'})`,
    );
  }
  // CJS por ruta absoluta: la copia de hid/ lleva los requires internos
  // relativizados (collect-hid.mjs), así no depende del resolver bare
  // (roto en binarios `--compile`: solo mira cwd, nunca el dir del exe).
  const { createRequire } = await import('node:module');
  const mod = createRequire(found.entry)(found.entry);
  const list = mod?.listStreamDecks ?? mod?.default?.listStreamDecks;
  const open = mod?.openStreamDeck ?? mod?.default?.openStreamDeck;
  if (typeof list !== 'function' || typeof open !== 'function') {
    throw new Error(`entry hid sin listStreamDecks/openStreamDeck: ${found.entry}`);
  }
  return mod?.default && typeof mod?.listStreamDecks !== 'function' ? mod.default : mod;
}
/** Sonda real del binding: 'ok' | 'missing-binding' (b) | 'usb-error' (transitorio). */
async function probeElgato(mod: any): Promise<'ok' | 'missing-binding' | 'usb-error'> {
  const list = mod?.listStreamDecks ?? mod?.default?.listStreamDecks;
  if (typeof list !== 'function') return 'missing-binding';
  try {
    await list();
    return 'ok';
  } catch (e) {
    return classifyHidModuleError(e) === 'missing-binding' ? 'missing-binding' : 'usb-error';
  }
}
async function getElgato(): Promise<any | null> {
  if (elgatoMod) return elgatoMod;
  if (elgatoFailed) {
    // Fallo cacheado con TTL: el USB puede no estar listo en autostart
    // (Elgato abierto, hub sin enumerar). Tras el cooldown se reintenta
    // el load real en vez de devolver null para siempre.
    if (Date.now() - elgatoFailedAt < ELGATO_FAILED_RETRY_MS) return null;
    elgatoFailed = false;
    elgatoMod = null;
  }
  // 1) Import empaquetado (dev: node_modules en su ruta original).
  // OJO: el JS puede importar bien pero traer un binding roto (el `.node`
  // apunta a la ruta ABSOLUTA de la máquina de build). Por eso se verifica
  // con una enumeración real: si el binding falta, se descarta y se pasa
  // al hid/ externo. Solo (b) —módulo/binding ausente— es "sin soporte";
  // (a) —binding OK sin dispositivos— devuelve [] sin lanzar.
  let bundledNote = 'ok';
  try {
    const mod = await import('@elgato-stream-deck/node');
    const probe = await probeElgato(mod);
    if (probe !== 'missing-binding') {
      elgatoMod = mod;
      setHidStatus({ available: true, origin: 'bundled', error: undefined, detail: undefined });
      return elgatoMod;
    }
    bundledNote = 'binding ausente en el bundle';
  } catch (e) {
    bundledNote = e instanceof Error ? e.message : String(e);
  }
  // 2) Fallback: hid/ externo por ruta absoluta (ver hid-support.ts).
  try {
    const ext = await loadExternalElgato();
    const probe = await probeElgato(ext);
    if (probe === 'missing-binding') {
      throw new Error('el hid/ externo tampoco trae un binding utilizable');
    }
    elgatoMod = ext;
    setHidStatus({ available: true, origin: 'external-hid', error: undefined, detail: undefined });
    return elgatoMod;
  } catch (fallbackErr) {
    elgatoFailed = true;
    elgatoFailedAt = Date.now();
    const kind = classifyHidModuleError(fallbackErr);
    const msg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
    setHidStatus({ available: false, origin: 'none', error: kind, detail: msg.slice(0, 300) });
    console.warn(
      `⚠️ HID Elgato no disponible (modo sin hardware) [${kind}]: ${hidUnavailableMessage()} (bundled: ${bundledNote.slice(0, 160)})`,
    );
    return null;
  }
}

async function getJpeg(): Promise<((w: number, h: number, bg: any, fg: any) => Promise<Buffer>) | null> {
  try {
    const m = await import('@elgato-stream-deck/node-lib');
    return m.encodeJPEG;
  } catch (bundledErr) {
    // Igual que getElgato: fallback a hid/ externo (node-lib viaja en la
    // misma copia porque `@elgato-stream-deck/node` lo requiere).
    try {
      const candidates = candidateHidDirs({ execPath: process.execPath, sourceDir: import.meta.dir });
      for (const dir of candidates) {
        const entry = hidNodeLibEntryFor(dir, existsSync);
        if (!entry) continue;
        const { createRequire } = await import('node:module');
        const mod = createRequire(entry)(entry);
        const enc = mod?.encodeJPEG ?? mod?.default?.encodeJPEG;
        if (typeof enc === 'function') return enc;
      }
      throw new Error(`node-lib no encontrado en hid/ (${candidates.join(', ') || '(sin candidatos)'})`);
    } catch (e) {
      console.warn('⚠️ encodeJPEG no disponible:', e instanceof Error ? e.message : e);
      return null;
    }
  }
}

// canvas también es nativo: perezoso para no tumbar el daemon sin él.
let canvasMod: any = null;
let canvasFailed = false;
async function getCanvas(): Promise<any | null> {
  if (canvasMod) return canvasMod;
  if (canvasFailed) return null;
  try {
    canvasMod = await import('@napi-rs/canvas');
    return canvasMod;
  } catch (e) {
    canvasFailed = true;
    console.warn('⚠️ canvas no disponible (render HW desactivado):', e instanceof Error ? e.message : e);
    return null;
  }
}

// Cache del módulo 'lucide' (paquete grande): un solo import en vez de
// uno por botón. Sin esto, cada render de icono re-parsea el paquete
// en el hilo principal y retrasa segundos el arranque con HW conectado.
let lucideModulePromise: Promise<any> | null = null;
function getLucideModule(): Promise<any> {
  if (!lucideModulePromise) {
    lucideModulePromise = import('lucide').catch((e) => {
      lucideModulePromise = null;
      throw e;
    });
  }
  return lucideModulePromise;
}

// Cache del módulo 'simple-icons' (marcas como YouTube/Twitch/GitHub que
// Lucide eliminó y por eso en el HW caían al fallback de texto). Solo se
// carga bajo demanda, la primera vez que se pide un icono de marca.
let simpleIconsModulePromise: Promise<any> | null = null;
function getSimpleIconsModule(): Promise<any> {
  if (!simpleIconsModulePromise) {
    simpleIconsModulePromise = import('simple-icons').catch((e) => {
      simpleIconsModulePromise = null;
      throw e;
    });
  }
  return simpleIconsModulePromise;
}

/** Contenido resuelto de UN segmento de tira (item 233) para pintar. */
export interface StripSegmentContent {
  title: string;
  valueText: string;
  /** 0..1 si format==='percent'/'pct' y el valor es numérico; si no, null. */
  percent: number | null;
  sig: string;
}

/** Geometría de la tira táctil del modelo conectado (item 233). */
export interface StripGeometry {
  lcdIndex: number;
  numEncoders: number;
  windowWidth: number;
  windowHeight: number;
  segmentWidth: number;
  segmentHeight: number;
  drawRegions: boolean;
}

/** slug (minúsculas) → icono simple-icons, construido una sola vez. */
let simpleIconsBySlugCache: Map<string, any> | null = null;
/** título normalizado (sin espacios/puntuación) → icono. */
let simpleIconsByTitleCache: Map<string, any> | null = null;
/** lista para búsqueda por palabra del título (`Chrome` → Google Chrome). */
let simpleIconsListCache: Array<any> | null = null;
const normBrandText = (s: string) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
async function getSimpleIconsIndex(): Promise<{ bySlug: Map<string, any>; byTitle: Map<string, any>; all: Array<any> }> {
  if (simpleIconsBySlugCache && simpleIconsByTitleCache && simpleIconsListCache) {
    return { bySlug: simpleIconsBySlugCache, byTitle: simpleIconsByTitleCache, all: simpleIconsListCache };
  }
  const mod: any = await getSimpleIconsModule();
  const bySlug = new Map<string, any>();
  const byTitle = new Map<string, any>();
  const all: Array<any> = [];
  for (const v of Object.values(mod)) {
    const icon: any = v;
    if (icon && typeof icon.slug === 'string' && typeof icon.path === 'string') {
      bySlug.set(String(icon.slug).toLowerCase(), icon);
      if (typeof icon.title === 'string') {
        const t = normBrandText(icon.title);
        if (t && !byTitle.has(t)) byTitle.set(t, icon);
      }
      all.push(icon);
    }
  }
  simpleIconsBySlugCache = bySlug;
  simpleIconsByTitleCache = byTitle;
  simpleIconsListCache = all;
  return { bySlug, byTitle, all };
}
async function getSimpleIconsBySlug(): Promise<Map<string, any>> {
  return (await getSimpleIconsIndex()).bySlug;
}

/**
 * Resuelve un icono de marca simple-icons a partir del nombre guardado:
 * - `si:<slug>` (pestaña «Simple Icons» del selector): p. ej. `si:youtube`.
 * - Nombre Lucide de marca eliminada (perfiles antiguos): `Youtube`,
 *   `Twitch`, `Github` → slugs `youtube`, `twitch`, `github`.
 * - Nombre PascalCase de marca de la pestaña «Iconos» (`Facebook`,
 *   `Chrome`…): slug, título o palabra del título (`Google Chrome`).
 * Devuelve el `path` SVG (glifo sólido 24×24) o null si no es una marca.
 */
async function getSimpleIconPath(iconName: string): Promise<string | null> {
  const raw = iconName.trim();
  const siPrefixed = /^si:([a-z0-9]+)$/.exec(raw);
  const slug = siPrefixed
    ? siPrefixed[1]
    : /^[A-Za-z][A-Za-z0-9]*$/.test(iconName) && /^(youtube|twitch|github)$/i.test(iconName)
      ? iconName.toLowerCase()
      : null;
  try {
    const { bySlug, byTitle, all } = await getSimpleIconsIndex();
    if (slug) {
      const icon = bySlug.get(slug);
      return icon && typeof icon.path === 'string' ? icon.path : null;
    }
    // Marca con nombre PascalCase (el lookup Lucide ya falló): probar slug,
    // título normalizado y palabra suelta del título. Solo minúsculas de
    // sobra (nombres de 1 letra como `X` se resuelven por Lucide antes).
    if (/^[A-Z][A-Za-z0-9]*$/.test(raw) && raw.length >= 2) {
      const low = raw.toLowerCase();
      const direct = bySlug.get(low) ?? byTitle.get(normBrandText(raw));
      if (direct && typeof direct.path === 'string') return direct.path;
      for (const icon of all) {
        const words = String(icon?.title ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        if (words.includes(low) && typeof icon.path === 'string') return icon.path;
      }
    }
    return null;
  } catch {
    return null;
  }
}

// Cache del módulo '@mdi/js' (pestaña «Material»: `mdi:<kebab>`, p. ej.
// `mdi:home-assistant`). Las exportaciones son paths SVG directos
// (`mdiHomeAssistant: "M..."`), sin metadatos: el kebab se convierte a
// PascalCase con prefijo `mdi` para buscar la exportación.
let mdiModulePromise: Promise<any> | null = null;
function getMdiModule(): Promise<any> {
  if (!mdiModulePromise) {
    mdiModulePromise = import('@mdi/js').catch((e) => {
      mdiModulePromise = null;
      throw e;
    });
  }
  return mdiModulePromise;
}

/** `mdi:home-assistant` → `mdiHomeAssistant`. */
function mdiKebabToExport(kebab: string): string {
  return 'mdi' + kebab.split('-').map((p) => (p ? p[0].toUpperCase() + p.slice(1) : '')).join('');
}

/**
 * Resuelve un icono Material (`mdi:<kebab>`, pestaña «Material» del
 * selector) a su `path` SVG (glifo relleno 24×24) o null si no es MDI.
 */
async function getMdiIconPath(iconName: string): Promise<string | null> {
  const m = /^mdi:([a-z0-9]+(-[a-z0-9]+)*)$/.exec(iconName.trim());
  if (!m) return null;
  try {
    const mod: any = await getMdiModule();
    const path = mod[mdiKebabToExport(m[1])];
    return typeof path === 'string' && path.length > 0 ? path : null;
  } catch {
    return null;
  }
}

/**
 * Opciones de CONEXIÓN (item 234, multi-deck): cada instancia del driver
 * es UNA conexión (handle + sesión HW + estado de pintado propios).
 * La instancia histórica (singleton `streamDeckDriver`) es la conexión
 * física primaria con los valores por defecto de siempre
 * (`streamdeck-local`); el registro del final del fichero resuelve qué
 * instancia atiende a cada deviceId/path.
 */
export interface StreamDeckDriverOptions {
  /** deviceId de la sesión HW propia (persistida en `device_sessions`). */
  deviceId?: string;
  /** `physical` (HID real) o `virtual` (VirtualStreamDeck dev). */
  kind?: 'physical' | 'virtual';
  /** Nombre con el que la sesión se persiste en `device_sessions`. */
  sessionName?: string;
  /** kind de sesión persistido (physical: 'hardware'; virtual: 'virtual'). */
  sessionKind?: string;
  /** `source` del contexto de ejecución (physical: 'streamdeck'). */
  pressSource?: string;
}

export class StreamDeckDriver {
  private streamDeck: StreamDeck | null = null;
  private connectedDevice: string | null = null;

  /** deviceId de ESTA conexión (sesión HW propia, nunca compartida). */
  private readonly deviceId: string;
  /** Clase de conexión: física (HID) o virtual (simulador dev). */
  readonly deckKind: 'physical' | 'virtual';
  private readonly sessionName: string;
  private readonly sessionKind: string;
  private readonly pressSource: string;

  /**
   * Tap opcional de eventos RESUELTOS (pressType/trigger ya decidido por
   * el PressTracker o por el gesto): lo usa el simulador dev para su log
   * en vivo. Nunca afecta a la ejecución (best-effort, sin throws).
   */
  onResolvedPress: ((evt: {
    control: 'button' | 'encoder';
    index: number;
    trigger?: string;
    pressType?: string;
    ticks?: number;
    deviceId: string;
  }) => void) | null = null;

  constructor(opts?: StreamDeckDriverOptions) {
    this.deviceId = opts?.deviceId ?? 'streamdeck-local';
    this.deckKind = opts?.kind ?? 'physical';
    this.sessionName = opts?.sessionName ?? 'StreamDeck';
    this.sessionKind = opts?.sessionKind ?? 'hardware';
    this.pressSource = opts?.pressSource ?? 'streamdeck';
  }

  /** Tap seguro: un listener roto jamás tumba la pulsación. */
  private notifyResolvedPress(evt: {
    control: 'button' | 'encoder';
    index: number;
    trigger?: string;
    pressType?: string;
    ticks?: number;
  }): void {
    try {
      this.onResolvedPress?.({ ...evt, deviceId: this.deviceId });
    } catch { /* noop */ }
  }

  /**
   * Brillo por dispositivo + dim + idle (devices.<id>.* en settings).
   * Sin timers propios: `idleTimer` sondea `tracker.poll()` cada 5 s;
   * los tests avanzan el reloj llamando a `checkIdleState(nowMs)`.
   */
  private readonly idleTracker = new DeviceIdleTracker();
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Sesión propia del hardware (independiente de los browsers/relay).
   * Sobrevive a reinicios vía `device_sessions` (deviceId estable).
   * El deviceId lo fija el constructor (multi-deck, item 234): la
   * conexión primaria conserva 'streamdeck-local'.
   */
  private sessionProfileId: string | null = null;
  private sessionPageId: string | null = null;

  /** Identificador estable de la sesión hardware (para navegación dirigida). */
  getDeviceId(): string {
    return this.deviceId;
  }

  /** Vista actual propia (no lee `current.*` globales salvo migración inicial). */
  getSessionView(): { profileId: string | null; pageId: string | null } {
    // Refrescar desde la tabla si la memoria aún no se inicializó
    if (!this.sessionProfileId && !this.sessionPageId) {
      this.loadSessionView();
    }
    return { profileId: this.sessionProfileId, pageId: this.sessionPageId };
  }

  /**
   * Fija la vista propia (p. ej. desde POST /sessions/streamdeck-local o
   * navegación dirigida) y repinta si hay hardware conectado.
   */
  async setSessionView(view: { profileId?: string | null; pageId?: string | null }): Promise<void> {
    const db = new DatabaseService();
    if (view.profileId !== undefined) {
      if (view.profileId !== null && !db.getProfile(view.profileId)) {
        throw new Error(`Profile not found: ${view.profileId}`);
      }
      this.sessionProfileId = view.profileId;
    }
    if (view.pageId !== undefined) {
      if (view.pageId !== null && !db.getPage(view.pageId)) {
        throw new Error(`Page not found: ${view.pageId}`);
      }
      if (view.pageId !== null && this.streamDeck) {
        // El HW solo muestra cuadrícula con su tamaño exacto.
        const { parseLayoutMode, resolvePageSize } = await import('../devices');
        const grid = this.getGridGeometry();
        const pg = db.getPage(view.pageId)!;
        if (grid && parseLayoutMode(pg.data) !== 'classic') {
          throw new Error(`La página «${pg.name}» está en modo libre y un Stream Deck solo admite cuadrícula`);
        }
        if (grid) {
          const profileData = db.getProfile(pg.profile_id)?.data;
          const size = resolvePageSize(
            { grid_cols: pg.grid_cols ?? null, grid_rows: pg.grid_rows ?? null },
            profileData,
          );
          if (size.cols !== grid.cols || size.rows !== grid.rows) {
            throw new Error(
              `La página «${pg.name}» es de ${size.cols}×${size.rows} y el Stream Deck es de ${grid.cols}×${grid.rows}`,
            );
          }
        }
      }
      this.sessionPageId = view.pageId;
      const page = view.pageId ? db.getPage(view.pageId) : null;
      if (page) this.sessionProfileId = page.profile_id;
    }
    db.upsertDeviceSession({
      device_id: this.deviceId,
      name: this.sessionName,
      kind: this.sessionKind,
      profile_id: this.sessionProfileId,
      page_id: this.sessionPageId,
    });
    if (this.sessionPageId && this.streamDeck) {
      await this.updateFromPage(this.sessionPageId);
    }
  }

  /**
   * Página que debe mostrar el HW en un perfil: la asignada a este
   * dispositivo si es válida (pertenece al perfil), o la primera página
   * del perfil. Misma regla que `pageFor` de `navigateProfileTo` (ws.ts).
   */
  resolveHwAssignedPageId(
    db: DatabaseService,
    profileId: string,
    deviceId: string = this.deviceId,
  ): string | null {
    let assignments: Record<string, string> = {};
    try {
      assignments = db.getAssignments(profileId) ?? {};
    } catch { assignments = {}; }
    let firstPage: string | null = null;
    try {
      const pages = db.getPagesByProfile(profileId);
      firstPage = (pages.find((p) => p.is_folder === 0) || pages[0])?.id ?? null;
    } catch { firstPage = null; }
    return resolveAssignedPageForDevice({
      assignments,
      pageProfileIdOf: (pageId: string) => {
        try {
          return db.getPage(pageId)?.profile_id ?? null;
        } catch {
          return null;
        }
      },
      profileId,
      deviceId,
      firstPageId: firstPage,
    });
  }

  /**
   * Aplica al HW la página asignada del perfil dado (o del perfil global
   * actual): resuelve asignación validada + fallback a primera página,
   * fija la sesión (memoria + tabla) y repinta si hay hardware conectado.
   * Nunca tumba al llamador (boot/conexión son non-fatal): devuelve la
   * pageId aplicada o null si no había nada que mostrar o era incompatible.
   *
   * Anti-bloqueo: si la página asignada YA es la pintada en esta conexión,
   * no se repinta (cada `hello` del WS llamaba aquí → N repaints completos
   * de 15 botones que bloqueaban /health). Salvo `force: true`.
   */
  async applyProfileAssignment(
    profileId?: string | null,
    dbArg?: DatabaseService,
    opts?: { force?: boolean },
  ): Promise<string | null> {
    try {
      const db = dbArg ?? new DatabaseService();
      const current = profileId ?? db.getCurrentProfile()?.id ?? this.sessionProfileId;
      if (!current || !db.getProfile(current)) return null;
      const pageId = this.resolveHwAssignedPageId(db, current);
      if (!pageId) return null;
      if (!opts?.force && this.streamDeck && pageId === this.lastPaintedPageId) {
        this.skippedSamePage += 1;
        return pageId;
      }
      await this.setSessionView({ profileId: current, pageId });
      return pageId;
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      console.warn(`⚠️ HW assignment no aplicada: ${reason}`);
      try {
        (globalThis as any).__bundeckWs?.broadcast?.('page.blocked', { reason }, 'pages');
      } catch { /* noop */ }
      return null;
    }
  }

  /** Carga la vista propia desde `device_sessions` (o migra la global). */
  private loadSessionView(): void {
    try {
      const db = new DatabaseService();
      const persisted = db.getDeviceSession(this.deviceId);
      if (persisted && (persisted.profile_id || persisted.page_id)) {
        this.sessionProfileId = persisted.profile_id;
        this.sessionPageId = persisted.page_id;
        // Validar que sigan existiendo
        if (this.sessionProfileId && !db.getProfile(this.sessionProfileId)) {
          this.sessionProfileId = null;
        }
        if (this.sessionPageId) {
          const page = db.getPage(this.sessionPageId);
          if (!page) {
            this.sessionPageId = null;
          } else if (this.sessionProfileId && page.profile_id !== this.sessionProfileId) {
            this.sessionPageId = null;
          } else if (!this.sessionProfileId) {
            this.sessionProfileId = page.profile_id;
          }
        }
        if (this.sessionProfileId && !this.sessionPageId) {
          const pages = db.getPagesByProfile(this.sessionProfileId);
          const first = pages.find((p) => p.is_folder === 0) || pages[0];
          this.sessionPageId = first ? first.id : null;
        }
        if (this.sessionProfileId) return;
      }
      // Virtual (simulador dev): SIN migración desde la vista global del
      // anfitrión — esa vista es del panel/HW primario. Sin sesión
      // persistida propia queda vacía y `applyProfileAssignment` la
      // rellena desde la ASIGNACIÓN de este deviceId (o la primera
      // página del perfil), igual que cualquier dispositivo asignado.
      if (this.deckKind === 'virtual') {
        this.sessionProfileId = null;
        this.sessionPageId = null;
        return;
      }
      // Migración inicial: heredar la vista global una sola vez
      const globalProfileId = db.getSetting('current.profile_id');
      const globalPageId = db.getSetting('current.page_id');
      const valid = (v: string | null) => (v && v !== 'null' && v !== '' ? v : null);
      let profileId = valid(globalProfileId);
      let pageId = valid(globalPageId);
      if (profileId && !db.getProfile(profileId)) profileId = null;
      if (pageId) {
        const page = db.getPage(pageId);
        if (!page || (profileId && page.profile_id !== profileId)) {
          pageId = null;
        } else if (!profileId) {
          profileId = page.profile_id;
        }
      }
      if (!profileId) {
        const profiles = db.getProfiles();
        profileId = profiles.length > 0 ? profiles[0].id : null;
      }
      if (profileId && !pageId) {
        const pages = db.getPagesByProfile(profileId);
        const first = pages.find((p) => p.is_folder === 0) || pages[0];
        pageId = first ? first.id : null;
      }
      this.sessionProfileId = profileId;
      this.sessionPageId = pageId;
      db.upsertDeviceSession({
        device_id: this.deviceId,
        name: this.sessionName,
        kind: this.sessionKind,
        profile_id: profileId,
        page_id: pageId,
      });
    } catch {
      // sin BD: la sesión queda vacía hasta conectar
    }
  }

  /** Lista dispositivos sin tumbar nada si no hay HID. */
  async listDevices(): Promise<any[]> {
    const mod = await getElgato();
    if (!mod) return [];
    try {
      return await mod.listStreamDecks();
    } catch (e) {
      console.warn('⚠️ listStreamDecks falló:', e instanceof Error ? e.message : e);
      return [];
    }
  }

  async connect(devicePath?: string): Promise<boolean> {
    // POST /connect y el retry de autostart siempre reintentan el load
    // real: el USB puede aparecer tarde (hub sin enumerar, Elgato abierto).
    resetElgatoCache();
    try {
      console.log('🔌 Attempting to connect to StreamDeck...');

      const mod = await getElgato();
      if (!mod) {
        console.log('ℹ️ Sin soporte HID: no se puede conectar al StreamDeck físico');
        return false;
      }
      const devices = await this.listDevices();
      console.log(`📋 Found ${devices.length} StreamDeck devices:`, devices);

      if (devices.length === 0) {
        console.log('❌ No StreamDeck devices found');
        return false;
      }

      // Use provided device path or first available device
      const targetDevice = devicePath || devices[0].path;
      console.log(`🎯 Connecting to device: ${targetDevice}`);

      if (this.streamDeck) {
        console.log('🔌 Disconnecting existing connection...');
        await this.disconnect();
      }

      console.log('🔌 Opening StreamDeck connection...');
      this.streamDeck = await mod.openStreamDeck(targetDevice);
      this.connectedDevice = targetDevice;
      // Conexión nueva: la pantalla física está sin pintar aunque la
      // sesión recuerde una página (el skip-if-same no aplica aquí).
      this.lastPaintedPageId = null;
      this.paintedKeySigs.clear();
      // Tira táctil (item 233): conexión nueva = pantalla sin pintar.
      this.paintedStripSigs.clear();
      this.lastStripPaintAt.clear();
      this.clearStripPaintTimers();
      this.ensureStripVarSubscription();
      this.hidFailCount = 0;
      this.hidCooldownUntil = 0;
      this.queuedPageId = null;

      console.log('✅ StreamDeck connected successfully');
      // Identidad real del modelo (modelInfo.id 7.9) si la lib la expone:
      // manda sobre el fallback por rejilla (un + 4×2 no es un Neo).
      console.log(`🎛️ Modelo (lib): ${this.getModelId() ?? '(sin modelInfo)'} | encoders: ${this.getNumEncoders()} | lcd-segments: ${this.getNumLcdSegments()}`);

      this.setupEventHandlers();
      console.log('🎧 Event handlers set up');

      // Initialize all buttons to black (for testing)
      console.log('🎨 Initializing buttons...');
      await this.initializeButtons();

      console.log(`🎛️ Connected to StreamDeck: ${targetDevice}`);

      // Try to update with current page if available
      // This will be called from the API route after connection
      // La asignación del perfil actual manda sobre la sesión recordada:
      // al abrir la app / (re)conectar el HW, el deck muestra SU página
      // asignada (validada, con fallback a la primera del perfil).
      this.loadSessionView();
      let painted: string | null = null;
      try {
        painted = await this.applyProfileAssignment();
      } catch {
        painted = null;
      }
      if (!painted && this.sessionPageId) {
        console.log(`🎛️ Restoring hardware session page: ${this.sessionPageId}`);
        await this.updateFromPage(this.sessionPageId);
      }
      // Brillo por dispositivo + bucle dim/idle de este deck.
      this.refreshDisplaySettings();
      this.startIdleLoop();
      return true;
    } catch (error) {
      console.error('❌ Failed to connect to StreamDeck:', error);
      console.error('❌ Stack trace:', error.stack);
      return false;
    }
  }

  async disconnect(): Promise<void> {
    this.stopIdleLoop();
    this.encoderPressTracker?.reset();
    this.encoderPressed.clear();
    this.clearPressFeedbackTimers();
    if (this.hwReconnectTimer) {
      clearTimeout(this.hwReconnectTimer);
      this.hwReconnectTimer = null;
    }
    this.lastPaintedPageId = null;
    this.paintedKeySigs.clear();
    this.clearStripPaintTimers();
    this.paintedStripSigs.clear();
    this.lastStripPaintAt.clear();
    for (const [, iv] of this.dynamicIntervals.entries()) {
      clearInterval(iv);
    }
    this.dynamicIntervals.clear();
    if (this.liveInterval) {
      clearInterval(this.liveInterval);
      this.liveInterval = null;
    }
    this.liveSigs.clear();
    this.liveRaws.clear();
    if (this.streamDeck) {
      this.streamDeck.removeAllListeners();
      await this.streamDeck.close();
      this.streamDeck = null;
      this.connectedDevice = null;
      console.log('Disconnected from StreamDeck');
    }
  }

  /**
   * Adjunta un handle NO-HID (VirtualStreamDeck del simulador dev,
   * item 234) a ESTA conexión: mismo post-open de `connect()` (reset de
   * firmas/cooldown, handlers, sesión/asignación, brillo+idle) pero sin
   * enumerar USB ni inicializar teclas en rojo (la pantalla virtual
   * arranca en blanco y el primer pintado es su página asignada). Solo
   * válido en instancias `kind:'virtual'` creadas por el manager dev.
   */
  async attachVirtualDeck(deckHandle: unknown): Promise<void> {
    if (this.deckKind !== 'virtual') {
      throw new Error('attachVirtualDeck solo aplica a conexiones virtuales');
    }
    if (this.streamDeck) await this.disconnect();
    this.streamDeck = deckHandle as StreamDeck;
    this.connectedDevice = this.deviceId;
    this.lastPaintedPageId = null;
    this.paintedKeySigs.clear();
    this.paintedStripSigs.clear();
    this.lastStripPaintAt.clear();
    this.clearStripPaintTimers();
    this.ensureStripVarSubscription();
    this.hidFailCount = 0;
    this.hidCooldownUntil = 0;
    this.queuedPageId = null;
    this.setupEventHandlers();
    this.loadSessionView();
    let painted: string | null = null;
    try {
      painted = await this.applyProfileAssignment();
    } catch {
      painted = null;
    }
    if (!painted && this.sessionPageId) {
      await this.updateFromPage(this.sessionPageId);
    }
    this.refreshDisplaySettings();
    this.startIdleLoop();
  }

  /**
   * Índice de botón desde un evento `down`/`up` de Julusian 7.9, o null
   * si el control NO es una tecla.
   *
   * Bug B.3.2 (item 229): `down`/`up` son GENERICOS (tecla o encoder):
   * un encoder pulsado emite `{type:'encoder', index}` y sin filtrar por
   * `type` se ejecutaba la acción del botón en esa posición (pulsación
   * fantasma). Desde la Fase 2 (item 232) los encoders YA NO se ignoran
   * del todo: su down/up alimenta un PressTracker en espacio propio de
   * encoder (nunca el de botones) y `rotate` ejecuta cw/ccw discreto.
   * Compat legacy: payload numérico pelado (libs antiguas) y objetos sin
   * `type` con index/keyIndex siguen el camino de tecla de siempre.
   */
  private buttonIndexFromControl(control: unknown): number | null {
    if (typeof control === 'number' && Number.isInteger(control)) return control;
    if (!control || typeof control !== 'object') return null;
    const c = control as { type?: unknown; index?: unknown; keyIndex?: unknown };
    if (typeof c.type === 'string' && c.type !== 'button') return null;
    const raw = c.index ?? c.keyIndex ?? 0;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  }

  /**
   * Índice de encoder desde un evento `down`/`up` (solo `type:'encoder'`
   * explícito: sin type, un payload es tecla legacy, nunca dial). Null si
   * el control no es un encoder.
   */
  private encoderIndexFromControl(control: unknown): number | null {
    if (!control || typeof control !== 'object') return null;
    const c = control as { type?: unknown; index?: unknown; keyIndex?: unknown };
    if (c.type !== 'encoder') return null;
    const raw = c.index ?? c.keyIndex;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }

  /**
   * Índice de encoder desde un evento `rotate`: la lib emite siempre la
   * definición del control encoder; se acepta también sin `type` (mocks)
   * pero nunca otro tipo presente (lcd-segment…).
   */
  private encoderIndexFromRotateControl(control: unknown): number | null {
    if (typeof control === 'number' && Number.isInteger(control) && control >= 0) return control;
    if (!control || typeof control !== 'object') return null;
    const c = control as { type?: unknown; index?: unknown; keyIndex?: unknown };
    if (typeof c.type === 'string' && c.type !== 'encoder') return null;
    const raw = c.index ?? c.keyIndex;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }

  /**
   * ¿El índice cabe en el modelo conectado? Nº de encoders de los
   * controles vivos, con fallback al catálogo `DECK_MODELS` por el
   * modelo resuelto (Fase 4). Sin modelo conocido (0) no se bloquea:
   * mejor ejecutar el dial configurado que perderlo; con modelo
   * conocido, fuera de rango se ignora (nunca otro encoder).
   */
  private encoderIndexInRange(encoderIndex: number): boolean {
    if (!Number.isInteger(encoderIndex) || encoderIndex < 0) return false;
    const live = this.getNumEncoders();
    if (live > 0) return encoderIndex < live;
    try {
      const modelId = resolveLiveDeckModelId(this.getModelId(), this.getGridGeometry());
      const model = DECK_MODELS.find((m) => m.id === modelId);
      if (model?.encoders && model.encoders > 0) return encoderIndex < model.encoders;
    } catch { /* sin modelo: no bloquear */ }
    return true;
  }

  /** Log acotado por índice fuera de rango (1 línea / 5 s como mucho). */
  private lastOutOfRangeLogAt = new Map<number, number>();
  private logEncoderOutOfRange(encoderIndex: number, kind: string): void {
    const now = Date.now();
    const last = this.lastOutOfRangeLogAt.get(encoderIndex) ?? 0;
    if (now - last < 5000) return;
    this.lastOutOfRangeLogAt.set(encoderIndex, now);
    console.log(`🎛️ StreamDeck encoder ${encoderIndex} (${kind}) fuera del modelo conectado: ignorado`);
  }

  private setupEventHandlers(): void {
    if (!this.streamDeck) return;

    this.streamDeck.on('down', (keyInfo) => {
      const keyIndex = this.buttonIndexFromControl(keyInfo);
      if (keyIndex === null) {
        // Encoder pulsado (item 232): espacio PROPIO de encoder, jamás
        // handleKeyDown/postPress de botones (regresión Fase 1). Otros
        // controles (lcd-segment) sí se ignoran, como antes.
        const encIndex = this.encoderIndexFromControl(keyInfo);
        if (encIndex !== null) {
          if (!this.encoderIndexInRange(encIndex)) {
            this.logEncoderOutOfRange(encIndex, 'down');
            return;
          }
          void this.handleEncoderDown(encIndex);
          return;
        }
        console.log(`StreamDeck ${String((keyInfo as any)?.type ?? 'control')} down ignorado (no es tecla)`);
        return;
      }
      console.log(`StreamDeck button ${keyIndex} pressed`);
      void this.handleKeyDown(keyIndex);
    });

    this.streamDeck.on('up', (keyInfo) => {
      const keyIndex = this.buttonIndexFromControl(keyInfo);
      if (keyIndex === null) {
        const encIndex = this.encoderIndexFromControl(keyInfo);
        if (encIndex !== null) {
          if (!this.encoderIndexInRange(encIndex)) {
            this.logEncoderOutOfRange(encIndex, 'up');
            return;
          }
          void this.handleEncoderUp(encIndex);
          return;
        }
        console.log(`StreamDeck ${String((keyInfo as any)?.type ?? 'control')} up ignorado (no es tecla)`);
        return;
      }
      console.log(`StreamDeck button ${keyIndex} released`);
      void this.handleKeyUp(keyIndex);
    });

    // Rotación de dial (item 232): UNA ejecución por report/evento con
    // el total de ticks en el contexto (sin coalescing: decisión discreta
    // del owner; el agrupado por report lo hace hardware/librería).
    this.streamDeck.on('rotate', (control, amount) => {
      const encIndex = this.encoderIndexFromRotateControl(control);
      if (encIndex === null) return;
      void this.handleEncoderRotate(encIndex, amount);
    });

    // Tira táctil (item 233): la lib 7.9 emite el control lcd-segment
    // COMPLETO (uno solo por deck) + posición en píxeles de la ventana;
    // el segmento (= encoder) se resuelve por la x. En modelos sin
    // tira estos eventos nunca llegan; si llegaran, la resolución por
    // geometría devuelve null sin coste.
    this.streamDeck.on('lcdShortPress', (control, position) => {
      void this.handleStripTouch(control, position, 'touch');
    });
    this.streamDeck.on('lcdLongPress', (control, position) => {
      void this.handleStripTouch(control, position, 'longTouch');
    });
    // Swipe: solo se ejecuta si la lib lo entrega limpio con from/to
    // (verificado en Gen2InputService 7.9: offsets 5/7 y 9/11). Sin
    // posiciones útiles no se simula desde taps: no-op.
    this.streamDeck.on('lcdSwipe', (control, from, to) => {
      void this.handleStripSwipe(control, from, to);
    });

    this.streamDeck.on('error', (error) => {
      console.error('StreamDeck error:', error);
      // Un KVM / desenchufado invalida el handle abierto: el 'error' es la
      // primera señal. Programar una comprobación de presencia (reabre el
      // HID y repinta) en vez de quedarse con el handle muerto.
      this.scheduleHwReconnect('hid-error');
    });
    // Algunas versiones de la lib emiten 'close'/'disconnected' al perder
    // el USB (KVM). Cubrirlas de forma defensiva (si no existen, no pasa nada).
    try {
      const anyDeck = this.streamDeck as any;
      if (typeof anyDeck?.on === 'function') {
        for (const ev of ['close', 'disconnected', 'remove']) {
          try {
            anyDeck.on(ev, () => {
              console.warn(`⚠️ StreamDeck evento '${ev}': posible desconexión USB (KVM); reintentando…`);
              this.scheduleHwReconnect(`hid-${ev}`);
            });
          } catch { /* evento no soportado: noop */ }
        }
      }
    } catch { /* noop */ }
  }

  /** Debounce del watchdog: evita N reconexiones ante ráfagas de errores HID. */
  private hwReconnectTimer: ReturnType<typeof setTimeout> | null = null;

  /** Programa una comprobación de presencia + reconexión (1 s, con debounce). */
  scheduleHwReconnect(_reason = 'unknown'): void {
    // El virtual no tiene USB que vigilar: su ciclo de vida lo manda el
    // manager dev (connect/disconnect explícitos), nunca el watchdog HID.
    if (this.deckKind === 'virtual') return;
    if (this.hwReconnectTimer) return;
    this.hwReconnectTimer = setTimeout(() => {
      this.hwReconnectTimer = null;
      void this.checkHwPresenceAndReconnect().catch((e) =>
        console.warn('⚠️ StreamDeck re-check falló:', e instanceof Error ? e.message : e),
      );
    }, 1000);
    try {
      (this.hwReconnectTimer as unknown as { unref?: () => void }).unref?.();
    } catch { /* noop */ }
  }

  private broadcastHwPresence(online: boolean, extra?: Record<string, unknown>): void {
    try {
      (globalThis as any).__bundeckWs?.broadcast?.(
        online ? 'device.online' : 'device.offline',
        { deviceId: this.deviceId, online, ...(extra ?? {}) },
        'devices',
      );
    } catch { /* best-effort: la UI refresca por polling de status */ }
  }

  /**
   * Watchdog de presencia USB (KVM / desenchufado / re-enumerado):
   * - Sin handle: intenta conectar (KVM de vuelta) y devuelve true si abre.
   * - Con handle pero sin dispositivos listados, o con path distinto al
   *   conectado (Windows re-enumera el HID con otro path al volver del KVM):
   *   cierra el handle muerto, reabre y repinta (connect ya aplica la
   *   asignación del perfil actual).
   * - Con handle y mismo path presente pero con HID muerto (writes fallando):
   *   reabre una vez para no quedarse en cooldown eterno sobre un handle
   *   inválido con el mismo path.
   * Nunca lanza: devuelve true si queda conectado, false si no hay HW.
   */
  async checkHwPresenceAndReconnect(): Promise<boolean> {
    try {
      if (!this.streamDeck) {
        // Secundarias/virtual: sin handle no auto-conectan (la primaria
        // manda en la enumeración; el registro repone el resto por path).
        if (this.deckKind === 'virtual' || this.deviceId !== 'streamdeck-local') {
          return this.isConnected();
        }
        const ok = await this.tryReconnectIfNeeded();
        if (ok) this.broadcastHwPresence(true, { via: 'watchdog' });
        return ok;
      }
      let devs: any[] = [];
      try {
        devs = await this.listDevices();
      } catch {
        return true; // fallo transitorio del listado: conservar el handle
      }
      if (!devs || devs.length === 0) {
        // KVM cambió al otro PC (o cable suelto): el handle queda muerto.
        console.warn('⚠️ StreamDeck ausente en el listado USB (KVM/cable?): cerrando handle muerto…');
        const gonePath = this.connectedDevice;
        try {
          await this.disconnect();
        } catch { /* noop */ }
        this.broadcastHwPresence(false, { via: 'watchdog', gonePath });
        return false;
      }
      const paths = new Set(devs.map((d: any) => d?.path).filter((p: any) => !!p));
      if (this.connectedDevice && !paths.has(this.connectedDevice)) {
        // Secundaria multi-deck (item 234): si SU path desaparece, su
        // deck se fue — jamás robar el primer path enumerado (podría ser
        // la primaria u otro deck). Reconecta el manager al re-enumerar.
        if (this.deviceId !== 'streamdeck-local') {
          console.warn(`⚠️ StreamDeck secundario ${this.deviceId} ausente en el listado USB: cerrando handle…`);
          const gonePath = this.connectedDevice;
          try { await this.disconnect(); } catch { /* noop */ }
          this.broadcastHwPresence(false, { via: 'watchdog-secondary-gone', gonePath });
          return false;
        }
        // El deck volvió pero con otro path USB: reabrir sobre el primero.
        console.log(`🔌 StreamDeck path ${this.connectedDevice} ya no existe; reconectando a ${devs[0]?.path ?? '(auto)'}…`);
        try {
          await this.disconnect();
        } catch { /* noop */ }
        const ok = await this.connect(devs[0]?.path);
        if (ok) this.broadcastHwPresence(true, { via: 'watchdog-repath' });
        return ok;
      }
      // Mismo path presente pero el HID no responde (típico tras el KVM si
      // Windows recicla el path): reabrir una vez en vez de reintentar sobre
      // el handle muerto en cada cooldown.
      if (this.hidFailCount >= 2 && Date.now() < this.hidCooldownUntil) {
        console.warn(`⚠️ StreamDeck HID muerto con path presente (${this.hidFailCount} fallos): reabriendo…`);
        const target: string | undefined = this.connectedDevice ?? devs[0]?.path;
        try {
          await this.disconnect();
        } catch { /* noop */ }
        const ok = await this.connect(target);
        if (ok) this.broadcastHwPresence(true, { via: 'watchdog-hid' });
        return ok;
      }
      return true;
    } catch (e) {
      console.warn('⚠️ StreamDeck checkHwPresenceAndReconnect falló:', e instanceof Error ? e.message : e);
      return this.isConnected();
    }
  }

  /**
   * Reintento condicional para el loop de autostart y POST /connect:
   * si ya hay conexión devuelve true sin tocar el HID; si no, fuerza
   * load real del binding (resetea el caché) y hace un connect() completo
   * (list ligero → open solo si hay dispositivos). Nunca lanza.
   */
  async tryReconnectIfNeeded(): Promise<boolean> {
    try {
      if (this.isConnected()) return true;
      return await this.connect();
    } catch (e) {
      console.warn('⚠️ StreamDeck tryReconnectIfNeeded falló:', e instanceof Error ? e.message : e);
      return false;
    }
  }

  // ---- Detección de pressType (short/long/double/touch-start/touch-end) ----
  //
  // El daemon ejecuta cada pressType como flujo (acciones + reglas `when`).
  // Sin UI abierta esto sustituye al motor cliente (useKeyEngine): la
  // semántica vive en `flow/migrate.ts` y la ejecuta POST /buttons/press.
  // El temporizado down/up → short/long/double vive en el PressTracker
  // compartido (`flow/press-tracker.ts`), reutilizado por el keypad-manager.

  /** Tracker perezoso (el umbral long se relee de settings en cada down). */
  private pressTracker: PressTracker<number> | null = null;

  private getPressTracker(): PressTracker<number> {
    if (!this.pressTracker) {
      this.pressTracker = new PressTracker<number>(
        (key, type) => {
          void this.handleButtonPress(key, type);
        },
        (key) => {
          try {
            const target = this.resolvePressTarget(key);
            return !!target && buttonHasTrigger(target.button.data, 'double');
          } catch {
            return false;
          }
        },
      );
    }
    return this.pressTracker;
  }

  private getLongPressMs(): number {
    try {
      const db = new DatabaseService();
      const raw = db.getSetting('input.longpress_ms') ?? db.getSetting('hardware.longpress_ms');
      const n = raw ? parseInt(raw, 10) : NaN;
      if (Number.isFinite(n) && n >= 150 && n <= 3000) return n;
    } catch { /* umbral por defecto */ }
    return 500;
  }

  private async handleKeyDown(keyIndex: number): Promise<void> {
    await this.noteHwActivity();
    // touch-start: solo si la tecla tiene reglas para ello (evita POSTs inútiles).
    let target: { button: any; page: any; profile: any } | null = null;
    try {
      target = this.resolvePressTarget(keyIndex);
      if (target && buttonHasTrigger(target.button.data, 'touch-start')) {
        void this.postPress(target, 'touch-start');
      }
    } catch { /* mejor esfuerzo */ }
    // Feedback inmediato en el HW físico (solo Stream Deck: móvil/remoto ya
    // tienen su spinner): check-check sobre #2B5A3A durante unos ms antes de
    // que el aspecto condicional programado vuelva a pintar la tecla. Solo
    // si la tecla tiene algo ejecutable (una tecla vacía no finge trabajo).
    try {
      const t = target ?? this.resolvePressTarget(keyIndex);
      if (
        t && (
          buttonHasTrigger(t.button.data, 'short') ||
          buttonHasTrigger(t.button.data, 'long') ||
          buttonHasTrigger(t.button.data, 'double') ||
          buttonHasTrigger(t.button.data, 'triple') ||
          buttonHasTrigger(t.button.data, 'touch-start') ||
          buttonHasTrigger(t.button.data, 'touch-end')
        )
      ) {
        void this.triggerPressFeedback(keyIndex);
      }
    } catch { /* mejor esfuerzo */ }
    // Temporizado compartido (cancela un short pendiente y arma el long).
    const tracker = this.getPressTracker();
    tracker.longMs = this.getLongPressMs();
    tracker.down(keyIndex);
  }

  private async handleKeyUp(keyIndex: number): Promise<void> {
    void this.noteHwActivity();
    // touch-end (best-effort, solo con reglas; también tras un long).
    try {
      const target = this.resolvePressTarget(keyIndex);
      if (target && buttonHasTrigger(target.button.data, 'touch-end')) {
        void this.postPress(target, 'touch-end');
      }
    } catch { /* mejor esfuerzo */ }
    try {
      this.getPressTracker().up(keyIndex);
    } catch (error) {
      console.error(`❌ Error handling StreamDeck button release ${keyIndex}:`, error);
    }
  }

  // ---- Diales/encoders (item 232): pulsación completa + rotación ----
  //
  // Espacio de índices SEPARADO del de botones: un encoder 0 jamás es la
  // tecla 0. La pulsación usa su propio PressTracker (con triple, vía
  // `hasTriple`) y la rotación ejecuta UNA vez por report con el total
  // de ticks. Sin config o sin flujo para el gesto: no-op silencioso.

  /** Tracker perezoso de pulsación de encoder (mismos umbrales de settings). */
  private encoderPressTracker: PressTracker<number> | null = null;
  /** Encoders con el dial físicamente pulsado ahora (contexto `pressed`). */
  private encoderPressed = new Set<number>();

  private getEncoderPressTracker(): PressTracker<number> {
    if (!this.encoderPressTracker) {
      this.encoderPressTracker = new PressTracker<number>(
        (key, type) => {
          void this.handleEncoderPress(key, type);
        },
        (key) => {
          try {
            const target = this.resolveEncoderTarget(key);
            return !!target && (
              encoderHasTrigger(target.encoder.data, { push: 'double' }) ||
              encoderHasTrigger(target.encoder.data, { push: 'triple' })
            );
          } catch {
            return false;
          }
        },
        {
          hasTriple: (key) => {
            try {
              const target = this.resolveEncoderTarget(key);
              return !!target && encoderHasTrigger(target.encoder.data, { push: 'triple' });
            } catch {
              return false;
            }
          },
        },
      );
    }
    return this.encoderPressTracker;
  }

  private async handleEncoderDown(encoderIndex: number): Promise<void> {
    this.encoderPressed.add(encoderIndex);
    // El tracker se arma ANTES de despertar la pantalla (un repintado de
    // wake puede tardar): el instante físico de la pulsación manda.
    const tracker = this.getEncoderPressTracker();
    tracker.longMs = this.getLongPressMs();
    tracker.down(encoderIndex);
    try { void this.noteHwActivity(); } catch { /* mejor esfuerzo */ }
  }

  private async handleEncoderUp(encoderIndex: number): Promise<void> {
    // El dial ya no está pulsado cuando el tracker resuelve short/double/
    // triple (se ejecuta tras soltar); el long, en cambio, dispara con el
    // dial aún pulsado. Por eso el borrado va ANTES de tracker.up().
    this.encoderPressed.delete(encoderIndex);
    try {
      this.getEncoderPressTracker().up(encoderIndex);
    } catch (error) {
      console.error(`❌ Error handling StreamDeck encoder release ${encoderIndex}:`, error);
    }
  }

  /** Pulsación de encoder resuelta (short/long/double/triple). */
  private async handleEncoderPress(encoderIndex: number, pressType: PressOutcome): Promise<void> {
    try {
      const target = this.resolveEncoderTarget(encoderIndex);
      if (!target) return;
      if (!encoderHasTrigger(target.encoder.data, { push: pressType })) return;
      this.notifyResolvedPress({ control: 'encoder', index: encoderIndex, trigger: 'push', pressType, ticks: 0 });
      await this.postEncoderTrigger(target, 'push', {
        ticks: 0,
        pressed: this.encoderPressed.has(encoderIndex),
        pressType,
      });
    } catch (error) {
      console.error(`❌ Error handling StreamDeck encoder press ${encoderIndex} (${pressType}):`, error);
    }
  }

  /** Rotación discreta: una ejecución por report, ticks con signo en contexto. */
  private async handleEncoderRotate(encoderIndex: number, amount: unknown): Promise<void> {
    const ticks = typeof amount === 'number' ? amount : Number(amount);
    if (!Number.isFinite(ticks) || ticks === 0) return;
    if (!this.encoderIndexInRange(encoderIndex)) {
      this.logEncoderOutOfRange(encoderIndex, 'rotate');
      return;
    }
    try {
      const trigger = ticks > 0 ? 'cw' : 'ccw';
      const target = this.resolveEncoderTarget(encoderIndex);
      if (!target) return;
      if (!encoderHasTrigger(target.encoder.data, trigger)) return;
      this.notifyResolvedPress({ control: 'encoder', index: encoderIndex, trigger, ticks });
      await this.postEncoderTrigger(target, trigger, {
        ticks,
        pressed: this.encoderPressed.has(encoderIndex),
      });
    } catch (error) {
      console.error(`❌ Error handling StreamDeck encoder rotate ${encoderIndex}:`, error);
    }
  }

  // ---- Tira táctil por segmentos (item 233, Fase 3) ----
  //
  // Cada encoder posee su segmento de 200×100 de la ventana LCD única
  // del modelo (+: 800×100/4; +XL: 1200×100/6, verificado en
  // `DEVICE_MODEL_INFO` 7.9: control `lcd-segment` con `pixelSize` y
  // `drawRegions:true`). Los eventos lcd* traen ese control completo
  // + la posición en píxeles de la ventana: el segmento se resuelve
  // por x (nunca hay un control por segmento en la lib). Modelos sin
  // tira (Studio sin lcd, Galleon con pantalla 720×384, Neo con
  // infobar 248×58 y 0 encoders): `getStripGeometry()` devuelve null
  // y ni se pinta ni se ejecuta nada.

  /** Posición de tira normalizada {x,y} (acepta objeto o [x,y]). */
  private normalizeStripPosition(p: unknown): { x: number; y: number } | null {
    if (Array.isArray(p)) {
      const x = Number(p[0]);
      const y = Number(p[1]);
      return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    }
    if (!p || typeof p !== 'object') return null;
    const x = Number((p as any).x);
    const y = Number((p as any).y);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  /**
   * Geometría de la tira del deck conectado, o null si el modelo no
   * tiene tira utilizable. Manda el control lcd-segment VIVO; el
   * `controlHint` del evento solo se usa sin lista de controles.
   */
  getStripGeometry(controlHint?: any): StripGeometry | null {
    try {
      const controls = this.getControlsList();
      let lcd: any = null;
      // Manda el control VIVO del modelo conectado; el hint del evento
      // solo cubre el caso sin lista de controles (mocks parciales).
      // Así un deck sin tira jamás ejecuta/pinta por un evento ajeno.
      if (controls && controls.length > 0) {
        lcd = controls.find((c: any) => c?.type === 'lcd-segment') ?? null;
      } else if (controlHint && typeof controlHint === 'object' && controlHint.type === 'lcd-segment') {
        lcd = controlHint;
      }
      if (!lcd) return null;
      let numEnc = this.getNumEncoders();
      if (!numEnc) {
        try {
          const modelId = resolveLiveDeckModelId(this.getModelId(), this.getGridGeometry());
          numEnc = DECK_MODELS.find((m) => m.id === modelId)?.encoders ?? 0;
        } catch { numEnc = 0; }
      }
      if (!numEnc || numEnc < 1) return null;
      const pw = Number(lcd.pixelSize?.width);
      const ph = Number(lcd.pixelSize?.height);
      // Tira canónica = ventana de 100 px de alto (docs HID + / + XL).
      // Otra altura = pantalla/infobar de otro modelo (Galleon/Neo):
      // no es segmento-por-encoder: fuera de alcance, sin coste.
      if (Number.isFinite(ph) && ph > 0 && ph !== 100) return null;
      const segmentHeight = Number.isFinite(ph) && ph > 0 ? ph : 100;
      let segmentWidth = 200;
      let windowWidth = numEnc * 200;
      if (Number.isFinite(pw) && pw > 0) {
        windowWidth = Math.round(pw);
        segmentWidth = Math.floor(pw / numEnc);
        if (segmentWidth < 1) return null;
      }
      const lcdIndexRaw = Number(lcd.index ?? lcd.id ?? 0);
      return {
        lcdIndex: Number.isFinite(lcdIndexRaw) ? lcdIndexRaw : 0,
        numEncoders: numEnc,
        windowWidth,
        windowHeight: segmentHeight,
        segmentWidth,
        segmentHeight,
        drawRegions: lcd.drawRegions !== false,
      };
    } catch {
      return null;
    }
  }

  /**
   * Encoder de un segmento por la x (píxeles de ventana). Primero y
   * último segmento inclusive; x fuera de la ventana o no finita =
   * null (ignorado, log acotado por índice aparente).
   */
  resolveStripEncoderIndex(x: number, controlHint?: any): number | null {
    const geo = this.getStripGeometry(controlHint);
    if (!geo) return null;
    if (!Number.isFinite(x) || x < 0 || x >= geo.windowWidth) {
      const apparent = Number.isFinite(x) && geo.segmentWidth > 0 ? Math.floor(x / geo.segmentWidth) : -1;
      this.logEncoderOutOfRange(apparent, 'lcd');
      return null;
    }
    const idx = Math.floor(x / geo.segmentWidth);
    if (idx < 0 || idx >= geo.numEncoders) {
      this.logEncoderOutOfRange(idx, 'lcd');
      return null;
    }
    return idx;
  }

  /** Tap corto/largo de tira: ejecuta touch/longTouch del encoder del segmento UNA vez. */
  private async handleStripTouch(control: any, position: any, trigger: 'touch' | 'longTouch'): Promise<void> {
    try {
      if (control && typeof control === 'object' && typeof control.type === 'string' && control.type !== 'lcd-segment') return;
      const pos = this.normalizeStripPosition(position);
      if (!pos) return;
      const encoderIndex = this.resolveStripEncoderIndex(pos.x, control);
      if (encoderIndex === null) return;
      try { void this.noteHwActivity(); } catch { /* mejor esfuerzo */ }
      const target = this.resolveEncoderTarget(encoderIndex);
      if (!target) return;
      if (!encoderHasTrigger(target.encoder.data, trigger)) return;
      this.notifyResolvedPress({ control: 'encoder', index: encoderIndex, trigger });
      await this.postEncoderTrigger(target, trigger, { ticks: 0, pressed: false, position: pos });
    } catch (error) {
      console.error(`❌ Error handling StreamDeck strip ${trigger}:`, error);
    }
  }

  /**
   * Barrido de tira: ejecuta swipe con from/to SOLO si la lib los
   * entrega limpios (verificado en Gen2InputService 7.9). Sin
   * posiciones útiles: no-op (no se simula desde taps).
   */
  private async handleStripSwipe(control: any, from: any, to: any): Promise<void> {
    try {
      if (control && typeof control === 'object' && typeof control.type === 'string' && control.type !== 'lcd-segment') return;
      const fromPos = this.normalizeStripPosition(from);
      const toPos = this.normalizeStripPosition(to);
      if (!fromPos || !toPos) return;
      const encoderIndex = this.resolveStripEncoderIndex(fromPos.x, control);
      if (encoderIndex === null) return;
      try { void this.noteHwActivity(); } catch { /* mejor esfuerzo */ }
      const target = this.resolveEncoderTarget(encoderIndex);
      if (!target) return;
      if (!encoderHasTrigger(target.encoder.data, 'swipe')) return;
      this.notifyResolvedPress({ control: 'encoder', index: encoderIndex, trigger: 'swipe' });
      await this.postEncoderTrigger(target, 'swipe', {
        ticks: 0, pressed: false, position: fromPos, from: fromPos, to: toPos,
      });
    } catch (error) {
      console.error('❌ Error handling StreamDeck strip swipe:', error);
    }
  }

  /**
   * Contenido de un segmento: título (feedback.titleTemplate >
   * label > resumen del primer trigger asignado > `Dial N`) y valor
   * (feedback.valueVar desde las variables globales; mini-barra si
   * format percent/pct con valor 0..100). Puro: testeable sin canvas.
   */
  resolveStripSegmentContent(encoderData: any, encoderIndex: number, env: Env, geo?: StripGeometry): StripSegmentContent {
    const effEnv: Env = env ?? getDaemonDisplayEnv();
    const interp = (raw: unknown): string => {
      const s = String(raw ?? '');
      if (!s || !s.includes('{{')) return s;
      try { return renderTemplate(s, (name) => (effEnv as any)[name], effEnv); } catch { return s; }
    };
    const data = encoderData && typeof encoderData === 'object' ? encoderData : {};
    const feedback = data.feedback && typeof data.feedback === 'object' ? data.feedback : {};

    let title = interp(feedback.titleTemplate ?? '').trim();
    if (!title) title = interp(data.label ?? '').trim();
    if (!title) {
      const triggers: any = data.triggers && typeof data.triggers === 'object' ? data.triggers : {};
      const lists: any[] = [
        triggers.cw, triggers.ccw, triggers.touch, triggers.longTouch, triggers.swipe,
        triggers.push?.short, triggers.push?.long, triggers.push?.double, triggers.push?.triple,
      ];
      for (const list of lists) {
        if (!Array.isArray(list)) continue;
        const first = list.find((a: any) => a && typeof a === 'object' && a.enabled !== false);
        if (!first) continue;
        const typeStr = String(first.type ?? '');
        const head = typeStr.includes('.') ? typeStr.slice(typeStr.indexOf('.') + 1) : typeStr;
        const word = (head || typeStr).replace(/[-_]+/g, ' ').trim();
        if (word) { title = word.charAt(0).toUpperCase() + word.slice(1); break; }
      }
    }
    if (!title) title = `Dial ${encoderIndex + 1}`;

    const rawVarName = String(feedback.valueVar ?? '').trim().replace(/^vars\./, '');
    let rawValue: any = undefined;
    if (rawVarName) {
      rawValue = (effEnv as any)[rawVarName] ?? (effEnv as any)?.vars?.[rawVarName];
    }
    const format = String(feedback.format ?? '').toLowerCase();
    const isPercent = format === 'percent' || format === 'pct';
    let percent: number | null = null;
    if (isPercent) {
      const n = Number(rawValue);
      percent = Number.isFinite(n) ? Math.min(1, Math.max(0, n / 100)) : null;
    }
    const valueText =
      rawValue === undefined || rawValue === null
        ? ''
        : typeof rawValue === 'boolean'
          ? (rawValue ? 'sí' : 'no')
          : String(rawValue);

    const w = geo?.segmentWidth ?? 200;
    const h = geo?.segmentHeight ?? 100;
    const sig = JSON.stringify([title, valueText, percent === null ? null : Math.round(percent * 1000), w, h]);
    return { title, valueText, percent, sig };
  }

  /** Env de vars del daemon con nombres de perfil/página (como el pintado de teclas). */
  private stripEnvForPage(pageId?: string | null): Env {
    try {
      if (!pageId) return getDaemonDisplayEnv();
      const db = new DatabaseService();
      const pg = db.getPage(pageId);
      const pf = pg?.profile_id ? db.getProfile(pg.profile_id) : null;
      return getDaemonDisplayEnv((pf as any)?.name ?? '', pg?.name ?? '');
    } catch {
      return getDaemonDisplayEnv();
    }
  }

  /**
   * Dibuja UN segmento (200×100) en un canvas: título arriba, valor
   * debajo y mini-barra proporcional si hay porcentaje. Devuelve el
   * canvas (el llamador lo pasa a RGB top-down).
   */
  private renderStripSegmentCanvas(canvasLib: any, content: StripSegmentContent, width: number, height: number): any {
    const canvas = canvasLib.createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#10131a';
    ctx.fillRect(0, 0, width, height);
    try {
      ctx.fillStyle = '#1a1f2b';
      ctx.fillRect(0, height - 2, width, 2);
    } catch { /* noop */ }
    const FONT_FAMILY = `Arial, "DejaVu Sans", "Liberation Sans", sans-serif`;
    const ellipsis = (text: string, maxW: number): string => {
      try {
        if (ctx.measureText(text).width <= maxW) return text;
        let t = text;
        while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
        return `${t}…`;
      } catch { return text; }
    };
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e8e9eb';
    const maxW = width - 20;
    try {
      ctx.font = `bold ${Math.max(11, Math.round(height * 0.14))}px ${FONT_FAMILY}`;
      if (content.title) ctx.fillText(ellipsis(content.title, maxW), 10, height * 0.28);
    } catch { /* noop */ }
    try {
      ctx.font = `bold ${Math.max(16, Math.round(height * 0.26))}px ${FONT_FAMILY}`;
      if (content.valueText) ctx.fillText(ellipsis(content.valueText, maxW), 10, height * 0.58);
    } catch { /* noop */ }
    if (content.percent !== null) {
      try {
        const bx = 10;
        const bw = width - 20;
        const bh = Math.max(4, Math.round(height * 0.06));
        const by = height - bh - 8;
        ctx.fillStyle = '#2d3036';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, bw, bh, bh / 2);
        else ctx.rect(bx, by, bw, bh);
        ctx.fill();
        const fw = Math.max(0, Math.min(bw, bw * content.percent));
        if (fw > 0) {
          ctx.fillStyle = '#86cba5';
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, fw, bh, Math.min(bh / 2, fw / 2));
          else ctx.rect(bx, by, fw, bh);
          ctx.fill();
        }
        ctx.fillStyle = '#e8e9eb';
      } catch { /* noop */ }
    }
    return canvas;
  }

  /** Buffer RGB top-down de UN segmento (lo que fillLcdRegion espera). */
  async generateStripSegmentImage(content: StripSegmentContent, width = 200, height = 100): Promise<Buffer> {
    const canvasLib = await getCanvas();
    if (!canvasLib) throw new Error('canvas no disponible: no se puede renderizar el segmento');
    const canvas = this.renderStripSegmentCanvas(canvasLib, content, width, height);
    return this.canvasToRGBBuffer(canvas);
  }

  /**
   * Pinta UN segmento con fillLcdRegion (o ventana completa con
   * fillLcd si la lib/modelo no soporta regiones). Cache por firma:
   * sin cambios no hay render ni write HID. Devuelve 1 si escribió.
   * +XL: la librería rota dentro del servicio LCD (verificado en
   * código 7.9: factory plus-xl `rotate:true` → `transformImageBuffer`
   * en convertFillLcdBuffer); BunDeck NO pre-rota. Pendiente de
   * verificación con hardware (coordenadas x/y de salida y de toque).
   */
  async paintStripSegment(encoderIndex: number, opts?: { force?: boolean; pageId?: string | null }): Promise<number> {
    if (!this.streamDeck) return 0;
    const geo = this.getStripGeometry();
    if (!geo) return 0;
    if (!Number.isInteger(encoderIndex) || encoderIndex < 0 || encoderIndex >= geo.numEncoders) return 0;
    if (this.isScreenOff()) return 0;
    if (Date.now() < this.hidCooldownUntil) return 0;
    this.ensureStripVarSubscription();
    const pageId = opts?.pageId ?? this.getSessionView().pageId;
    let encoder: any = null;
    try {
      if (pageId) encoder = new DatabaseService().getEncoderByIndex(pageId, encoderIndex);
    } catch { encoder = null; }
    const env = this.stripEnvForPage(pageId);
    const content = this.resolveStripSegmentContent(encoder?.data ?? {}, encoderIndex, env, geo);
    if (!opts?.force && this.paintedStripSigs.get(encoderIndex) === content.sig) {
      this.skippedSameStrip += 1;
      return 0;
    }
    const deck: any = this.streamDeck as any;
    try {
      if (geo.drawRegions && typeof deck.fillLcdRegion === 'function') {
        const tG0 = Bun.nanoseconds();
        const buf = await this.generateStripSegmentImage(content, geo.segmentWidth, geo.segmentHeight);
        this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
        const tW0 = Bun.nanoseconds();
        try {
          await deck.fillLcdRegion(geo.lcdIndex, encoderIndex * geo.segmentWidth, 0, buf, {
            format: 'rgb', width: geo.segmentWidth, height: geo.segmentHeight,
          });
        } catch (e) {
          this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
          this.noteHidFailure(e);
          return 0;
        }
        const ms = (Bun.nanoseconds() - tW0) / 1e6;
        this.noteKeyWrite(ms);
        if (ms > StreamDeckDriver.HID_SLOW_WARN_MS) {
          this.slowHidWrites += 1;
          console.warn(`⚠️ HID fillLcdRegion lento: segmento ${encoderIndex} ${ms.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
        }
        this.noteHidSuccess();
      } else if (typeof deck.fillLcd === 'function') {
        const wrote = await this.paintStripFull(pageId, geo);
        if (!wrote) return 0;
        // paintStripFull ya registró la firma de cada segmento.
        this.lastStripPaintAt.set(encoderIndex, Date.now());
        return 1;
      } else {
        return 0;
      }
    } catch {
      return 0;
    }
    this.paintedStripSigs.set(encoderIndex, content.sig);
    this.lastStripPaintAt.set(encoderIndex, Date.now());
    return 1;
  }

  /** Fallback sin regiones: compone la ventana entera y un solo fillLcd. */
  private async paintStripFull(pageId: string | null, geo: StripGeometry): Promise<boolean> {
    const deck: any = this.streamDeck as any;
    const canvasLib = await getCanvas();
    if (!canvasLib) return false;
    const db = new DatabaseService();
    const env = this.stripEnvForPage(pageId);
    const full = canvasLib.createCanvas(geo.windowWidth, geo.segmentHeight);
    const ctx = full.getContext('2d');
    const sigs: Array<{ idx: number; sig: string }> = [];
    for (let idx = 0; idx < geo.numEncoders; idx++) {
      let encoder: any = null;
      try { if (pageId) encoder = db.getEncoderByIndex(pageId, idx); } catch { encoder = null; }
      const content = this.resolveStripSegmentContent(encoder?.data ?? {}, idx, env, geo);
      sigs.push({ idx, sig: content.sig });
      const segCanvas = this.renderStripSegmentCanvas(canvasLib, content, geo.segmentWidth, geo.segmentHeight);
      try { ctx.drawImage(segCanvas, idx * geo.segmentWidth, 0); } catch { /* noop */ }
    }
    const buf = this.canvasToRGBBuffer(full);
    const tW0 = Bun.nanoseconds();
    try {
      await deck.fillLcd(geo.lcdIndex, buf, { format: 'rgb' });
    } catch (e) {
      this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
      this.noteHidFailure(e);
      return false;
    }
    const ms = (Bun.nanoseconds() - tW0) / 1e6;
    this.noteKeyWrite(ms);
    if (ms > StreamDeckDriver.HID_SLOW_WARN_MS) {
      this.slowHidWrites += 1;
      console.warn(`⚠️ HID fillLcd lento: ventana ${ms.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
    }
    this.noteHidSuccess();
    for (const s of sigs) {
      this.paintedStripSigs.set(s.idx, s.sig);
      this.lastStripPaintAt.set(s.idx, Date.now());
    }
    return true;
  }

  /** Repinta todos los segmentos (página/conexión): firma decide por segmento. */
  async paintAllStripSegments(opts?: { force?: boolean; pageId?: string | null }): Promise<number> {
    const geo = this.getStripGeometry();
    if (!geo || !this.streamDeck) return 0;
    let wrote = 0;
    for (let idx = 0; idx < geo.numEncoders; idx++) {
      try {
        wrote += await this.paintStripSegment(idx, opts);
      } catch { /* best-effort por segmento */ }
      if (Date.now() < this.hidCooldownUntil) break;
    }
    return wrote;
  }

  /**
   * Coalescing OBLIGATORIO por segmento: como mucho un repintado cada
   * `stripCoalesceMs` (~120 ms); peticiones repetidas dentro de la
   * ventana colapsan en UNA y el contenido se resuelve al disparar
   * (retiene el último valor). Justificación de coste: la latencia
   * real de repintado por tick NO es verificable en docs (Anexo PM
   * A.3/4) y cada write HID es síncrono en el driver; sin coalescer,
   * un giro rápido saturaría el bus y /health. Medición con hardware
   * pendiente: si el coste real lo permite, bajar la ventana.
   */
  requestStripPaint(encoderIndex: number): void {
    if (!this.streamDeck) return;
    if (!this.getStripGeometry()) return;
    if (this.stripPaintTimers.has(encoderIndex)) return;
    const now = Date.now();
    const last = this.lastStripPaintAt.get(encoderIndex) ?? 0;
    const wait = Math.max(0, last + this.stripCoalesceMs - now);
    const t = setTimeout(() => {
      this.stripPaintTimers.delete(encoderIndex);
      void this.fireStripPaint(encoderIndex);
    }, wait);
    try { (t as unknown as { unref?: () => void }).unref?.(); } catch { /* noop */ }
    this.stripPaintTimers.set(encoderIndex, t);
  }

  private async fireStripPaint(encoderIndex: number): Promise<void> {
    if (!this.streamDeck) return;
    // Cooldown HID: reintentar al salir en vez de perder el repintado.
    if (Date.now() < this.hidCooldownUntil) {
      const wait = Math.max(10, this.hidCooldownUntil - Date.now());
      if (!this.stripPaintTimers.has(encoderIndex)) {
        const t = setTimeout(() => {
          this.stripPaintTimers.delete(encoderIndex);
          void this.fireStripPaint(encoderIndex);
        }, wait);
        try { (t as unknown as { unref?: () => void }).unref?.(); } catch { /* noop */ }
        this.stripPaintTimers.set(encoderIndex, t);
      }
      return;
    }
    try { await this.paintStripSegment(encoderIndex); } catch { /* best-effort */ }
  }

  private clearStripPaintTimers(): void {
    for (const [, t] of this.stripPaintTimers) {
      try { clearTimeout(t); } catch { /* noop */ }
    }
    this.stripPaintTimers.clear();
  }

  /**
   * Suscripción única al VariableStore: el cambio de la variable del
   * feedback (o de una citada en titleTemplate/label) pide repintar
   * SU segmento (coalescido). Cubre también los flujos de encoder,
   * que escriben vars por el mismo store. Si el singleton cambia
   * (tests/reset), se re-suscribe en la siguiente petición.
   */
  private ensureStripVarSubscription(): void {
    try {
      const store: any = getVariableStore();
      if (store === this.stripVarStore) return;
      try { this.stripVarUnsub?.(); } catch { /* noop */ }
      this.stripVarUnsub = null;
      this.stripVarStore = store;
      if (store && typeof store.onChange === 'function') {
        this.stripVarUnsub = store.onChange((p: any) => this.onStripVarChanged(p));
      }
    } catch { /* sin store: el repintado por flujo/página sigue cubriendo */ }
  }

  private onStripVarChanged(p: any): void {
    try {
      if (!this.streamDeck) return;
      const name = typeof p?.name === 'string' ? p.name : '';
      if (!name) return;
      const pageId = this.getSessionView().pageId;
      if (!pageId) return;
      const encoders = new DatabaseService().getEncodersByPage(pageId);
      for (const enc of encoders) {
        const data: any = enc.data ?? {};
        const fb = data.feedback && typeof data.feedback === 'object' ? data.feedback : {};
        const valueVar = String(fb.valueVar ?? '').trim().replace(/^vars\./, '');
        const refsTitle = templateVarNames(String(fb.titleTemplate ?? '')).includes(name);
        const refsLabel = templateVarNames(String(data.label ?? '')).includes(name);
        if (valueVar === name || refsTitle || refsLabel) {
          this.requestStripPaint(enc.encoder_index);
        }
      }
    } catch { /* best-effort */ }
  }

  /**
   * Resuelve perfil/página de la sesión HW + encoder por índice.
   * Mismos fallbacks de sesión que `resolvePressTarget` (sesión propia →
   * global → primer perfil; página propia → primera no-carpeta), pero
   * sin buscar botón y en silencio si no hay encoder configurado.
   */
  private resolveEncoderTarget(encoderIndex: number): { encoder: any; page: any; profile: any } | null {
    const db = new DatabaseService();
    const view = this.getSessionView();
    let currentProfile = view.profileId ? db.getProfile(view.profileId) : null;
    if (!currentProfile) {
      const globalProfileId = db.getSetting('current.profile_id');
      const valid = (v: string | null) => (v && v !== 'null' && v !== '' ? v : null);
      let fallbackId = valid(globalProfileId);
      if (fallbackId && !db.getProfile(fallbackId)) fallbackId = null;
      if (!fallbackId) {
        const allProfiles = db.getProfiles();
        fallbackId = allProfiles.length > 0 ? allProfiles[0].id : null;
      }
      if (fallbackId) {
        this.sessionProfileId = fallbackId;
        db.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: fallbackId,
          page_id: this.sessionPageId,
        });
        currentProfile = db.getProfile(fallbackId);
      }
    }
    if (!currentProfile) return null;
    const allPages = db.getPagesByProfile(currentProfile.id);
    let validCurrentPage = view.pageId ? db.getPage(view.pageId) : null;
    if (!validCurrentPage || validCurrentPage.profile_id !== currentProfile.id) {
      const nonFolderPages = allPages.filter(p => p.is_folder === 0);
      const fallbackPage = nonFolderPages.length > 0 ? nonFolderPages[0] : (allPages.length > 0 ? allPages[0] : null);
      if (fallbackPage) {
        this.sessionPageId = fallbackPage.id;
        db.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: currentProfile.id,
          page_id: fallbackPage.id,
        });
        validCurrentPage = fallbackPage;
      }
    }
    if (!validCurrentPage) return null;
    const encoder = db.getEncoderByIndex(validCurrentPage.id, encoderIndex);
    if (!encoder) return null;
    return { encoder, page: validCurrentPage, profile: currentProfile };
  }

  /**
   * Ejecución canónica de dial: POST interno a /api/v1/encoders/press
   * (mismo patrón que postPress de teclas, con encoderIndex + trigger).
   * Sin log por ejecución en éxito: la ráfaga de ticks no debe inundar.
   */
  private async postEncoderTrigger(
    target: { encoder: any; page: any; profile: any },
    trigger: 'cw' | 'ccw' | 'push' | 'touch' | 'longTouch' | 'swipe',
    extra: {
      ticks: number;
      pressed: boolean;
      pressType?: PressOutcome;
      position?: { x: number; y: number };
      from?: { x: number; y: number };
      to?: { x: number; y: number };
    },
  ): Promise<void> {
    const { encoder, page, profile } = target;
    const encoderIndex = encoder.encoder_index;
    try {
      const { API_PORT } = await import('../config');
      const response = await fetch(`http://localhost:${API_PORT}/api/v1/encoders/press`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encoderId: encoder.id,
          pageId: page.id,
          encoderIndex,
          trigger,
          ...(extra.pressType ? { pressType: extra.pressType } : {}),
          context: {
            encoderId: encoder.id,
            encoderIndex,
            pageId: page.id,
            profileId: profile.id,
            ticks: extra.ticks,
            pressed: extra.pressed,
            trigger,
            ...(extra.pressType ? { pressType: extra.pressType } : {}),
            ...(extra.position ? { position: extra.position } : {}),
            ...(extra.from ? { from: extra.from } : {}),
            ...(extra.to ? { to: extra.to } : {}),
            source: this.pressSource,
            deviceId: this.deviceId,
          },
        }),
      });
      if (response.ok) {
        // El flujo pudo cambiar la variable del feedback (o el título):
        // repintado coalescido de SU segmento (firma: sin cambio, sin write).
        try { this.requestStripPaint(encoderIndex); } catch { /* noop */ }
        return;
      }
      const text = await response.text().catch(() => '');
      console.error(`❌ Encoder ${encoderIndex} (${trigger}) press failed: ${response.status} ${text}`);
    } catch (error) {
      console.error(`❌ Error posting encoder press:`, error);
    }
  }

  getConnectedDevice(): string | null {
    return this.connectedDevice;
  }

  isConnected(): boolean {
    return this.streamDeck !== null;
  }

  /**
   * Controles del deck conectado: `modelInfo.controls` (superficie
   * vigente en 7.9, `types.d.ts`) con fallback al `CONTROLS` deprecado
   * (mocks/tests y libs viejas solo exponen ese). Null sin HW/controles.
   */
  private getControlsList(): any[] | null {
    try {
      const deck: any = this.streamDeck as any;
      const fromInfo = deck?.modelInfo?.controls;
      if (Array.isArray(fromInfo) && fromInfo.length > 0) return fromInfo;
      const legacy = deck?.CONTROLS;
      if (Array.isArray(legacy) && legacy.length > 0) return legacy;
    } catch { /* sin controles */ }
    return null;
  }

  /**
   * Id de modelo REAL de la librería (`modelInfo.id`, DeviceModelId
   * 7.9: `'plus'`, `'plus-xl'`, `'original-mk2'`…), con fallback al
   * `MODEL` deprecado. Null sin HW o si la lib/mocks no lo exponen
   * (entonces manda el fallback por rejilla `guessDeckModel`).
   */
  getModelId(): string | null {
    try {
      const deck: any = this.streamDeck as any;
      const id = deck?.modelInfo?.id ?? deck?.MODEL;
      return typeof id === 'string' && id ? id : null;
    } catch {
      return null;
    }
  }

  /** Nº de encoders/diales físicos del deck conectado (0 si no hay). */
  getNumEncoders(): number {
    try {
      const controls = this.getControlsList();
      if (!controls) return 0;
      return controls.filter((c: any) => c?.type === 'encoder').length;
    } catch {
      return 0;
    }
  }

  /** Nº de segmentos LCD (tiras) físicos del deck conectado (0 si no hay). */
  getNumLcdSegments(): number {
    try {
      const controls = this.getControlsList();
      if (!controls) return 0;
      return controls.filter((c: any) => c?.type === 'lcd-segment').length;
    } catch {
      return 0;
    }
  }

  /**
   * Número de teclas del dispositivo conectado (6/15/32 según modelo).
   * Sin hardware conectado devuelve el fallback clásico de 15.
   */
  getKeyCount(): number {
    try {
      const controls = this.getControlsList();
      if (controls) {
        const n = controls.filter((c: any) => c?.type === 'button').length;
        if (Number.isInteger(n) && n > 0) return n;
      }
    } catch { /* fallback */ }
    return 15;
  }

  /**
   * Geometría (filas/columnas) del BLOQUE de botones reales: span
   * max−min+1 sobre `row`/`column` de los controles `type==='button'`.
   * El span (no max+1) es imprescindible en modelos con offsets:
   * Studio (botones en cols 1..16 tras un encoder → 16, no 17) y
   * Galleon (botones en filas 2..5 bajo tira/encoders → 4, no 6).
   * En modelos que empiezan en (0,0) coincide con el max+1 anterior.
   * Null si no hay hardware conectado.
   */
  getGridGeometry(): { cols: number; rows: number } | null {
    try {
      const controls = this.getControlsList();
      if (controls) {
        const btns = controls.filter((c: any) => c?.type === 'button');
        if (btns.length > 0) {
          const colVals = btns.map((c: any) => Number(c.column) || 0);
          const rowVals = btns.map((c: any) => Number(c.row) || 0);
          const cols = Math.max(...colVals) - Math.min(...colVals) + 1;
          const rows = Math.max(...rowVals) - Math.min(...rowVals) + 1;
          return { cols, rows };
        }
      }
    } catch { /* sin geometría */ }
    return null;
  }

  // ---- Brillo por dispositivo + dim + idle ----

  /** Id usado en las claves `devices.<id>.*`. Sin HW conectado, sesión local. */
  getDisplayDeviceId(): string {
    return this.connectedDevice ?? this.deviceId;
  }

  /** Ajustes de pantalla del dispositivo (ruta efectiva: virgen → dim/idle off). */
  getDisplaySettings(
    deviceId: string = this.getDisplayDeviceId(),
    store?: { getSetting(k: string): string | null },
  ): DeviceDisplaySettings {
    const db = store ?? new DatabaseService();
    return resolveEffectiveDisplaySettings((k) => db.getSetting(k), deviceId);
  }

  /** Recarga los ajustes efectivos del deck conectado en el tracker (tras conectar o POST). */
  refreshDisplaySettings(
    deviceId: string = this.getDisplayDeviceId(),
    store?: { getSetting(k: string): string | null },
  ): DeviceDisplaySettings {
    const s = this.getDisplaySettings(deviceId, store);
    this.idleTracker.updateSettings(s);
    return s;
  }

  /**
   * Guarda un patch parcial (`brightness`, `dimAfterSec`, `idleMinutes`,
   * `idleAction`) para un dispositivo y lo aplica en vivo si es el conectado.
   */
  async setDisplaySettings(
    patch: Record<string, unknown>,
    deviceId: string = this.getDisplayDeviceId(),
    store?: { getSetting(k: string): string | null; setSetting(k: string, v: string): void },
  ): Promise<DeviceDisplaySettings> {
    const valid = validateDisplayPatch(patch);
    const db = store ?? new DatabaseService();
    for (const [field, value] of Object.entries(valid)) {
      db.setSetting(displaySettingKey(deviceId, field as 'brightness'), String(value));
    }
    this.idleTracker.updateSettings(valid);
    // Cualquier cambio manual despierta: restaura brillo y repinta.
    if (deviceId === this.getDisplayDeviceId()) {
      this.idleTracker.noteActivity(Date.now());
      if (this.streamDeck) {
        await this.applyHwBrightness(this.idleTracker.getSettings().brightness);
        const view = this.getSessionView();
        if (view.pageId) await this.updateFromPage(view.pageId);
      }
    }
    return this.idleTracker.getSettings();
  }

  /** Atajo: fija el brillo (0-100) de un dispositivo. */
  async setBrightness(
    deviceId: string,
    brightness: number,
    store?: { getSetting(k: string): string | null; setSetting(k: string, v: string): void },
  ): Promise<DeviceDisplaySettings> {
    return this.setDisplaySettings({ brightness: normalizeBrightness(brightness) }, deviceId, store);
  }

  /** ¿Pantalla apagada por reposo? (los repintados periódicos la respetan). */
  isScreenOff(): boolean {
    const s = this.idleTracker.getSettings();
    return this.idleTracker.currentPhase() === 'idle' && s.idleAction === 'off';
  }

  /** Actividad HW: despierta de dim/idle restaurando brillo y página. */
  async noteHwActivity(): Promise<void> {
    const was = this.idleTracker.currentPhase();
    this.idleTracker.noteActivity(Date.now());
    if (was === 'active' || !this.streamDeck) return;
    await this.applyHwBrightness(this.idleTracker.getSettings().brightness);
    const view = this.getSessionView();
    if (view.pageId) await this.updateFromPage(view.pageId);
  }

  private startIdleLoop(): void {
    this.stopIdleLoop();
    this.idleTracker.noteActivity(Date.now());
    // Aplica el brillo guardado al conectar (la lib lo resetea al abrir).
    void this.applyHwBrightness(this.idleTracker.getSettings().brightness);
    this.idleTimer = setInterval(() => {
      void this.checkIdleState().catch((e) => console.error('❌ Idle check failed:', e));
    }, 5000);
    if (typeof (this.idleTimer as unknown as { unref?: () => void }).unref === 'function') {
      (this.idleTimer as unknown as { unref: () => void }).unref();
    }
  }

  private stopIdleLoop(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /**
   * Avanza dim/idle al instante `nowMs` (el bucle usa Date.now()).
   * Devuelve la fase nueva si cambió, null si sigue igual.
   */
  async checkIdleState(nowMs: number = Date.now()): Promise<'active' | 'dimmed' | 'idle' | null> {
    const changed = this.idleTracker.poll(nowMs);
    if (!changed || !this.streamDeck) return changed;
    const s = this.idleTracker.getSettings();
    if (changed === 'dimmed') {
      await this.applyHwBrightness(s.idleAction === 'clock' ? s.brightness : dimLevelFor(s.brightness));
    } else if (changed === 'idle') {
      if (s.idleAction === 'off') {
        try {
          await this.streamDeck.clearPanel();
        } catch (e) {
          console.warn('⚠️ clearPanel falló:', e instanceof Error ? e.message : e);
        }
      } else if (s.idleAction === 'dim') {
        await this.applyHwBrightness(dimLevelFor(s.brightness));
      } else {
        await this.paintClockIdle();
      }
    }
    return changed;
  }

  /** Brillo nativo (`setBrightness` existe en todos los modelos, ver core/types). */
  private async applyHwBrightness(n: number): Promise<void> {
    if (!this.streamDeck) return;
    try {
      await (this.streamDeck as StreamDeck).setBrightness(normalizeBrightness(n));
    } catch (e) {
      // Modelos/lib antiguas sin soporte: el dim se emula apagando en idle.
      console.warn('⚠️ setBrightness no soportado:', e instanceof Error ? e.message : e);
    }
  }

  /** Reposo `clock`: pinta HH:MM en todas las teclas con el render normal. */
  private async paintClockIdle(): Promise<void> {
    if (!this.streamDeck) return;
    try {
      const d = new Date();
      const label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const size = this.getIconSize();
      const keyCount = this.getKeyCount();
      const raw = { label, backgroundColor: '#000000', textColor: '#f1f5f9' };
      const env = getDaemonDisplayEnv();
      const sig = this.keyContentSig(raw, env, size);
      const tG0 = Bun.nanoseconds();
      const buf = await this.getCachedOrRender(sig, size, raw, env);
      this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
      for (let i = 0; i < keyCount; i++) {
        const tW0 = Bun.nanoseconds();
        await this.setButtonImage(i, buf);
        this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
        this.paintedKeySigs.set(i, sig);
      }
    } catch (e) {
      console.warn('⚠️ Reloj idle falló:', e instanceof Error ? e.message : e);
    }
  }

  /**
   * Firma del contenido a pintar por tecla: apariencia efectiva resuelta
   * (looks + {{vars}} + dynamicValue) + tamaño. Barata (sin canvas): el
   * diff se decide ANTES de renderizar o escribir al HID.
   */
  private keyContentSig(dataToRender: any, env: Env, size: number): string {
    try {
      return `${size}|${resolvedSignature(resolveKeyDisplay(dataToRender ?? {}, env ?? getDaemonDisplayEnv()))}`;
    } catch {
      try {
        return `${size}|${JSON.stringify(dataToRender ?? null)}`;
      } catch {
        return `${size}|unhashable`;
      }
    }
  }

  /** Render con caché por firma (evita re-renderizar iconos/fondos iguales). */
  private async getCachedOrRender(sig: string, size: number, dataToRender: any, env: Env): Promise<Buffer> {
    const key = `${size}|${sig}`;
    const hit = this.keyImageCache.get(key);
    if (hit) {
      this.keyImageCacheHits += 1;
      return hit;
    }
    const buf = await this.generateButtonImage(dataToRender, size, env);
    if (this.keyImageCache.size >= StreamDeckDriver.KEY_IMAGE_CACHE_MAX) {
      const oldest = this.keyImageCache.keys().next();
      if (!oldest.done) this.keyImageCache.delete(oldest.value);
    }
    this.keyImageCache.set(key, buf);
    return buf;
  }

  private noteKeyGen(ms: number): void {
    this.keyGenCount += 1;
    this.keyGenMsTotal += ms;
    if (ms > StreamDeckDriver.GEN_SLOW_WARN_MS) {
      this.slowGenRenders += 1;
      console.warn(`⚠️ HW gen lenta: render tecla ${ms.toFixed(0)}ms (>${StreamDeckDriver.GEN_SLOW_WARN_MS}ms)`);
    }
  }

  private noteKeyWrite(ms: number): void {
    this.keyWriteCount += 1;
    this.keyWriteMsTotal += ms;
  }

  async testStreamDeck(): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, cannot run test');
      return;
    }

    // Página previa al test (sesión HW; fallback al global si aún no hay
    // sesión): el test pinta colores planos por HID y DEBE restaurarla al
    // terminar, falle o no a mitad (try/finally).
    let restorePageId: string | null = null;
    try {
      restorePageId = this.getSessionView().pageId;
    } catch {
      restorePageId = null;
    }
    if (!restorePageId) {
      try {
        const { DatabaseService } = await import('../db');
        const raw = new DatabaseService().getSetting('current.page_id');
        restorePageId = raw && raw !== 'null' && raw !== '' ? raw : null;
      } catch {
        restorePageId = null;
      }
    }

    console.log('🧪 Running StreamDeck color test...');
    const keyCount = this.getKeyCount();
    const colors: Array<[number, number, number]> = [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
    ];
    try {
      for (const [r, g, b] of colors) {
        for (let i = 0; i < keyCount; i++) {
          await this.setButtonColor(i, r, g, b);
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 350));
      }
      console.log('✅ StreamDeck color test completed, restoring page...');
    } finally {
      // Restaurar la página original: los colores planos del test no pasan
      // por `paintedKeySigs`, así que sin invalidar el diff el repintado
      // posterior omitiría todas las teclas (firmas "sin cambios") y el deck
      // se quedaría de un solo color. Se fuerza repintado completo.
      try {
        this.paintedKeySigs.clear();
        this.paintedStripSigs.clear();
        this.lastStripPaintAt.clear();
        this.lastPaintedPageId = null;
        if (restorePageId) {
          await this.updateFromPage(restorePageId, { force: true });
        } else {
          console.warn('⚠️ StreamDeck test: sin página previa que restaurar');
        }
      } catch (error) {
        console.error('❌ Failed to restore StreamDeck after test:', error);
      }
    }
  }

  async setButtonColor(keyIndex: number, r: number, g: number, b: number): Promise<void> {
    if (!this.streamDeck) {
      console.log(`❌ StreamDeck not connected, cannot set color for button ${keyIndex}`);
      return;
    }

    console.log(`🎨 Setting button ${keyIndex} to color RGB(${r}, ${g}, ${b})`);
    
    try {
      // Try using fillKeyColor first (simpler method)
      console.log(`🔄 Trying fillKeyColor for button ${keyIndex}...`);
      const t0 = Bun.nanoseconds();
      try {
        await this.streamDeck.fillKeyColor(keyIndex, r, g, b);
      } catch (e) {
        this.noteHidFailure(e);
        throw e;
      }
      const ms = (Bun.nanoseconds() - t0) / 1e6;
      if (ms > StreamDeckDriver.HID_SLOW_WARN_MS) {
        this.slowHidWrites += 1;
        console.warn(`⚠️ HID fillKeyColor lento: tecla ${keyIndex} ${ms.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
      }
      this.noteHidSuccess();
      console.log(`✅ fillKeyColor successful for button ${keyIndex}`);
    } catch (error) {
      console.error(`❌ fillKeyColor failed for button ${keyIndex}:`, error);
      
      // Fallback to fillKeyBuffer with a simple BMP image
      try {
        console.log(`🔄 Generating BMP image for button ${keyIndex}...`);
        const bmpBuffer = this.generateBMPImage(r, g, b);
        console.log(`📸 Generated BMP buffer, size: ${bmpBuffer.length} bytes`);
        
        console.log(`🔄 Calling fillKeyBuffer for button ${keyIndex}...`);
        const t1 = Bun.nanoseconds();
        try {
          await this.streamDeck.fillKeyBuffer(keyIndex, bmpBuffer);
        } catch (e) {
          this.noteHidFailure(e);
          throw e;
        }
        const ms1 = (Bun.nanoseconds() - t1) / 1e6;
        if (ms1 > StreamDeckDriver.HID_SLOW_WARN_MS) {
          this.slowHidWrites += 1;
          console.warn(`⚠️ HID fillKeyBuffer lento: tecla ${keyIndex} ${ms1.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
        }
        this.noteHidSuccess();
        console.log(`✅ fillKeyBuffer with BMP successful for button ${keyIndex}`);
      } catch (fallbackError) {
        console.error(`❌ fillKeyBuffer with BMP also failed for button ${keyIndex}:`, fallbackError);
      }
    }
  }

  async setButtonImage(keyIndex: number, imageBuffer: Buffer): Promise<void> {
    if (this.streamDeck) {
      // RGB top-down nativo del tamaño de la tecla (generateButtonImage).
      // OJO: node-hid escribe de forma SÍNCRONA (bloquea el event loop de
      // Bun): se mide y se avisa si es lento; el fallo alimenta el backoff.
      const t0 = Bun.nanoseconds();
      try {
        await this.streamDeck.fillKeyBuffer(keyIndex, imageBuffer, { format: 'rgb' });
      } catch (e) {
        this.noteHidFailure(e);
        throw e;
      }
      const ms = (Bun.nanoseconds() - t0) / 1e6;
      if (ms > StreamDeckDriver.HID_SLOW_WARN_MS) {
        this.slowHidWrites += 1;
        console.warn(`⚠️ HID fillKeyBuffer lento: tecla ${keyIndex} ${ms.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
      }
      this.noteHidSuccess();
    }
  }

  async initializeButtons(): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, cannot initialize buttons');
      return;
    }

    console.log('🎛️ Initializing all StreamDeck buttons...');
    const keyCount = this.getKeyCount();

    try {
      // Poner todas las teclas en rojo inicialmente (color de test)
      for (let i = 0; i < keyCount; i++) {
        console.log(`🔄 Initializing button ${i} to RED...`);
        await this.setButtonColor(i, 255, 0, 0);
        console.log(`✅ Button ${i} initialized`);
      }
      console.log('🎛️ StreamDeck buttons initialized successfully');
    } catch (error) {
      console.error('❌ Error initializing StreamDeck buttons:', error);
    }
  }

  generateBMPImage(r: number, g: number, b: number): Buffer {
    const width = 72;
    const height = 72;
    
    // BMP header (simplified 24-bit BMP)
    const headerSize = 54;
    const imageSize = width * height * 3;
    const fileSize = headerSize + imageSize;
    
    const buffer = Buffer.alloc(fileSize);
    
    // BMP file header
    buffer.write('BM', 0); // Signature
    buffer.writeUInt32LE(fileSize, 2); // File size
    buffer.writeUInt32LE(0, 6); // Reserved
    buffer.writeUInt32LE(headerSize, 10); // Data offset
    
    // BMP info header
    buffer.writeUInt32LE(40, 14); // Header size
    buffer.writeInt32LE(width, 18); // Width
    buffer.writeInt32LE(height, 22); // Height
    buffer.writeUInt16LE(1, 26); // Planes
    buffer.writeUInt16LE(24, 28); // Bits per pixel
    buffer.writeUInt32LE(0, 30); // Compression
    buffer.writeUInt32LE(imageSize, 34); // Image size
    buffer.writeInt32LE(0, 38); // X pixels per meter
    buffer.writeInt32LE(0, 42); // Y pixels per meter
    buffer.writeUInt32LE(0, 46); // Colors used
    buffer.writeUInt32LE(0, 50); // Important colors
    
    // BMP pixel data (BGR format, bottom-up)
    let offset = headerSize;
    for (let y = height - 1; y >= 0; y--) {
      for (let x = 0; x < width; x++) {
        buffer[offset++] = b; // Blue
        buffer[offset++] = g; // Green
        buffer[offset++] = r; // Red
      }
      // BMP rows must be padded to 4-byte boundaries
      // For 72 pixels * 3 bytes = 216 bytes per row
      // 216 % 4 = 0, so no padding needed
    }
    
    return buffer;
  }

  /**
   * Tamaño nativo de tecla (px) del dispositivo conectado, leído del
   * `pixelSize` del primer botón LCD real (`modelInfo.controls` con
   * fallback a `CONTROLS`). Cubre todos los modelos (Mini 80,
   * Classic/MK2 72, XL 96, Plus 120, + XL 112…); sin HW, fallback 72.
   *
   * + XL (112px): la doc HID pide rotar 90° CCW, pero verificado en el
   * código instalado 7.9.0 la librería ya transforma dentro de
   * `fillKeyBuffer` (factory plus-xl: `{rotate:true, yFlip:true}` →
   * `JpegButtonLcdImagePacker` → `transformImageBuffer` rota al
   * empaquetar el JPEG). BunDeck NO pre-rota: envía RGB top-down
   * cuadrado. La verificación con hardware sigue pendiente.
   * Studio (144×112 no cuadrado) queda fuera del pipeline cuadrado
   * actual (`min(w,h)` no cuadra con el buffer que la lib exige):
   * detección sí, pintado pendiente de soporte rectangular.
   */
  getIconSize(): number {
    try {
      const controls = this.getControlsList();
      if (controls) {
        for (const c of controls) {
          const w = Number(c?.pixelSize?.width);
          const h = Number(c?.pixelSize?.height);
          if (c?.type === 'button' && Number.isInteger(w) && w > 0 && Number.isInteger(h) && h > 0) {
            return Math.min(w, h);
          }
        }
      }
    } catch { /* fallback 72 */ }
    return 72;
  }

  /**
   * Genera la imagen de una tecla replicando StageBoard (web): fondo
   * `backgroundColor` (+ `backgroundImage` en cover), centro
   * (`dynamicValue` > `iconImage` > icono Lucide tintado > `emoji`),
   * `textTop` arriba y `textBottom`/`label` abajo (si `showTitle`).
   * Icono y texto coexisten (antes el icono solo se pintaba sin texto).
   *
   * `buttonData` puede venir en crudo (con `looks`/`{{vars}}`): se resuelve
   * con `resolveKeyDisplay`. El buffer es RGB top-down del tamaño nativo.
   */
  async generateButtonImage(buttonData: any, size?: number, env?: Env): Promise<Buffer> {
    const s = size && Number.isInteger(size) && size > 0 ? size : this.getIconSize();
    const width = s;
    const height = s;

    const canvasLib = await getCanvas();
    if (!canvasLib) throw new Error('canvas no disponible: no se puede renderizar la tecla');

    const eff = resolveKeyDisplay(buttonData ?? {}, env ?? getDaemonDisplayEnv());

    const canvas = canvasLib.createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const U = s / 72;

    // Fondo sólido (la web usa gradiente; el HW pide color plano).
    ctx.fillStyle = eff.backgroundColor || DEFAULT_KEY_BG;
    ctx.fillRect(0, 0, width, height);

    // Imagen de fondo en cover (best-effort).
    await this.tryDrawKeyImage(ctx, canvasLib, eff.backgroundImage, width, height, true);

    // Color de texto/icono.
    const fg = eff.textColor || DEFAULT_KEY_FG;
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Relieve: sombra inferior sutil (mismo efecto que la web con text-shadow).
    try {
      if ((eff as any).textRelief === true) {
        (ctx as any).shadowColor = 'rgba(0,0,0,0.65)';
        (ctx as any).shadowBlur = 0;
        (ctx as any).shadowOffsetY = Math.max(1, Math.round(1 * U));
      } else {
        (ctx as any).shadowColor = 'transparent';
        try { (ctx as any).shadowOffsetY = 0; } catch { /* noop */ }
      }
    } catch { /* canvas sin sombras */ }
    
    // Layout tipo web: textTop arriba, centro (dinámico/imagen/icono/emoji)
    // y textBottom/label abajo. Icono y texto coexisten.
    const cx = width / 2;
    const hasTop = eff.textTop.trim() !== '';
    const bottomText = eff.textBottom.trim() || eff.label.trim();
    const hasBottom = eff.showTitle && bottomText !== '';

    const topH = hasTop ? 16 * U : 5 * U;
    const botH = hasBottom ? 16 * U : 5 * U;
    const centerY = topH + (height - topH - botH) / 2;
    const maxW = width - 10 * U;

    const FONT_FAMILY = `Arial, "DejaVu Sans", "Liberation Sans", sans-serif`;
    const fitFont = (text: string, base: number, weight = ''): number => {
      let fs = base;
      try {
        ctx.font = `${weight ? weight + ' ' : ''}${fs}px ${FONT_FAMILY}`;
        while (fs > 7 * U && ctx.measureText(text).width > maxW) {
          fs -= 1;
          ctx.font = `${weight ? weight + ' ' : ''}${fs}px ${FONT_FAMILY}`;
        }
      } catch { /* medida no disponible: tamaño base */ }
      return fs;
    };
    const ellipsis = (text: string): string => {
      try {
        if (ctx.measureText(text).width <= maxW) return text;
        let t = text;
        while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
        return `${t}…`;
      } catch {
        return text;
      }
    };

    const dyn = eff.dynamicValue.trim();
    if (dyn !== '') {
      // Valor dinámico: grande y centrado (web: .bd-dyn mono).
      fitFont(dyn, dyn.length > 6 ? 16 * U : 22 * U, 'bold');
      ctx.fillText(ellipsis(dyn), cx, centerY);
    } else {
      // Centro: iconImage (contain) > icono Lucide tintado > emoji.
      const box = Math.min((hasBottom ? 34 : 42) * U, (height - topH - botH) * 0.92);
      let centerDone = false;
      if (eff.iconImage) {
        centerDone = await this.tryDrawKeyImageBox(ctx, canvasLib, eff.iconImage, cx, centerY, box);
      }
      if (!centerDone && eff.icon.trim() !== '') {
        centerDone = await this.tryDrawLucideIcon(
          ctx, canvasLib, eff.icon.replace(/Icon$/, ''), cx, centerY, box, fg,
        );
      }
      if (!centerDone && eff.emoji.trim() !== '') {
        fitFont(eff.emoji.trim(), 26 * U);
        ctx.fillText(eff.emoji.trim(), cx, centerY);
        centerDone = true;
      }
      if (!centerDone) {
        // Sin visual central: texto grande (clásico por texto).
        const t = bottomText || eff.textTop.trim();
        if (t !== '') {
          if (t.length > 8 && t.includes(' ')) {
            const parts = t.split(' ');
            const mid = Math.ceil(parts.length / 2);
            ctx.font = `${12 * U}px Arial, "DejaVu Sans", "Liberation Sans", sans-serif`;
            ctx.fillText(ellipsis(parts.slice(0, mid).join(' ')), cx, centerY - 8 * U);
            ctx.fillText(ellipsis(parts.slice(mid).join(' ')), cx, centerY + 8 * U);
          } else {
            fitFont(t, t.length > 10 ? 13 * U : t.length > 5 ? 17 * U : 22 * U);
            ctx.fillText(ellipsis(t), cx, centerY);
          }
        }
      }
    }

    // textTop arriba (web: .bd-tt).
    if (hasTop) {
      fitFont(eff.textTop.trim(), Math.max(10 * U, eff.fontSize * U * 0.85));
      ctx.fillText(ellipsis(eff.textTop.trim()), cx, topH / 2 + 1 * U);
    }
    // textBottom/label abajo (web: .bd-tb/small, tono atenuado).
    if (hasBottom) {
      fitFont(bottomText, Math.max(10 * U, eff.fontSize * U * 0.8));
      const prevAlpha = ctx.globalAlpha;
      try { ctx.globalAlpha = 0.92; } catch { /* noop */ }
      ctx.fillText(ellipsis(bottomText), cx, height - botH / 2);
      try { ctx.globalAlpha = prevAlpha; } catch { /* noop */ }
    }

    // Badge/contador de modo fijo (p. ej. nº de correos sin leer):
    // píldora arriba-derecha SOBRE icono/texto, sin reemplazar el centro
    // (dynamicValue sí ocupa el centro). Admite {{vars}} (ya interpolado).
    try {
      (ctx as any).shadowColor = 'transparent';
      try { (ctx as any).shadowOffsetY = 0; } catch { /* noop */ }
    } catch { /* noop */ }
    const badge = eff.badge.trim();
    if (badge !== '') {
      try {
        const short = badge.length > 4 ? `${badge.slice(0, 3)}…` : badge;
        const fs = 12 * U;
        ctx.font = `bold ${fs}px ${FONT_FAMILY}`;
        let tw = fs * 0.9;
        try { tw = ctx.measureText(short).width; } catch { /* estimación */ }
        const padX = 5 * U;
        const bw = Math.min(width - 8 * U, tw + padX * 2);
        const bh = 17 * U;
        const bx = width - bw - 4 * U;
        const by = 4 * U;
        ctx.save();
        try {
          ctx.fillStyle = '#d43d3d';
          ctx.beginPath();
          if (typeof (ctx as any).roundRect === 'function') {
            (ctx as any).roundRect(bx, by, bw, bh, bh / 2);
          } else {
            ctx.rect(bx, by, bw, bh);
          }
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(short, bx + bw / 2, by + bh / 2 + 0.5 * U);
        } finally {
          ctx.restore();
        }
        ctx.fillStyle = fg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
      } catch { /* best-effort: el badge nunca rompe el render */ }
    }

    // Buffer RGB top-down nativo (lo que fillKeyBuffer espera por defecto).
    return this.canvasToRGBBuffer(canvas);
  }

  /**
   * Dibuja un icono Lucide centrado en (cx, cy) dentro de un cuadrado `box`,
   * tintado con `color` (= textColor, como la web vía currentColor).
   * Usa el `Path2D` de @napi-rs/canvas: el global no existe en Bun y era
   * la causa de que ningún icono llegase al StreamDeck.
   */
  private async tryDrawLucideIcon(
    ctx: any, canvasLib: any, iconName: string, cx: number, cy: number, box: number, color: string,
  ): Promise<boolean> {
    try {
      // Normalizar nombre: ArrowBigDown -> ArrowBigDown, arrow-big-down -> ArrowBigDown
      // Lucide usa PascalCase en el paquete 'lucide'. Además se acepta el
      // prefijo de alias `Lucide*` que muestra el selector web
      // (`LucideActivity` -> `Activity`): en el HW no existe como tal.
      const normalized = iconName.replace(/-/g, '').replace(/^./, (c: string) => c.toUpperCase());
      const stripLucide = (s: string) => s.replace(/^Lucide(?=[A-Z])/, '');
      // También probar con el nombre tal cual
      const candidates = [iconName, normalized, iconName.replace(/Icon$/, ''), normalized.replace(/Icon$/, ''), stripLucide(iconName), stripLucide(normalized)];
      
      let iconData: any = null;
      let foundName = '';
      for (const cand of candidates) {
        try {
          const mod: any = await getLucideModule();
          if (mod[cand]) {
            iconData = mod[cand];
            foundName = cand;
            break;
          }
          // Probar kebab-case a PascalCase
          const pascal = cand.split('-').map((p: string) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
          if (mod[pascal]) {
            iconData = mod[pascal];
            foundName = pascal;
            break;
          }
        } catch {}
      }
      
      if (!iconData || !Array.isArray(iconData) || iconData.length === 0) {
        // Lucide eliminó las marcas (YouTube/Twitch/GitHub…): probar con
        // simple-icons (`si:<slug>` o el nombre heredado) y con MDI
        // (`mdi:<kebab>`). Sin esto el HW caía al fallback de texto
        // mientras la web sí mostraba el logo.
        return await this.tryDrawSimpleIcon(ctx, canvasLib, iconName, cx, cy, box, color);
      }

      // iconData es array de [tag, attrs] como [["path", {d: "..."}]]
      // Dibujar centrado en (cx, cy) dentro del cuadrado `box` (viewBox 24).
      const scale = box / 24;
      const offsetX = cx - (24 * scale) / 2;
      const offsetY = cy - (24 * scale) / 2;

      const P2D = (canvasLib as any)?.Path2D ?? (globalThis as any)?.Path2D;
      
      ctx.save();
      let ok = true;
      ctx.translate(offsetX, offsetY);
        ctx.scale(scale, scale);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (const [tag, attrs] of iconData) {
          if (tag === 'path' && attrs.d) {
            if (!P2D) { ok = false; break; }
            try {
              const path = new P2D(attrs.d);
              if (attrs.fill && attrs.fill !== 'none') {
                ctx.fill(path);
              } else {
                ctx.stroke(path);
              }
            } catch {
              ok = false;
              break;
            }
          } else if (tag === 'circle' && attrs.cx) {
          ctx.beginPath();
          ctx.arc(Number(attrs.cx), Number(attrs.cy), Number(attrs.r), 0, Math.PI * 2);
          if (attrs.fill && attrs.fill !== 'none') ctx.fill();
          else ctx.stroke();
        } else if (tag === 'rect' && attrs.x !== undefined) {
          if (attrs.fill && attrs.fill !== 'none') {
            ctx.fillRect(Number(attrs.x), Number(attrs.y), Number(attrs.width), Number(attrs.height));
          } else {
            ctx.strokeRect(Number(attrs.x), Number(attrs.y), Number(attrs.width), Number(attrs.height));
          }
        } else if (tag === 'line') {
          ctx.beginPath();
          ctx.moveTo(Number(attrs.x1), Number(attrs.y1));
          ctx.lineTo(Number(attrs.x2), Number(attrs.y2));
          ctx.stroke();
        } else if (tag === 'polyline' && attrs.points) {
          const points = attrs.points.split(' ').map((p: string) => p.split(',').map(Number));
          ctx.beginPath();
          points.forEach(([x, y]: number[], i: number) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
          ctx.stroke();
        } else if (tag === 'polygon' && attrs.points) {
          const points = attrs.points.split(' ').map((p: string) => p.split(',').map(Number));
          ctx.beginPath();
          points.forEach(([x, y]: number[], i: number) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
          ctx.closePath();
          if (attrs.fill && attrs.fill !== 'none') ctx.fill();
          else ctx.stroke();
        }
      }
      ctx.restore();
      return ok;
    } catch (e) {
      // console.error('Failed to draw lucide icon', iconName, e);
      try { ctx.restore(); } catch { /* noop */ }
      return false;
    }
  }

  /**
   * Dibuja un icono de marca simple-icons centrado en (cx, cy) dentro de un
   * cuadrado `box`, tintado con `color`. Los glifos de simple-icons son
   * sólidos (una sola ruta con relleno), al contrario que los trazos Lucide.
   * Si no es una marca, cae a MDI (`mdi:<kebab>`, misma técnica de relleno).
   */
  private async tryDrawSimpleIcon(
    ctx: any, canvasLib: any, iconName: string, cx: number, cy: number, box: number, color: string,
  ): Promise<boolean> {
    try {
      const path = await getSimpleIconPath(iconName);
      if (!path) return await this.tryDrawMdiIcon(ctx, canvasLib, iconName, cx, cy, box, color);
      const P2D = (canvasLib as any)?.Path2D ?? (globalThis as any)?.Path2D;
      if (!P2D) return false;
      const scale = box / 24;
      ctx.save();
      try {
        ctx.translate(cx - (24 * scale) / 2, cy - (24 * scale) / 2);
        ctx.scale(scale, scale);
        ctx.fillStyle = color;
        ctx.fill(new P2D(path));
      } finally {
        ctx.restore();
      }
      return true;
    } catch {
      try { ctx.restore(); } catch { /* noop */ }
      return false;
    }
  }

  /**
   * Dibuja un icono Material (`mdi:<kebab>`, pestaña «Material») centrado en
   * (cx, cy) dentro de un cuadrado `box`, tintado con `color`. Los glifos de
   * MDI son sólidos (una sola ruta con relleno 24×24), como los de
   * simple-icons.
   */
  private async tryDrawMdiIcon(
    ctx: any, canvasLib: any, iconName: string, cx: number, cy: number, box: number, color: string,
  ): Promise<boolean> {
    try {
      const path = await getMdiIconPath(iconName);
      if (!path) return false;
      const P2D = (canvasLib as any)?.Path2D ?? (globalThis as any)?.Path2D;
      if (!P2D) return false;
      const scale = box / 24;
      ctx.save();
      try {
        ctx.translate(cx - (24 * scale) / 2, cy - (24 * scale) / 2);
        ctx.scale(scale, scale);
        ctx.fillStyle = color;
        ctx.fill(new P2D(path));
      } finally {
        ctx.restore();
      }
      return true;
    } catch {
      try { ctx.restore(); } catch { /* noop */ }
      return false;
    }
  }

  /**
   * Dibuja `iconImage` contenida (fit) y centrada en (cx, cy) dentro de un
   * cuadrado `box` (web: `.bd-kimg` 40px con cover y radio). Devuelve false
   * si no se pudo cargar: el llamador prueba con icono/emoji/texto.
   */
  private async tryDrawKeyImageBox(
    ctx: any,
    canvasLib: any,
    rel: unknown,
    cx: number,
    cy: number,
    box: number,
  ): Promise<boolean> {
    try {
      if (typeof rel !== 'string' || !rel) return false;
      const name = rel.split('?')[0].replace(/^\/assets\//, '');
      if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) return false;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) return false;
      const { getDataDir } = await import('../paths');
      const { default: path } = await import('path');
      const file = Bun.file(path.join(getDataDir(), 'assets', name));
      if (!(await file.exists())) return false;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!bytes.byteLength) return false;
      const loader = (canvasLib as any)?.loadImage;
      if (typeof loader !== 'function') return false;
      const img: any = await loader(bytes);
      const iw = Number(img?.width) || 0;
      const ih = Number(img?.height) || 0;
      if (!iw || !ih) return false;
      const s = Math.min(box / iw, box / ih);
      const dw = Math.max(1, iw * s);
      const dh = Math.max(1, ih * s);
      const x = cx - dw / 2;
      const y = cy - dh / 2;
      ctx.save();
      try {
        if (typeof (ctx as any).roundRect === 'function') {
          const r = Math.min(8 * (box / 40), dw / 2, dh / 2);
          ctx.beginPath();
          (ctx as any).roundRect(x, y, dw, dh, r);
          ctx.clip();
        }
        ctx.drawImage(img, x, y, dw, dh);
      } finally {
        ctx.restore();
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Dibuja la imagen personalizada de la tecla (`iconImage`/`backgroundImage`,
   * URLs `/assets/<fichero>`) con recorte «cover» a 72x72.
   * Best-effort: GIF → primer frame; si no se puede cargar, no dibuja nada
   * y el llamador sigue con color + texto/icono.
   */
  private async tryDrawKeyImage(
    ctx: any,
    canvasLib: any,
    rel: unknown,
    width: number,
    height: number,
    cover: boolean
  ): Promise<boolean> {
    try {
      if (typeof rel !== 'string' || !rel) return false;
      const name = rel.split('?')[0].replace(/^\/assets\//, '');
      if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) return false;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) return false;
      const { getDataDir } = await import('../paths');
      const { default: path } = await import('path');
      const file = Bun.file(path.join(getDataDir(), 'assets', name));
      if (!(await file.exists())) return false;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!bytes.byteLength) return false;
      const loader = (canvasLib as any)?.loadImage;
      if (typeof loader !== 'function') return false;
      const img: any = await loader(bytes);
      const iw = Number(img?.width) || 0;
      const ih = Number(img?.height) || 0;
      if (!iw || !ih) return false;
      if (cover) {
        const s = Math.max(width / iw, height / ih);
        const dw = iw * s;
        const dh = ih * s;
        ctx.drawImage(img, (width - dw) / 2, (height - dh) / 2, dw, dh);
      } else {
        ctx.drawImage(img, 0, 0, width, height);
      }
      return true;
    } catch {
      return false;
    }
  }

  // Resolver valor dinámico con métricas ya obtenidas (un solo fetch por
  // repintado). Mantiene la firma antigua delegando en la versión con caché.
  private dynamicValueFromMetrics(button: any, metrics: any): string | null {
    try {
      const action = button.data?.actions?.find((a: any) => a.type?.includes('pc-vitals'));
      if (!action) return null;
      const { component = 'cpu', metric = 'usage' } = action.parameters || {};
      const type: string = action.type ?? '';
      if (!metrics) return null;
      // Acciones dedicadas nuevas (sin component/metric): mapear al endpoint.
      if (type.endsWith('cpu-temp')) {
        const v = metrics.cpu?.temperature;
        return v == null || isNaN(v) ? null : `${Math.round(v * 10) / 10}°C`;
      }
      if (type.endsWith('gpu-usage')) {
        const v = metrics.gpu?.usage;
        return v == null || isNaN(v) ? null : `${Math.round(v * 10) / 10}%`;
      }
      if (type.endsWith('gpu-temp')) {
        const v = metrics.gpu?.temperature;
        return v == null || isNaN(v) ? null : `${Math.round(v * 10) / 10}°C`;
      }
      if (type.endsWith('fan-speed')) {
        const v = metrics.fans?.[0]?.value;
        return v == null || isNaN(v) ? null : `${Math.round(v)} RPM`;
      }
      let value: number | null = null;
      let unit = '';
      if (component === 'cpu' && metric === 'usage') { value = metrics.cpu?.usage; unit = '%'; }
      else if (component === 'cpu' && metric === 'temperature') { value = metrics.cpu?.temperature; unit = '°C'; }
      else if (component === 'ram' && metric === 'usage') { value = metrics.ram?.usage; unit = '%'; }
      else if (component === 'gpu' && metric === 'usage') { value = metrics.gpu?.usage; unit = '%'; }
      else if (component === 'gpu' && metric === 'temperature') { value = metrics.gpu?.temperature; unit = '°C'; }
      if (value == null || isNaN(value)) return null;
      const rounded = Math.round(value * 10) / 10;
      return `${rounded}${unit}`;
    } catch {
      return null;
    }
  }

  private async fetchSystemMetricsOnce(hasDynamic: boolean): Promise<any | null> {
    if (!hasDynamic) return null;
    try {
      const { API_PORT } = await import('../config');
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4000);
      try {
        const res = await fetch(`http://localhost:${API_PORT}/api/v1/system/metrics`, { signal: ctrl.signal });
        if (!res.ok) return null;
        return await res.json();
      } finally {
        clearTimeout(t);
      }
    } catch {
      return null;
    }
  }

  // Resolver valor dinámico para botones con pc-vitals u otros plugins dinámicos
  private async resolveDynamicValue(button: any): Promise<string | null> {
    try {
      const action = button.data?.actions?.find((a: any) => a.type?.includes('pc-vitals'));
      if (!action) return null;
      const metrics = await this.fetchSystemMetricsOnce(true);
      return this.dynamicValueFromMetrics(button, metrics);
    } catch {
      return null;
    }
  }

  private dynamicIntervals = new Map<number, ReturnType<typeof setInterval>>();
  private liveInterval: ReturnType<typeof setInterval> | null = null;
  private liveSigs = new Map<number, string>();
  private liveRaws = new Map<number, any>();

  // Repintado diferido y coalescado: los endpoints de botones llaman a esto
  // en vez de `await updateFromPage()` para no bloquear la respuesta HTTP.
  // Múltiples cambios seguidos (vaciar + mover + editar) colapsan en un solo
  // repintado, y si ya hay uno en vuelo se encola otro al terminar.
  private pendingSchedule: { pageId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  private updateInFlight = false;
  private queuedPageId: string | null = null;

  // ---- Anti-bloqueo del event loop (repaints HID) ----
  //
  // Diagnóstico medido: `GET /health` (handler trivial) tardaba 0.5–2.7 s a
  // rachas porque el loop estaba ocupado en escrituras HID síncronas
  // (node-hid bloquea el hilo de Bun) multiplicadas por ráfagas de repintados
  // (cada `hello` del WS repintaba la página completa). Las escrituras en sí
  // no se pueden hacer async (la lib es síncrona), así que el fix es:
  //  1. medir cada write y avisar si es lento (>50 ms),
  //  2. no reintentar en caliente si el device falla (backoff + cooldown),
  //  3. no repintar lo ya pintado (skip-if-same en la vía hello/asignación),
  //  4. abortar el repintado tras 2 fallos HID seguidos (no 15 timeouts).
  private static readonly HID_SLOW_WARN_MS = 50;
  private static readonly REPAINT_SLOW_WARN_MS = 500;
  /** Render de UNA tecla >50 ms también se avisa (separado del write HID). */
  private static readonly GEN_SLOW_WARN_MS = 50;
  /** Caché de imágenes renderizadas por firma de contenido (evita re-render). */
  private static readonly KEY_IMAGE_CACHE_MAX = 64;
  private static readonly HID_COOLDOWN_BASE_MS = 2000;
  private static readonly HID_COOLDOWN_MAX_MS = 30000;
  private hidFailCount = 0;
  private hidCooldownUntil = 0;
  private cooldownRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Última página pintada OK en ESTA conexión (null = aún sin pintar). */
  private lastPaintedPageId: string | null = null;
  /**
   * Diff por tecla: firma del contenido pintado por posición en ESTA
   * conexión. Si la firma coincide se omite render + write HID. Cambio de
   * página distinto → se vacía (repintado completo). Conexión nueva →
   * se vacía (la pantalla física está sin pintar).
   */
  private paintedKeySigs = new Map<number, string>();
  /** Imágenes renderizadas por firma (size|sig → RGB top-down). */
  private keyImageCache = new Map<string, Buffer>();
  /**
   * Tira táctil (item 233): firmas pintadas por segmento (sin cambio =
   * sin write HID), último pintado por segmento (coalescing ~120 ms)
   * y timers pendientes por segmento. Contadores de coste REUSAN los
   * de teclas (keyGen/keyWrite/slowHidWrites), sin telemetría nueva.
   */
  private paintedStripSigs = new Map<number, string>();
  private lastStripPaintAt = new Map<number, number>();
  private stripPaintTimers = new Map<number, ReturnType<typeof setTimeout>>();
  stripCoalesceMs = 120;
  private skippedSameStrip = 0;
  private stripVarStore: any = null;
  private stripVarUnsub: (() => void) | null = null;
  private repaintStarts: number[] = [];
  private totalRepaints = 0;
  private skippedSamePage = 0;
  private skippedCooldown = 0;
  private slowHidWrites = 0;
  /** Diff por tecla + medición gen vs write (ver resumen). */
  private skippedSameKey = 0;
  private keyGenMsTotal = 0;
  private keyWriteMsTotal = 0;
  private keyGenCount = 0;
  private keyWriteCount = 0;
  private slowGenRenders = 0;
  private keyImageCacheHits = 0;

  /** Contadores para diagnóstico (log de comprobación, ver resumen). */
  getRepaintStats(): {
    totalRepaints: number;
    repaintsLastMinute: number;
    lastPaintedPageId: string | null;
    hidFailCount: number;
    coolingDown: boolean;
    skippedSamePage: number;
    skippedCooldown: number;
    slowHidWrites: number;
    skippedSameKey: number;
    keyGenMsTotal: number;
    keyWriteMsTotal: number;
    keyGenCount: number;
    keyWriteCount: number;
    slowGenRenders: number;
    keyImageCacheHits: number;
    keyImageCacheSize: number;
  } {
    const now = Date.now();
    this.repaintStarts = this.repaintStarts.filter((t) => now - t < 60_000);
    return {
      totalRepaints: this.totalRepaints,
      repaintsLastMinute: this.repaintStarts.length,
      lastPaintedPageId: this.lastPaintedPageId,
      hidFailCount: this.hidFailCount,
      coolingDown: now < this.hidCooldownUntil,
      skippedSamePage: this.skippedSamePage,
      skippedCooldown: this.skippedCooldown,
      slowHidWrites: this.slowHidWrites,
      skippedSameKey: this.skippedSameKey,
      keyGenMsTotal: this.keyGenMsTotal,
      keyWriteMsTotal: this.keyWriteMsTotal,
      keyGenCount: this.keyGenCount,
      keyWriteCount: this.keyWriteCount,
      slowGenRenders: this.slowGenRenders,
      keyImageCacheHits: this.keyImageCacheHits,
      keyImageCacheSize: this.keyImageCache.size,
    };
  }

  /** Solo tests: resetea pintado/cooldown/contadores sin tocar la sesión. */
  __resetHwPaintStateForTests(): void {
    this.clearPressFeedbackTimers();
    if (this.cooldownRetryTimer) {
      clearTimeout(this.cooldownRetryTimer);
      this.cooldownRetryTimer = null;
    }
    if (this.hwReconnectTimer) {
      clearTimeout(this.hwReconnectTimer);
      this.hwReconnectTimer = null;
    }
    this.hidFailCount = 0;
    this.hidCooldownUntil = 0;
    this.lastPaintedPageId = null;
    this.paintedKeySigs.clear();
    this.keyImageCache.clear();
    this.clearStripPaintTimers();
    this.paintedStripSigs.clear();
    this.lastStripPaintAt.clear();
    this.skippedSameStrip = 0;
    this.repaintStarts = [];
    this.totalRepaints = 0;
    this.skippedSamePage = 0;
    this.skippedCooldown = 0;
    this.slowHidWrites = 0;
    this.skippedSameKey = 0;
    this.keyGenMsTotal = 0;
    this.keyWriteMsTotal = 0;
    this.keyGenCount = 0;
    this.keyWriteCount = 0;
    this.slowGenRenders = 0;
    this.keyImageCacheHits = 0;
    this.updateInFlight = false;
    this.queuedPageId = null;
    if (this.pendingSchedule) {
      clearTimeout(this.pendingSchedule.timer);
      this.pendingSchedule = null;
    }
  }

  /** ¿El error es un device HID muerto (`Cannot write to hid device`, …)? */
  private isHidDeadError(e: unknown): boolean {
    const m = e instanceof Error ? e.message : String(e);
    return /cannot write to hid device|hid device|hid\b.*(write|fail|error|disconnect)|device.*(disconnected|not connected|no such device|not open)/i.test(m);
  }

  private noteHidFailure(e: unknown): void {
    this.hidFailCount += 1;
    const backoff = Math.min(
      StreamDeckDriver.HID_COOLDOWN_MAX_MS,
      StreamDeckDriver.HID_COOLDOWN_BASE_MS * 2 ** Math.min(4, this.hidFailCount - 1),
    );
    this.hidCooldownUntil = Date.now() + backoff;
    const reason = e instanceof Error ? e.message : String(e);
    console.warn(`⚠️ HID write falló (${this.hidFailCount}x, cooldown ${backoff}ms): ${reason}`);
    this.scheduleCooldownRetry();
  }

  private noteHidSuccess(): void {
    if (this.hidFailCount !== 0) this.hidFailCount = 0;
  }

  /** Reintento único al salir del cooldown, con la última página encolada. */
  private scheduleCooldownRetry(): void {
    if (this.cooldownRetryTimer) return;
    const wait = Math.max(0, this.hidCooldownUntil - Date.now());
    this.cooldownRetryTimer = setTimeout(() => {
      this.cooldownRetryTimer = null;
      const q = this.queuedPageId;
      this.queuedPageId = null;
      if (q && Date.now() >= this.hidCooldownUntil && this.streamDeck) {
        this.updateFromPage(q, { force: true }).catch((e) =>
          console.error('❌ Queued StreamDeck update failed:', e),
        );
      }
    }, wait);
    if (typeof (this.cooldownRetryTimer as unknown as { unref?: () => void }).unref === 'function') {
      (this.cooldownRetryTimer as unknown as { unref: () => void }).unref();
    }
  }

  scheduleUpdateFromPage(pageId: string, delayMs = 150): void {
    if (!pageId) return;
    if (this.pendingSchedule) clearTimeout(this.pendingSchedule.timer);
    this.pendingSchedule = {
      pageId,
      timer: setTimeout(() => {
        this.pendingSchedule = null;
        this.updateFromPage(pageId).catch((e) =>
          console.error('❌ Scheduled StreamDeck update failed:', e)
        );
      }, delayMs),
    };
  }

  /**
   * Repintado por EDICIÓN (no por navegación): solo refresca si el HW ya
   * muestra esa página (o aún no tiene sesión). Nunca cambia la vista del
   * HW: editar otra página en el editor no debe mover el deck físico.
   * Como solo se llama cuando coincide, el `updateFromPage` interno no
   * secuestra la sesión (reescribe la misma página).
   */
  scheduleRefreshIfVisible(pageId: string, delayMs = 150): void {
    if (!pageId) return;
    let cur: string | null = null;
    try {
      cur = this.getSessionView().pageId;
    } catch { cur = null; }
    if (cur && cur !== pageId) return;
    this.scheduleUpdateFromPage(pageId, delayMs);
  }

  private startDynamicPolling(buttons: any[], profileName = '', pageName = '') {
    // Limpiar intervalos previos (métricas + looks/tiempo).
    for (const [, iv] of this.dynamicIntervals.entries()) {
      clearInterval(iv);
    }
    this.dynamicIntervals.clear();
    if (this.liveInterval) {
      clearInterval(this.liveInterval);
      this.liveInterval = null;
    }
    this.liveSigs.clear();
    this.liveRaws.clear();

    const size = this.getIconSize();

    buttons.forEach((btn, idx) => {
      if (!btn || !btn.data?.actions?.some((a: any) => a.type?.includes('pc-vitals'))) return;
      const action = btn.data.actions.find((a: any) => a.type?.includes('pc-vitals'));
      const intervalMs = action?.parameters?.updateInterval || 1000;
      const pos = btn.position ?? idx;
      const raw = btn.data;
      const iv = setInterval(async () => {
        try {
          const env = getDaemonDisplayEnv(profileName, pageName);
          const dyn = await this.resolveDynamicValue(btn);
          const dataWithDyn = dyn ? { ...raw, dynamicValue: dyn } : { ...raw };
          const sig = resolvedSignature(resolveKeyDisplay(dataWithDyn, env));
          if (this.liveSigs.get(pos) === sig) return;
          this.liveSigs.set(pos, sig);
          const fullSig = this.keyContentSig(dataWithDyn, env, size);
          const tG0 = Bun.nanoseconds();
          const buf = await this.getCachedOrRender(fullSig, size, dataWithDyn, env);
          this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
          const tW0 = Bun.nanoseconds();
          await this.setButtonImage(pos, buf);
          this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
          this.paintedKeySigs.set(pos, fullSig);
        } catch {}
      }, Math.max(500, intervalMs));
      this.dynamicIntervals.set(pos, iv);
    });

    // Looks/tiempo ({{hora}}, conds con vars…): re-resolver 1/s y repintar
    // solo las teclas cuya apariencia efectiva cambió. Sin métricas aquí.
    const live = buttons.filter(
      (btn, idx) =>
        btn?.data && !btn.data.actions?.some((a: any) => a.type?.includes('pc-vitals')) &&
        displayNeedsLiveUpdate(btn.data),
    ).map((btn, _i) => ({ pos: btn.position ?? buttons.indexOf(btn), raw: btn.data }));
    if (!live.length) return;
    try {
      const env0 = getDaemonDisplayEnv(profileName, pageName);
      for (const e of live) {
        this.liveRaws.set(e.pos, e.raw);
        this.liveSigs.set(e.pos, resolvedSignature(resolveKeyDisplay(e.raw, env0)));
      }
    } catch { /* primer tick lo fijará */ }
    this.liveInterval = setInterval(() => {
      void (async () => {
        try {
          const env = getDaemonDisplayEnv(profileName, pageName);
          for (const [pos, raw] of this.liveRaws.entries()) {
            try {
              const sig = resolvedSignature(resolveKeyDisplay(raw, env));
              if (this.liveSigs.get(pos) === sig) continue;
              this.liveSigs.set(pos, sig);
              const fullSig = this.keyContentSig(raw, env, size);
              const tG0 = Bun.nanoseconds();
              const buf = await this.getCachedOrRender(fullSig, size, raw, env);
              this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
              const tW0 = Bun.nanoseconds();
              await this.setButtonImage(pos, buf);
              this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
              this.paintedKeySigs.set(pos, fullSig);
            } catch { /* best-effort por tecla */ }
          }
        } catch { /* best-effort */ }
      })();
    }, 1000);
  }

  canvasToRGBBuffer(canvas: any): Buffer {
    const width = canvas.width;
    const height = canvas.height;

    // Get image data
    const imageData = canvas.getContext('2d').getImageData(0, 0, width, height);
    const data = imageData.data;

    // RGB top-down: es lo que fillKeyBuffer espera por defecto
    // (format 'rgb': fila 0 = arriba, stride width*3). Antes se emitía
    // BGR bottom-up de la era BMP y los rojos/azules salían cruzados.
    const buffer = Buffer.alloc(width * height * 3);
    let offset = 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixelIndex = (y * width + x) * 4;
        buffer[offset++] = data[pixelIndex]; // Red
        buffer[offset++] = data[pixelIndex + 1]; // Green
        buffer[offset++] = data[pixelIndex + 2]; // Blue
      }
    }

    return buffer;
  }

  async updateButtonStates(buttonStates: boolean[], pageId?: string): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, skipping button update');
      return;
    }

    // Legacy boolean path — redirigir a updateFromPage para usar datos reales y valores dinámicos
    console.log('🎛️ updateButtonStates (legacy boolean) recibido, delegando a updateFromPage con datos reales');
    try {
      const db = new DatabaseService();
      // La página explícita (si viene) manda; si no, la guardada en settings
      const rawPageId = pageId ?? db.getSetting('current.page_id');
      const currentPageId = rawPageId && rawPageId !== 'null' && rawPageId !== '' ? rawPageId : null;
      if (currentPageId && currentPageId !== 'null' && currentPageId !== '') {
        const page = db.getPage(currentPageId);
        if (page) {
          await this.updateFromPage(currentPageId);
          return;
        }
      }
      // Fallback: si no hay página, usar lógica anterior pero sin hardcode "Botón"
      console.log('⚠️ No hay página actual, usando fallback por posición');
      const fallbackCount = this.getKeyCount();
      const size = this.getIconSize();
      const env = getDaemonDisplayEnv();
      for (let i = 0; i < Math.min(buttonStates.length, fallbackCount); i++) {
        const hasContent = buttonStates[i];
        if (hasContent) {
          const db2 = new DatabaseService();
          const pageId = db2.getSetting('current.page_id');
          const btn = pageId ? db2.getButtonsByPage(pageId).find(b => b.position === i) : null;
          const data = btn?.data || { label: `Btn ${i + 1}`, backgroundColor: '#374151', textColor: '#f1f5f9' };
          const imageBuffer = await this.generateButtonImage(data, size, env);
          await this.setButtonImage(i, imageBuffer);
          console.log(`📝 Set button ${i} to TEXT (fallback)`);
        } else {
          // Tecla vacía: fondo por defecto como la web (ya no rojo de test).
          const imageBuffer = await this.generateButtonImage({ icon: '' }, size, env);
          await this.setButtonImage(i, imageBuffer);
          console.log(`⬛ Set button ${i} to default (empty)`);
        }
      }
    } catch (error) {
      console.error('❌ Error en updateButtonStates fallback:', error);
    }
  }

  async updateButtonsWithData(buttons: any[]): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, skipping button update');
      return;
    }
    // Reposo con pantalla apagada: no repintar (encendería el panel).
    // El despertar repinta la página al pulsar (noteHwActivity).
    if (this.isScreenOff()) {
      console.log('💤 StreamDeck en reposo (pantalla apagada): repintado omitido');
      return;
    }

    console.log(`🎛️ Updating StreamDeck buttons with data for ${buttons.length} buttons`);
    const keyCount = this.getKeyCount();
    const size = this.getIconSize();
    // Contador de repaints (diagnóstico anti-bloqueo: ver getRepaintStats).
    const repaintT0 = Bun.nanoseconds();
    this.totalRepaints += 1;
    this.repaintStarts.push(Date.now());
    if (this.repaintStarts.length > 120) this.repaintStarts.splice(0, this.repaintStarts.length - 120);
    // Marcas para el desglose gen vs write de ESTE repaint (visibles en finally).
    const genT0 = this.keyGenMsTotal;
    const writeT0 = this.keyWriteMsTotal;

    try {
      // Un solo fetch de métricas por repintado completo: antes se hacía un
      // fetch (PowerShell ~s) POR CADA tecla dinámica, secuencial, lo que
      // dejaba la API colgada y el HW "eterno" al vaciar/mover teclas.
      const hasDynamic = buttons.some((b) => b?.data?.actions?.some((a: any) => a.type?.includes('pc-vitals')));
      const metrics = await this.fetchSystemMetricsOnce(hasDynamic);
      // Nombres para las incorporadas perfil/pagina del env (best-effort).
      let profileName = '';
      let pageName = '';
      try {
        const dbn = new DatabaseService();
        const first = buttons.find((b) => b?.page_id);
        if (first?.page_id) {
          const pg = dbn.getPage(first.page_id);
          if (pg) {
            pageName = pg.name ?? '';
            const pf = pg.profile_id ? dbn.getProfile(pg.profile_id) : null;
            profileName = (pf as any)?.name ?? '';
          }
        }
      } catch { /* sin nombres: env igualmente válido */ }
      const env = getDaemonDisplayEnv(profileName, pageName);
      // Si el device está muerto, cada write HID falla lento: abortar tras
      // 2 fallos seguidos en vez de quemar los 15-32 timeouts en serie
      // (cada uno bloquea el loop y retrasa /health).
      let consecHidFail = 0;
      let painted = 0;
      let skipped = 0;
      for (let i = 0; i < Math.min(buttons.length, keyCount); i++) {
        // Ceder el event loop por botón: el render (canvas) + escritura USB
        // son pesados y si no la API/WS se quedan colgados durante el repintado.
        await new Promise<void>((r) => setImmediate(r));
        try {
          const wrote = await this.paintButtonAt(buttons[i], i, size, env, metrics);
          painted += wrote;
          skipped += wrote ? 0 : 1;
          consecHidFail = 0;
        } catch (e) {
          if (this.isHidDeadError(e)) {
            consecHidFail += 1;
            if (consecHidFail >= 2) {
              console.warn(`⚠️ HW repaint abortado en tecla ${i}: device HID no responde (backoff activo, /health se libera)`);
              // Handle probablemente muerto (KVM): no reintentar sobre él en
              // cada cooldown; pedir al watchdog que reabra el HID.
              this.scheduleHwReconnect('hid-dead-write');
              break;
            }
            continue;
          }
          throw e;
        }
      }

      console.log(`✅ StreamDeck buttons updated with data successfully (${painted} writes, ${skipped} omitidas por diff)`);
    } catch (error) {
      console.error('❌ Error updating StreamDeck buttons with data:', error);
    } finally {
      const ms = (Bun.nanoseconds() - repaintT0) / 1e6;
      const genMs = this.keyGenMsTotal - genT0;
      const writeMs = this.keyWriteMsTotal - writeT0;
      if (ms > StreamDeckDriver.REPAINT_SLOW_WARN_MS) {
        const perMin = this.getRepaintStats().repaintsLastMinute;
        // Desglose gen vs write: si domina el write, es límite USB del
        // equipo (node-hid síncrono, no arreglable por software más allá
        // del diff); si dominase la gen, la caché de imágenes la absorbe.
        const dom = writeMs >= genMs
          ? 'domina WRITE (límite USB del equipo: node-hid síncrono; el diff ya minimiza writes)'
          : 'domina GEN (render canvas; la caché por firma la absorbe)';
        console.warn(`⚠️ HW repaint lento: ${ms.toFixed(0)}ms (>${StreamDeckDriver.REPAINT_SLOW_WARN_MS}ms, ${perMin}/min, bloquea /health) [gen ${genMs.toFixed(0)}ms / write ${writeMs.toFixed(0)}ms → ${dom}]`);
      }
    }
  }

  /**
   * Pinta UNA tecla (diff + render con caché + write HID). Calcula la firma
   * del contenido ANTES de renderizar: si coincide con lo último pintado en
   * esta conexión se omite render y write. Devuelve 1 si escribió al HID,
   * 0 si se omitió por diff. Ante fallo HID lanza (sin registrar firma).
   */
  private async paintButtonAt(button: any, i: number, size: number, env: any, metrics: any): Promise<number> {
    // Resolver qué se va a pintar (incluido valor dinámico) para la firma.
    let dataToRender: any = null;
    let hasContent = false;
    if (button && button.data) {
      // Check if button has content
      hasContent = !!(
        button.data.label?.trim() ||
        button.data.textTop?.trim() ||
        button.data.textBottom?.trim() ||
        button.data.emoji?.trim() ||
        button.data.icon ||
        button.data.iconImage ||
        button.data.backgroundImage ||
        (button.data.actions && button.data.actions.length > 0)
      );

      if (hasContent) {
        // Si es dinámico (pc-vitals), usar las métricas ya obtenidas
        dataToRender = button.data;
        if (button.data.actions?.some((a: any) => a.type?.includes('pc-vitals'))) {
          try {
            const dyn = this.dynamicValueFromMetrics(button, metrics);
            if (dyn) dataToRender = { ...button.data, dynamicValue: dyn };
          } catch {}
        }
      } else {
        // Tecla vacía: fondo por defecto como la web (ya no rojo de test).
        dataToRender = { icon: '' };
      }
    } else {
      // Tecla vacía: fondo por defecto como la web (ya no rojo de test).
      dataToRender = { icon: '' };
    }

    // Diff por tecla: sin cambios → sin render ni write HID.
    const sig = this.keyContentSig(dataToRender, env, size);
    if (this.paintedKeySigs.get(i) === sig) {
      this.skippedSameKey += 1;
      return 0;
    }

    // Generación (con caché por firma) medida por separado del write HID.
    const tG0 = Bun.nanoseconds();
    const imageBuffer = await this.getCachedOrRender(sig, size, dataToRender, env);
    this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);

    const tW0 = Bun.nanoseconds();
    try {
      await this.setButtonImage(i, imageBuffer);
    } finally {
      // El write se mide aunque falle (el aborto por HID muerto lo decide
      // el llamador con isHidDeadError; aquí no se registra la firma).
      this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
    }
    this.paintedKeySigs.set(i, sig);

    if (hasContent) {
      const effLog = (() => { try { return resolveKeyDisplay(dataToRender, env); } catch { return null; } })();
      console.log(`📝 Set button ${i} to "${effLog?.dynamicValue || effLog?.label || effLog?.emoji || effLog?.icon || 'BTN'}"`);
    } else {
      console.log(`⬛ Set button ${i} to default (empty)`);
    }
    return 1;
  }

  async updateFromPage(pageId: string, opts?: { force?: boolean }): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, skipping page update');
      return;
    }

    // La página repintada pasa a ser la vista propia de la sesión hardware.
    try {
      const dbSession = new DatabaseService();
      const page = dbSession.getPage(pageId);
      if (page) {
        this.sessionPageId = pageId;
        this.sessionProfileId = page.profile_id;
        dbSession.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: page.profile_id,
          page_id: pageId,
        });
      }
    } catch { /* best-effort */ }

    // Reposo con pantalla apagada: se conserva la sesión pero no se pinta
    // (al despertar se repinta la página vigente).
    if (this.isScreenOff()) {
      console.log('💤 StreamDeck en reposo (pantalla apagada): repintado omitido');
      return;
    }

    // Cooldown HID: si el device no responde, no quemar otro repintado
    // completo en caliente (cada write bloquea el loop y retrasa /health).
    // La página queda encolada y el retry único la repinta al salir.
    if (!opts?.force && Date.now() < this.hidCooldownUntil) {
      this.skippedCooldown += 1;
      this.queuedPageId = pageId;
      this.scheduleCooldownRetry();
      return;
    }

    // Coalescar repintados concurrentes: si ya hay uno en vuelo (p.ej. un
    // vaciado seguido de un reorder), encolar el último pageId y volver.
    // Evita N repintados completos solapados que eternizaban el HW.
    // (Si ya hay uno encolado para la MISMA página no se duplica: colapsa.)
    if (this.updateInFlight) {
      this.queuedPageId = pageId;
      console.log(`⏳ StreamDeck update in flight, queued page: ${pageId}`);
      return;
    }
    this.updateInFlight = true;

    try {
      // Diff por tecla: página distinta → repintado completo (se vacían las
      // firmas; pintar solo el delta contra la página anterior no compensa).
      // Misma página → solo se escriben las teclas cuya firma cambió.
      if (pageId !== this.lastPaintedPageId) {
        this.paintedKeySigs.clear();
        // Tira: cambio de página = repintar TODOS los segmentos.
        this.paintedStripSigs.clear();
        this.lastStripPaintAt.clear();
        this.clearStripPaintTimers();
      }
      console.log(`📄 Updating StreamDeck from page: ${pageId}`);

      const db = new DatabaseService();
      const buttons = db.getButtonsByPage(pageId);

      console.log(`📊 Found ${buttons.length} buttons in page ${pageId}`);

      // Create array of buttons in position order
      const buttonsByPosition: any[] = [];
      const maxButtons = this.getKeyCount(); // teclas reales del modelo (6/15/32…)

      for (let i = 0; i < maxButtons; i++) {
        const button = buttons.find(b => b.position === i);
        buttonsByPosition.push(button || null);
        
        if (button && button.data) {
          const hasContent = !!(
            button.data.label?.trim() ||
            button.data.textTop?.trim() ||
            button.data.textBottom?.trim() ||
            button.data.emoji?.trim() ||
            button.data.icon ||
            button.data.iconImage ||
            button.data.backgroundImage ||
            (button.data.actions && button.data.actions.length > 0)
          );

          console.log(`Button ${i}: exists=${!!button}, hasContent=${hasContent}`, {
            label: button.data.label,
            textTop: button.data.textTop,
            textBottom: button.data.textBottom,
            emoji: button.data.emoji,
            icon: button.data.icon,
            actionsCount: button.data.actions?.length || 0
          });
        } else {
          console.log(`Button ${i}: no button data`);
        }
      }

      console.log('🎛️ Updating buttons with full data');
      await this.updateButtonsWithData(buttonsByPosition);
      // Tira táctil (item 233): repintado por segmento de la página
      // vigente (firma por segmento; en cambio de página, todos).
      // Best-effort y separado: un fallo aquí nunca tumba las teclas.
      try {
        await this.paintAllStripSegments({ pageId });
      } catch (stripErr) {
        console.warn('⚠️ Repintado de tira omitido:', stripErr instanceof Error ? stripErr.message : stripErr);
      }
      // Solo cuenta como "pintada" si ningún write rearmó el cooldown
      // durante el repintado: si el device falló a medias, el próximo
      // trigger (hello/edición) debe reintentar, no darse por pintado.
      if (Date.now() >= this.hidCooldownUntil) {
        this.lastPaintedPageId = pageId;
      }
      // Polling en vivo: pc-vitals + looks/tiempo (1 s, solo cambios).
      try {
        const pg = db.getPage(pageId);
        const pf = pg?.profile_id ? db.getProfile(pg.profile_id) : null;
        this.startDynamicPolling(buttonsByPosition, (pf as any)?.name ?? '', pg?.name ?? '');
      } catch {
        this.startDynamicPolling(buttonsByPosition);
      }

    } catch (error) {
      console.error('❌ Error updating StreamDeck from page:', error);
    } finally {
      this.updateInFlight = false;
      // Si durante el repintado llegó otro cambio, repintar una vez más con
      // la página más reciente en vez de haberlo solapado. Si el repintado
      // murió por HID muerto y no hay nada encolado, re-encolar la propia
      // página para el retry único del cooldown (no en caliente).
      let queued = this.queuedPageId;
      this.queuedPageId = null;
      if (!queued && Date.now() < this.hidCooldownUntil) {
        queued = pageId;
      }
      if (queued) {
        if (Date.now() < this.hidCooldownUntil) {
          this.queuedPageId = queued;
          this.scheduleCooldownRetry();
        } else {
          this.updateFromPage(queued).catch((e) =>
            console.error('❌ Queued StreamDeck update failed:', e)
          );
        }
      }
    }
  }

  async updateButtons(buttonStates: boolean[], pageId?: string): Promise<void> {
    console.log('🎛️ Updating StreamDeck buttons with states:', buttonStates);
    await this.updateButtonStates(buttonStates, pageId);
  }

  /**
   * Feedback inmediato de pulsación en el HW físico (solo Stream Deck: en
   * móvil/remoto el spinner de la web ya hace este trabajo).
   *
   * Al pulsar, la tecla muestra el icono `check-check` de Lucide sobre
   * fondo #2B5A3A (icono en #86CBA5) durante PRESS_FEEDBACK_MS; al expirar,
   * se repinta la página vigente y la tecla vuelve a su aspecto condicional
   * programado (resuelto con las variables ya actualizadas por el flujo).
   * Best-effort: nunca rompe la ejecución ni el repintado normal.
   */
  static readonly PRESS_FEEDBACK_MS = 1000;
  static readonly PRESS_FEEDBACK_BG = '#2B5A3A';
  static readonly PRESS_FEEDBACK_FG = '#86CBA5';
  static readonly PRESS_FEEDBACK_ICON = 'CheckCheck';

  /** Restores pendientes del feedback, una por tecla (re-pulsación = extiende). */
  private pressFeedbackTimers = new Map<number, ReturnType<typeof setTimeout>>();

  /**
   * Pinta el feedback y programa su restauración. Si la tecla ya lo muestra
   * (re-pulsación rápida), no se re-escribe el HID: solo se extiende la
   * ventana para que siga visible y luego restaure una sola vez.
   */
  private async triggerPressFeedback(keyIndex: number): Promise<void> {
    if (!this.streamDeck) return;
    if (!Number.isInteger(keyIndex) || keyIndex < 0) return;
    if (Date.now() < this.hidCooldownUntil) return;
    if (this.pressFeedbackTimers.has(keyIndex)) {
      this.schedulePressFeedbackRestore(keyIndex);
      return;
    }
    await this.paintPressFeedback(keyIndex);
    this.schedulePressFeedbackRestore(keyIndex);
  }

  /** Render + write HID del estado de feedback (sin textos ni dinámicos). */
  private async paintPressFeedback(keyIndex: number): Promise<void> {
    if (!this.streamDeck) return;
    if (this.isScreenOff()) return;
    try {
      const size = this.getIconSize();
      const env = getDaemonDisplayEnv();
      const feedbackData = {
        icon: StreamDeckDriver.PRESS_FEEDBACK_ICON,
        backgroundColor: StreamDeckDriver.PRESS_FEEDBACK_BG,
        textColor: StreamDeckDriver.PRESS_FEEDBACK_FG,
        label: '',
        textTop: '',
        textBottom: '',
        emoji: '',
        iconImage: '',
        backgroundImage: '',
        showTitle: false,
        dynamicValue: '',
        badge: '',
      };
      const sig = this.keyContentSig(feedbackData, env, size);
      const tG0 = Bun.nanoseconds();
      const buf = await this.getCachedOrRender(sig, size, feedbackData, env);
      this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
      const tW0 = Bun.nanoseconds();
      try {
        await this.setButtonImage(keyIndex, buf);
      } finally {
        this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
      }
      this.paintedKeySigs.set(keyIndex, sig);
    } catch {
      // Sin feedback no hay error: el flujo sigue y el repintado normal
      // restaura la tecla igualmente.
    }
  }

  /**
   * Programa (o reprograma) la restauración del aspecto condicional tras el
   * feedback. Invalida la firma de la tecla para que el repintado la
   * re-escriba aunque la página no haya cambiado, y repinta la página
   * vigente en ese momento (no la de la pulsación: una acción de
   * navegación puede haberla cambiado entretanto).
   */
  private schedulePressFeedbackRestore(
    keyIndex: number,
    delayMs: number = StreamDeckDriver.PRESS_FEEDBACK_MS,
  ): void {
    const prev = this.pressFeedbackTimers.get(keyIndex);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      this.pressFeedbackTimers.delete(keyIndex);
      try {
        this.paintedKeySigs.delete(keyIndex);
        let cur: string | null = null;
        try {
          cur = this.getSessionView().pageId;
        } catch { cur = null; }
        if (cur) this.scheduleRefreshIfVisible(cur, 0);
      } catch { /* mejor esfuerzo */ }
    }, Math.max(0, delayMs));
    try {
      (t as unknown as { unref?: () => void }).unref?.();
    } catch { /* noop */ }
    this.pressFeedbackTimers.set(keyIndex, t);
  }

  /** Limpia los restores pendientes (desconexión/reset de tests). */
  private clearPressFeedbackTimers(): void {
    for (const [, t] of this.pressFeedbackTimers) {
      try { clearTimeout(t); } catch { /* noop */ }
    }
    this.pressFeedbackTimers.clear();
  }

  async handleButtonPress(keyIndex: number, pressType: PressType = 'short'): Promise<void> {
    try {
      console.log(`🎛️ StreamDeck button ${keyIndex} pressed (${pressType}) - executing flow`);

      const target = this.resolvePressTarget(keyIndex);
      if (!target) return;
      const { button } = target;

      // Sin contenido ejecutable para este pressType no se hace nada
      // (p. ej. tecla sin reglas `long` ante una pulsación larga).
      if (!buttonHasTrigger(button.data, pressType)) {
        console.log(`⚠️ Button at position ${keyIndex} has no flow content for pressType ${pressType}`);
        return;
      }

      this.notifyResolvedPress({ control: 'button', index: keyIndex, pressType });
      console.log(`🔘 Executing flow for button at position ${keyIndex} (pressType=${pressType})`);
      // Vía programática (sin `down` previo) también da feedback; en la vía
      // física el `down` ya lo pintó y aquí solo se extiende la ventana.
      void this.triggerPressFeedback(keyIndex);
      await this.postPress(target, pressType);

      console.log(`✅ Finished executing flow for StreamDeck button ${keyIndex}`);
    } catch (error) {
      console.error(`❌ Error handling StreamDeck button press ${keyIndex}:`, error);
    }
  }

  /**
   * Resuelve perfil/página/botón de la SESIÓN PROPIA del hardware
   * (device_sessions), con los mismos fallbacks que antes (global → primer
   * perfil/página). Devuelve null si no hay nada ejecutable.
   */
  private resolvePressTarget(keyIndex: number): { button: any; page: any; profile: any } | null {
    const db = new DatabaseService();
    const view = this.getSessionView();

    let currentProfile = view.profileId ? db.getProfile(view.profileId) : null;
    if (!currentProfile) {
      const globalProfileId = db.getSetting('current.profile_id');
      const valid = (v: string | null) => (v && v !== 'null' && v !== '' ? v : null);
      let fallbackId = valid(globalProfileId);
      if (fallbackId && !db.getProfile(fallbackId)) fallbackId = null;
      if (!fallbackId) {
        const allProfiles = db.getProfiles();
        fallbackId = allProfiles.length > 0 ? allProfiles[0].id : null;
      }
      if (fallbackId) {
        this.sessionProfileId = fallbackId;
        db.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: fallbackId,
          page_id: this.sessionPageId,
        });
        currentProfile = db.getProfile(fallbackId);
      }
    }

    if (!currentProfile) {
      console.log('❌ No current profile found for StreamDeck button press');
      return null;
    }

    const allPages = db.getPagesByProfile(currentProfile.id);
    let validCurrentPage = view.pageId ? db.getPage(view.pageId) : null;
    if (!validCurrentPage || validCurrentPage.profile_id !== currentProfile.id) {
      const nonFolderPages = allPages.filter(p => p.is_folder === 0);
      const fallbackPage = nonFolderPages.length > 0 ? nonFolderPages[0] : (allPages.length > 0 ? allPages[0] : null);
      if (fallbackPage) {
        this.sessionPageId = fallbackPage.id;
        db.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: currentProfile.id,
          page_id: fallbackPage.id,
        });
        validCurrentPage = fallbackPage;
      }
    }

    if (!validCurrentPage) {
      console.log('❌ No current page found for StreamDeck button press');
      return null;
    }

    const button = db.getButtonsByPage(validCurrentPage.id).find(b => b.position === keyIndex);
    if (!button) {
      console.log(`❌ No button found at position ${keyIndex}`);
      return null;
    }
    return { button, page: validCurrentPage, profile: currentProfile };
  }

  /**
   * Ejecución canónica: un solo POST a /api/v1/buttons/press que corre el
   * flujo (acciones + reglas del pressType) en el daemon. Si el endpoint aún
   * no existe (daemon antiguo), cae al bucle legacy por acción.
   */
  private async postPress(target: { button: any; page: any; profile: any }, pressType: PressType): Promise<void> {
    const { button, page, profile } = target;
    const keyIndex = button.position;
    try {
      const { API_PORT } = await import('../config');
      const response = await fetch(`http://localhost:${API_PORT}/api/v1/buttons/press`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          buttonId: button.id,
          pressType,
          context: {
            buttonId: button.id,
            pageId: page.id,
            profileId: profile.id,
            position: keyIndex,
            source: this.pressSource,
            deviceId: this.deviceId
          }
        })
      });

      if (response.ok) {
        const result = await response.json().catch(() => ({}));
        console.log(`✅ Flow executed for StreamDeck button ${keyIndex} (${pressType})`, result?.empty ? '(empty)' : '');
        return;
      }
      const text = await response.text().catch(() => '');
      if (response.status !== 404 || !/API endpoint not found/.test(text)) {
        console.error(`❌ Flow press failed: ${response.status} ${text}`);
        return;
      }
      console.log('⚠️ /buttons/press no disponible, usando ejecución legacy por acción');
    } catch (error) {
      console.error(`❌ Error posting flow press:`, error);
      return;
    }
    await this.legacyExecuteActions(target);
  }

  /** Compat: ejecuta `data.actions` en orden (sin reglas) vía /actions/execute. */
  private async legacyExecuteActions(target: { button: any; page: any; profile: any }): Promise<void> {
    const { button, page, profile } = target;
    const keyIndex = button.position;
    for (const action of button.data.actions ?? []) {
      try {
        console.log(`▶️ Executing action: ${action.type}`);

        const { API_PORT } = await import('../config');
        const response = await fetch(`http://localhost:${API_PORT}/api/v1/actions/execute`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            action,
            context: {
              buttonId: button.id,
              pageId: page.id,
              profileId: profile.id,
              position: keyIndex,
              source: this.pressSource,
              deviceId: this.deviceId
            }
          })
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`❌ Failed to execute action ${action.type}: ${response.status} ${errorText}`);
        } else {
          const result = await response.json();
          console.log(`✅ Action executed successfully: ${action.type}`, result);
        }
      } catch (error) {
        console.error(`❌ Error executing action ${action.type}:`, error);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Registro multi-deck (item 234)
//
// Cada conexión es una instancia `StreamDeckDriver` completa (handle,
// sesión HW, PressTrackers, firmas de pintado, cooldowns HID e idle/display
// propios: nada de estado de sesión queda en globales del módulo salvo la
// caché de carga de librerías nativas, que es stateless respecto a
// sesiones). El singleton `streamDeckDriver` sigue siendo la conexión
// física primaria (`streamdeck-local`) para compatibilidad total con el
// comportamiento de un solo deck; el registro resuelve deviceId/path →
// instancia para navegación, asignaciones y pintado por dispositivo.
// ---------------------------------------------------------------------------

/** Conexiones vivas por deviceId de sesión HW (primaria siempre presente). */
const deckConnections = new Map<string, StreamDeckDriver>();

export function registerDeckConnection(driver: StreamDeckDriver): void {
  deckConnections.set(driver.getDeviceId(), driver);
}

export function unregisterDeckConnection(driver: StreamDeckDriver): void {
  const id = driver.getDeviceId();
  if (deckConnections.get(id) === driver) deckConnections.delete(id);
}

/** Todas las conexiones registradas (primaria incluida, conectada o no). */
export function listDeckConnections(): StreamDeckDriver[] {
  return [...deckConnections.values()];
}

/** Conexión por deviceId EXACTO de sesión (p. ej. 'virtual-plus-1'). */
export function getDeckConnection(deviceId: string): StreamDeckDriver | null {
  return deckConnections.get(String(deviceId ?? '')) ?? null;
}

/**
 * Conexión que atiende a un deviceId/path: primero por deviceId exacto;
 * si no, por path USB conectado (una fila lógica HW puede referenciar el
 * deck por su `hw_path`). Null si ninguna conexión registrada casa.
 */
export function getDeckDriverForDevice(deviceIdOrPath: string): StreamDeckDriver | null {
  const key = String(deviceIdOrPath ?? '');
  if (!key) return null;
  const byId = deckConnections.get(key);
  if (byId) return byId;
  for (const drv of deckConnections.values()) {
    try {
      if (drv.getConnectedDevice?.() === key) return drv;
    } catch { /* noop */ }
  }
  return null;
}

/** ¿Hay una conexión atendiendo ya este path USB? */
export function findDeckConnectionByPath(path: string): StreamDeckDriver | null {
  if (!path) return null;
  for (const drv of deckConnections.values()) {
    try {
      if (drv.deckKind === 'physical' && drv.getConnectedDevice?.() === path) return drv;
    } catch { /* noop */ }
  }
  return null;
}

/** deviceId estable para una conexión física secundaria desde su path. */
export function secondaryDeckDeviceId(usbPath: string): string {
  let h = 5381;
  const s = String(usbPath ?? '');
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `streamdeck-${h.toString(36)}`;
}

/**
 * Conecta el deck físico de `usbPath` en SU conexión: la existente si el
 * path ya está abierto; la primaria si está libre; o una instancia
 * secundaria nueva (deviceId derivado del path) si la primaria ya atiende
 * otro deck. Nunca cierra otra conexión para abrir esta (multi-deck).
 * Devuelve la conexión o null si no se pudo abrir.
 */
export async function connectDeckAtPath(usbPath: string): Promise<StreamDeckDriver | null> {
  const existing = findDeckConnectionByPath(usbPath);
  if (existing) return existing;
  if (!streamDeckDriver.isConnected()) {
    const ok = await streamDeckDriver.connect(usbPath);
    return ok ? streamDeckDriver : null;
  }
  const drv = new StreamDeckDriver({ deviceId: secondaryDeckDeviceId(usbPath), kind: 'physical' });
  registerDeckConnection(drv);
  try {
    const ok = await drv.connect(usbPath);
    if (!ok) {
      unregisterDeckConnection(drv);
      return null;
    }
    return drv;
  } catch {
    unregisterDeckConnection(drv);
    return null;
  }
}

/**
 * Sincroniza conexiones físicas con la enumeración USB: abre una conexión
 * por cada path enumerado aún sin atender (primaria primero). Best-effort
 * por path: un fallo al abrir un deck no tumba los demás. Pensado para el
 * watchdog de arranque (dos USB reales: verificado por tests con mocks;
 * hardware real simultáneo queda pendiente de verificación física).
 */
export async function syncAdditionalPhysicalDecks(): Promise<StreamDeckDriver[]> {
  const opened: StreamDeckDriver[] = [];
  try {
    const devices = await streamDeckDriver.listDevices();
    for (const dev of devices ?? []) {
      const p = String((dev as any)?.path ?? '');
      if (!p || findDeckConnectionByPath(p)) continue;
      const drv = await connectDeckAtPath(p).catch(() => null);
      if (drv) opened.push(drv);
    }
  } catch { /* best-effort */ }
  return opened;
}

// Singleton instance — conexión física primaria (compat histórica).
export const streamDeckDriver = new StreamDeckDriver();
registerDeckConnection(streamDeckDriver);