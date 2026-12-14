/**
 * keypad-manager.ts — Núcleo daemon para keypads/numpads externos
 * ("Stream Deck sin pantallas").
 *
 * Supervisa el helper `bundeck-input` (binario junto al daemon) por stdio
 * con el protocolo NDJSON congelado:
 *
 * Helper→daemon (una línea JSON por mensaje):
 *   {"t":"hello","helper":"bundeck-input","version":"0.1.0","caps":{...}}
 *   {"t":"devices","list":[{id,vid,pid,serial,name,path,transport,usages,isPrimary,parentName,mi,hasMouseSibling}]}
 *   {"t":"key","dev":"<id>","vid":0,"pid":0,"usage":458810,"code":"Numpad1","down":true,"ts":123456}
 *   {"t":"grab-result","dev":"<id>","ok":true}
 *   {"t":"perm","area":"input-monitoring|evdev-open|hook","status":"granted|denied|unknown","hint":"…"}
 * (`parentName`/`mi`/`hasMouseSibling`: nombre real + nº interfaz MI +
 * sibling de ratón. `isPrimary` lo envía el helper (siempre `false`: sin
 * auto-marcado) y el daemon lo reenvía tal cual.)
 * Daemon→helper:
 *   {"c":"list"}, {"c":"grab","dev":"<id>","swallow":true,"usages":[89,90]},
 *   {"c":"release","dev":"<id>"}, {"c":"ping"}
 * (`usages` opcional: solo tragar esos HID usages. Ausente = legacy
 * —tragar todo si swallow=true—. Presente, incluso [], = tragar solo
 * los listados; [] no traga nada pero sigue recibiendo eventos para
 * monitor/learn. WS `input.key` añade `primary` tal cual del helper.)
 *
 * No hay concepto de "teclado principal": el helper no auto-marca
 * (siempre `false`) y no existe ningún setting ni endpoint para marcarlo.
 *
 * Responsabilidades: spawn/supervisión con reintento, parse NDJSON,
 * registro de dispositivos (auto-aprovisiona filas `devices` kind=keypad),
 * grab/release + re-grab al reaparecer, sesiones learn con timeout 30 s,
 * resolución usage→posición (layout_map o mapa por defecto del numpad de
 * 17 teclas en 4×5) e inyección en el pipeline canónico
 * POST /api/v1/buttons/press con el deviceId del keypad.
 *
 * Sin binario: feature degradada con estado claro (nunca tumba el daemon).
 * En modo seguro E2E (ver e2e-safe.ts): no se envía grab/hook.
 */

import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { managedVersionDir } from '../managed-layout';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../db';
import {
  resolveAssignedPageForDevice,
  resolveKeypadPosition,
  resolveKeypadSize,
  parseLayoutMap,
  hidFromUsageId,
  KEYPAD_USAGE_TO_CODE,
  KEYPAD_CODE_TO_USAGE,
  DEFAULT_KEYPAD_MODEL,
  type LogicalDevice,
} from '../devices';
import { isSafeModeEnabled, isInputCaptureBlocked } from '../e2e-safe';
import { PressTracker } from '../flow/press-tracker';
import { buttonHasTrigger } from '../flow/migrate';
import { API_PORT } from '../config';

/* ---------------- Protocolo (puro, testeable) ---------------- */

export const KEYPAD_LEARN_TIMEOUT_MS = 30_000;
/** Timeout for key-event liveness: a bound row with a recent key counts as
 *  connected even if the helper enumeration is momentarily stale. */
export const KEYPAD_LIVENESS_MS = 60_000;
/** Timeout del modo detección (paso 1 del wizard): escucha inocua con
 *  monitor-grabs `swallow=false` hasta que el usuario pulsa una tecla. */
export const KEYPAD_DETECT_TIMEOUT_MS = 60_000;
const HELPER_RESTART_MS = 5_000;

export type HelperTransport = 'usb' | 'bt' | 'pt24g' | 'unknown';
export type HelperPermStatus = 'granted' | 'denied' | 'unknown';

export interface HelperDeviceInfo {
  id: string;
  vid: number | null;
  pid: number | null;
  serial: string | null;
  name: string | null;
  path: string | null;
  transport: HelperTransport;
  usages: number[];
  /**
   * Lo que diga el helper (siempre `false`: no hay auto-marcado ni
   * concepto de "teclado principal"). Se reenvía tal cual.
   */
  isPrimary: boolean;
  /** Friendly del compuesto padre (puede coincidir con `name`). */
  parentName: string | null;
  /** Nº de interfaz MI_xx (`null` si no aplica). */
  mi: number | null;
  /** El mismo compuesto expone además colección de ratón. */
  hasMouseSibling: boolean;
}

export interface HelperCaps {
  grab: boolean;
  attr: string | null;
  block: boolean;
}

export interface HelperHello {
  helper: string;
  version: string | null;
  caps: HelperCaps;
}

export type HelperMessage =
  | { t: 'hello'; hello: HelperHello }
  | { t: 'devices'; list: HelperDeviceInfo[] }
  | { t: 'key'; dev: string; vid: number | null; pid: number | null; usage: number; code: string; down: boolean; ts: number }
  | { t: 'grab-result'; dev: string; ok: boolean }
  | { t: 'perm'; area: string; status: HelperPermStatus; hint: string | null };

export type DaemonCommand =
  | { c: 'list' }
  | { c: 'grab'; dev: string; swallow: boolean; usages?: number[] }
  | { c: 'release'; dev: string }
  | { c: 'ping' };

function asTransport(v: unknown): HelperTransport {
  return v === 'usb' || v === 'bt' || v === 'pt24g' ? v : 'unknown';
}

function asPermStatus(v: unknown): HelperPermStatus {
  return v === 'granted' || v === 'denied' ? v : 'unknown';
}

function numOrNull(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Math.floor(Number(v));
  return Number.isFinite(n) ? n : null;
}

/**
 * Parsea una línea NDJSON del helper. Devuelve `{ ignored: true }` ante
 * tipos desconocidos (forward-compat) y `{ error }` ante líneas inválidas.
 */
export function parseHelperLine(line: string): { msg?: HelperMessage; ignored?: boolean; error?: string } {
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    return { error: 'línea no-JSON' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { error: 'mensaje no-objeto' };
  }
  switch (obj.t) {
    case 'hello': {
      const caps = obj.caps ?? {};
      return {
        msg: {
          t: 'hello',
          hello: {
            helper: String(obj.helper ?? 'bundeck-input'),
            version: obj.version !== undefined && obj.version !== null ? String(obj.version) : null,
            caps: {
              grab: caps.grab !== false,
              attr: caps.attr !== undefined && caps.attr !== null ? String(caps.attr) : null,
              block: caps.block === true,
            },
          },
        },
      };
    }
    case 'devices': {
      if (!Array.isArray(obj.list)) return { error: 'devices.list debe ser un array' };
      const list: HelperDeviceInfo[] = [];
      for (const e of obj.list) {
        if (!e || typeof e.id !== 'string' || !e.id) return { error: 'devices.list[].id requerido' };
        list.push({
          id: e.id,
          vid: numOrNull(e.vid),
          pid: numOrNull(e.pid),
          serial: typeof e.serial === 'string' && e.serial ? e.serial : null,
          name: typeof e.name === 'string' && e.name ? e.name : null,
          path: typeof e.path === 'string' && e.path ? e.path : null,
          transport: asTransport(e.transport),
          usages: Array.isArray(e.usages) ? e.usages.filter((u: unknown) => Number.isFinite(Number(u))).map((u: number) => Number(u)) : [],
          // Sin auto-marcado: se reenvía tal cual lo envía el helper.
          isPrimary: e.isPrimary === true,
          parentName: typeof e.parentName === 'string' && e.parentName ? e.parentName : null,
          mi: Number.isInteger(e.mi) && (e.mi as number) >= 0 ? (e.mi as number) : null,
          hasMouseSibling: e.hasMouseSibling === true,
        });
      }
      return { msg: { t: 'devices', list } };
    }
    case 'key': {
      if (typeof obj.dev !== 'string' || !obj.dev) return { error: 'key.dev requerido' };
      const usage = Math.floor(Number(obj.usage));
      if (!Number.isInteger(usage) || usage <= 0) return { error: 'key.usage debe ser un HID usage positivo' };
      // El helper envía el usage completo (0x070059); el código canónico
      // vive en la tabla por id corto (ver `hidFromUsageId`).
      const hid = hidFromUsageId(usage) ?? usage;
      const code = typeof obj.code === 'string' && obj.code
        ? obj.code
        : (KEYPAD_USAGE_TO_CODE[hid] ?? `Usage${hid}`);
      return {
        msg: {
          t: 'key', dev: obj.dev,
          vid: numOrNull(obj.vid), pid: numOrNull(obj.pid),
          usage, code, down: obj.down === true,
          ts: Number.isFinite(Number(obj.ts)) ? Number(obj.ts) : Date.now(),
        },
      };
    }
    case 'grab-result': {
      if (typeof obj.dev !== 'string' || !obj.dev) return { error: 'grab-result.dev requerido' };
      return { msg: { t: 'grab-result', dev: obj.dev, ok: obj.ok === true } };
    }
    case 'perm': {
      if (typeof obj.area !== 'string' || !obj.area) return { error: 'perm.area requerido' };
      return {
        msg: {
          t: 'perm', area: obj.area,
          status: asPermStatus(obj.status),
          hint: typeof obj.hint === 'string' && obj.hint ? obj.hint : null,
        },
      };
    }
    default:
      return { ignored: true };
  }
}

/** Constructoras de comandos daemon→helper (puras, al byte del contrato). */
export const cmdList = (): DaemonCommand => ({ c: 'list' });
export const cmdGrab = (dev: string, swallow: boolean, usages?: number[]): DaemonCommand =>
  usages === undefined ? { c: 'grab', dev, swallow } : { c: 'grab', dev, swallow, usages };
export const cmdRelease = (dev: string): DaemonCommand => ({ c: 'release', dev });
export const cmdPing = (): DaemonCommand => ({ c: 'ping' });

/**
 * Allowlist de HID usages a tragar para un keypad: claves numéricas del
 * `layout_map` efectivo (vía `parseLayoutMap`, que tolera objeto o JSON;
 * las claves por código canónico —p. ej. `F13`— se resuelven a su usage).
 * Sin mapa personalizado → `[]` (no tragar nada pero seguir recibiendo
 * eventos para monitor/learn). Ordenada y sin duplicados.
 *
 * Las claves se normalizan con `hidFromUsageId`: los mapas viejos con
 * usages completos (`"458841"` / `"0x70059"`, del bug de escala del
 * paso 3) curan a su id corto en caliente sin migrar la DB.
 */
export function usagesForGrab(row: Pick<LogicalDevice, 'layout_map'> | null | undefined): number[] {
  const map = parseLayoutMap((row as any)?.layout_map);
  const out = new Set<number>();
  for (const k of Object.keys(map)) {
    const hid = hidFromUsageId(k);
    if (hid !== null && hid > 0) {
      out.add(hid);
      continue;
    }
    const u = (KEYPAD_CODE_TO_USAGE as Record<string, number>)[k];
    if (u !== undefined) out.add(u);
  }
  return [...out].sort((a, b) => a - b);
}

/* ---------------- Resolución (pura salvo acceso a db) ---------------- */

export interface KeyTarget {
  logical: LogicalDevice;
  helperDev: HelperDeviceInfo;
  usage: number;
  code: string;
  position: number;
  pageId: string;
  profileId: string;
  button: any;
}

export interface DbLike {
  listDevices(): LogicalDevice[];
  getDevice(id: string): LogicalDevice | null;
  createDevice(d: any): LogicalDevice;
  updateDevice?(id: string, patch: any): unknown;
  getProfile?(id: string): any;
  getProfiles?(): any[];
  getCurrentProfile?(): any;
  getPage?(id: string): any;
  getPagesByProfile?(profileId: string): any[];
  getButtonsByPage?(pageId: string): any[];
  getAssignments?(profileId: string): Record<string, string>;
  getSetting?(key: string): string | null;
  upsertDeviceSession?(s: any): unknown;
  /** Ghost-device tombstones (best-effort, DatabaseService only). */
  isDeviceForgotten?(id: string): boolean;
  isKeypadHwForgotten?(hw: unknown): boolean;
}

/** Id estable de fila lógica para un dispositivo del helper. */
export function logicalIdForHelper(helperId: string): string {
  const safe = String(helperId).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48);
  return `keypad-${safe}`;
}

/**
 * Empareja un dispositivo del helper con su fila lógica: primero por
 * serie exacta (vid+pid+serial), luego por vid+pid (fila sin serie),
 * luego por hw_path (base sin sufijo volátil `#handle:`).
 */
/**
 * ¿La fila lógica tiene algún enlace con el hardware? (vid, pid, serie o
 * path). Tras un unlink todos quedan nulos y la fila es huérfana: sin esto
 * `startLearn` arrancaba ok pero mudo. Espejo de `hasHwBinding` del
 * frontend (`web/src/composables/useKeypads.ts`).
 */
export function hasHwBinding(row: {
  hw_vid?: unknown;
  hw_pid?: unknown;
  hw_serial?: unknown;
  hw_path?: unknown;
} | null | undefined): boolean {
  if (!row || typeof row !== 'object') return false;
  const nonEmpty = (v: unknown): boolean => {
    if (v === null || v === undefined) return false;
    if (typeof v === 'string') return v.trim() !== '';
    return true;
  };
  return nonEmpty(row.hw_vid) || nonEmpty(row.hw_pid) || nonEmpty(row.hw_serial) || nonEmpty(row.hw_path);
}

export function baseHwPath(p: unknown): string | null {  if (typeof p !== 'string' || !p) return null;
  const s = p.trim();
  if (!s) return null;
  const hi = s.indexOf('#handle:');
  if (hi >= 0) return s.slice(0, hi);
  // Sufijo volátil final `#<hex>` sin `{` ni `\`: se recorta; los GUID
  // `#{...}` de los paths HID se conservan.
  const li = s.lastIndexOf('#');
  if (li > 0) {
    const tail = s.slice(li + 1);
    if (/^[0-9a-fA-F]+$/.test(tail) && !s.slice(li).includes('{') && !s.slice(li).includes('\\')) {
      return s.slice(0, li);
    }
  }
  return s;
}
/**
 * Empareja un dispositivo del helper con su fila lógica: primero por
 * serie exacta (vid+pid+serial), luego por vid+pid (fila sin serie),
 * luego por hw_path (base sin sufijo volátil `#handle:`).
 *
 * Los ids se comparan numéricamente: la columna es INTEGER pero SQLite es
 * de tipado flexible y un respaldo antiguo puede traerlos como TEXT
 * (`'5426'`); con `===` estricto esa fila jamás matcheaba, no se hacía
 * grab y la grabación moría en silencio. `serial` se compara como texto
 * recortado (vacío = ausente, igual que `null`).
 */
function numIdEq(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  const x = typeof a === 'number' ? a : Number(String(a).trim());
  const y = typeof b === 'number' ? b : Number(String(b).trim());
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

function serialKey(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export function matchLogicalDevice(rows: LogicalDevice[], h: HelperDeviceInfo): LogicalDevice | null {
  const keypads = rows.filter((r) => (r as any).kind === 'keypad');
  const hSerial = serialKey(h.serial);
  if (hSerial) {
    const exact = keypads.find((r) =>
      numIdEq((r as any).hw_vid, h.vid) && numIdEq((r as any).hw_pid, h.pid) && serialKey((r as any).hw_serial) === hSerial);
    if (exact) return exact;
  }
  if (h.vid !== null && h.pid !== null) {
    const loose = keypads.find((r) =>
      numIdEq((r as any).hw_vid, h.vid) && numIdEq((r as any).hw_pid, h.pid) && !serialKey((r as any).hw_serial));
    if (loose) return loose;
  }
  if (h.path) {
    const want = baseHwPath(h.path);
    if (want) {
      const byPath = keypads.find((r) => {
        const cur = baseHwPath((r as any).hw_path);
        return cur !== null && cur === want;
      });
      if (byPath) return byPath;
    }
  }
  return null;
}

/**
 * Resuelve usage/code → {fila lógica, posición, página, botón}.
 * Crea la fila lógica (kind=keypad) si no existe match. Devuelve
 * `{ reason }` cuando no hay nada ejecutable (sin excepción).
 */
export function resolveKeyTarget(
  db: DbLike,
  helperDev: HelperDeviceInfo,
  usage: number,
  code?: string | null,
): { target?: KeyTarget; reason?: string } {
  // El helper envía el usage completo (0x070059): todo lo interno
  // (mapas, allowlist, broadcast) usa el id corto.
  const hid = hidFromUsageId(usage) ?? usage;
  const canon = code ?? KEYPAD_USAGE_TO_CODE[hid] ?? `Usage${hid}`;
  let logical = matchLogicalDevice(db.listDevices(), helperDev);
  if (!logical) {
    // Ghost-device tombstone: a forgotten apparatus must not be
    // auto-provisioned back on every helper key event.
    try {
      const forgotten = typeof (db as any).isKeypadHwForgotten === 'function'
        ? (db as any).isKeypadHwForgotten(helperDev)
        : false;
      if (forgotten) return { reason: 'device forgotten: re-adopt it explicitly to undo' };
    } catch { /* best-effort: fall through to provision */ }
    try {
      logical = db.createDevice({
        id: logicalIdForHelper(helperDev.id),
        name: (helperDev.name ?? `Keypad ${helperDev.id.slice(0, 8)}`).slice(0, 80),
        kind: 'keypad',
        model: null, cols: null, rows: null,
        hw_path: helperDev.path,
        hw_vid: helperDev.vid, hw_pid: helperDev.pid, hw_serial: helperDev.serial,
        capture_mode: 'exclusive', swallow: 1,
        layout_model: DEFAULT_KEYPAD_MODEL, layout_map: null,
      });
    } catch (e) {
      // Carrera: otro hello la creó entre el list y el insert.
      logical = matchLogicalDevice(db.listDevices(), helperDev)
        ?? db.getDevice(logicalIdForHelper(helperDev.id));
      if (!logical) return { reason: `no se pudo aprovisionar el keypad: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  const position = resolveKeypadPosition(logical as any, hid, canon);
  if (position === null || position === undefined) {
    return { reason: `usage ${hid} (${canon ?? 'sin código'}) sin tecla asignada` };
  }
  let profileId: string | null = null;
  try {
    profileId = db.getCurrentProfile?.()?.id ?? null;
  } catch { profileId = null; }
  if (!profileId) {
    try {
      const all = db.getProfiles?.() ?? [];
      profileId = all.length > 0 ? all[0].id : null;
    } catch { profileId = null; }
  }
  if (!profileId) return { reason: 'sin perfil actual' };
  let assignments: Record<string, string> = {};
  try {
    assignments = db.getAssignments?.(profileId) ?? {};
  } catch { assignments = {}; }
  let firstPageId: string | null = null;
  try {
    const pages = (db.getPagesByProfile?.(profileId) ?? []) as any[];
    firstPageId = (pages.find((p) => p.is_folder === 0) || pages[0])?.id ?? null;
  } catch { firstPageId = null; }
  const pageId = resolveAssignedPageForDevice({
    assignments,
    pageProfileIdOf: (pid: string) => {
      try {
        return db.getPage?.(pid)?.profile_id ?? null;
      } catch {
        return null;
      }
    },
    profileId,
    deviceId: logical.id,
    firstPageId,
  });
  if (!pageId) return { reason: 'el keypad no tiene página asignada en este perfil' };
  let button: any = null;
  try {
    button = (db.getButtonsByPage?.(pageId) ?? []).find((b: any) => b.position === position) ?? null;
  } catch { button = null; }
  if (!button) return { reason: `posición ${position} vacía en la página` };
  return { target: { logical, helperDev, usage: hid, code: canon, position, pageId, profileId, button } };
}

/* ---------------- Manager (spawn + estado) ---------------- */

export interface KeypadStatusView {
  helper: { alive: boolean; version: string | null; caps: HelperCaps | null; reason: string | null };
  permissions: Record<string, { status: HelperPermStatus; hint: string | null }>;
  learning: { active: boolean; sessionId: string | null; deviceId: string | null; expiresAt: number | null };
  /** Paso 1 del wizard: escucha inocua (`swallow=false`) en no-primarios
   *  sin vincular para atribuir la primera tecla pulsada. */
  detect: { active: boolean; sessionId: string | null; expiresAt: number | null };
  safeMode: boolean;
}

export interface KeypadKeyboardView {
  id: string;
  name: string;
  cols: number;
  rows: number;
  layout_model: string | null;
  capture_mode: string | null;
  swallow: boolean;
  hw: { vid: number | null; pid: number | null; serial: string | null };
  present: boolean;
  grabbed: boolean;
  /** Last key-event timestamp (liveness); null when never seen. */
  lastSeen: number | null;
}

export interface KeypadManagerDeps {
  db?: () => DbLike;
  broadcast?: (event: string, payload: any, topic?: string) => void;
  /** Inyección canónica (por defecto: POST /api/v1/buttons/press local). */
  poster?: (buttonId: string, pressType: string, context: Record<string, unknown>) => Promise<unknown>;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => unknown;
  clearScheduled?: (t: unknown) => void;
  spawnFn?: (cmd: string[]) => any;
  binaryPath?: string | null;
  execDir?: string;
}

/** Candidatos del binario `bundeck-input` junto al daemon. */
export function helperBinaryCandidates(execDir?: string): string[] {
  const exe = process.platform === 'win32' ? 'bundeck-input.exe' : 'bundeck-input';
  const dirs: string[] = [];
  try {
    // Override explícito (dev, tests, layouts no estándar). Prefijo BUNDECK_* canónico.
    const custom = (process.env.BUNDECK_INPUT_BIN || '').trim();
    if (custom) return [custom];
  } catch { /* noop */ }
  try {
    if (execDir) dirs.push(execDir);
  } catch { /* noop */ }
  try {
    dirs.push(dirname(process.execPath));
  } catch { /* noop */ }
  try {
    // Shim estable anti-firewall (exe en la raíz): el helper versionado ya
    // no está junto al exe; se resuelve vía `active.json`. Null en dev/plano.
    const managed = managedVersionDir();
    if (managed) dirs.push(managed);
  } catch { /* noop */ }
  try {
    if (typeof import.meta.dir === 'string') {
      dirs.push(join(import.meta.dir, '..', 'helpers'));
      dirs.push(join(import.meta.dir, '..', '..', 'bin'));
      // Dev: el helper se compila en launcher/target/{debug,release}.
      dirs.push(join(import.meta.dir, '..', '..', '..', 'launcher', 'target', 'debug'));
      dirs.push(join(import.meta.dir, '..', '..', '..', 'launcher', 'target', 'release'));
    }
  } catch { /* noop */ }
  return [...new Set(dirs)].map((d) => join(d, exe));
}

export function resolveHelperBinary(execDir?: string): string | null {
  for (const c of helperBinaryCandidates(execDir)) {
    try {
      if (existsSync(c)) return c;
    } catch { /* seguir */ }
  }
  return null;
}

export class KeypadManager {
  private dbFn: () => DbLike;
  private broadcastFn: (event: string, payload: any, topic?: string) => void;
  private poster: (buttonId: string, pressType: string, context: Record<string, unknown>) => Promise<unknown>;
  private now: () => number;
  private schedule: (fn: () => void, ms: number) => unknown;
  private clearScheduled: (t: unknown) => void;
  private spawnFn: ((cmd: string[]) => any) | null;
  private binaryOverride: string | null | undefined;
  private execDir: string | undefined;

  private proc: any = null;
  private stopped = false;
  private restartTimer: unknown = null;
  private binaryPath: string | null = null;

  private hello: HelperHello | null = null;
  private seenExit = false;
  private helperDevices = new Map<string, HelperDeviceInfo>();
  private grabState = new Map<string, { ok: boolean | null }>();
  private permissions = new Map<string, { status: HelperPermStatus; hint: string | null }>();
  /** Key-event liveness per logical device id (drives Connected badge). */
  private lastKeyAt = new Map<string, number>();
  private learn: { sessionId: string; deviceId: string; expiresAt: number; timer: unknown; devs: string[] } | null = null;
  /**
   * Sesión de detección (paso 1 del wizard): `monitorDevs` son los helper
   * ids con monitor-grab activo (`swallow=false` + allowlist vacía: solo
   * escucha, sin tragar nada en ningún SO). Al parar se sueltan solo los
   * que sigan sin vincular (adoptar = el grab real toma el relevo).
   */
  private detect: { sessionId: string; expiresAt: number; timer: unknown; monitorDevs: string[] } | null = null;
  private tracker: PressTracker<string>;
  private downKeys = new Set<string>();

  constructor(deps?: KeypadManagerDeps) {
    this.dbFn = deps?.db ?? (() => new DatabaseService() as unknown as DbLike);
    this.broadcastFn = deps?.broadcast ?? ((() => {}) as any);
    this.poster = deps?.poster ?? defaultPoster;
    this.now = deps?.now ?? Date.now;
    const rawSchedule = deps?.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    this.schedule = (fn, ms) => {
      const t = rawSchedule(fn, ms);
      try {
        if (t && typeof (t as any).unref === 'function') (t as any).unref();
      } catch { /* noop */ }
      return t;
    };
    this.clearScheduled = deps?.clearScheduled ?? ((t: unknown) => clearTimeout(t as any));
    this.spawnFn = deps?.spawnFn ?? null;
    this.binaryOverride = deps?.binaryPath;
    this.execDir = deps?.execDir;
    this.tracker = new PressTracker<string>(
      (key, type) => {
        void this.fireTrackedPress(key, type);
      },
      (key) => this.keyHasDouble(key),
      { now: this.now, schedule: this.schedule, clearScheduled: this.clearScheduled },
    );
  }

  /** Conecta el WS manager real (server.ts, tras crearlo). */
  attachWs(wsManager: { broadcast: (event: string, payload: any, topic?: string) => void }): void {
    this.broadcastFn = (event, payload, topic) => {
      try {
        wsManager.broadcast(event, payload, topic);
      } catch { /* noop */ }
    };
  }

  get alive(): boolean {
    return this.proc !== null;
  }

  /* ----- ciclo de vida ----- */

  start(): void {
    this.stopped = false;
    if (this.proc) return;
    const bin = this.binaryOverride !== undefined
      ? this.binaryOverride
      : resolveHelperBinary(this.execDir);
    this.binaryPath = bin;
    if (!bin) {
      // Feature degradada: la API/WS informan el motivo sin tumbar nada.
      return;
    }
    this.spawn(bin);
  }

  stop(): void {
    this.stopped = true;
    if (this.restartTimer !== null && this.restartTimer !== undefined) {
      try { this.clearScheduled(this.restartTimer); } catch { /* noop */ }
      this.restartTimer = null;
    }
    this.stopLearn();
    this.stopDetect();
    this.tracker.reset();
    const p = this.proc;
    this.proc = null;
    this.helperDevices.clear();
    try {
      p?.kill?.();
    } catch { /* ya terminó */ }
  }

  get binPath(): string | null {
    return this.binaryPath;
  }

  isSafeMode(): boolean {
    try {
      return isSafeModeEnabled(this.dbFn() as any);
    } catch {
      return isSafeModeEnabled(null);
    }
  }

  /** ¿Bloqueada la captura de bajo nivel? (modo seguro E2E: ningún grab). */
  private captureBlocked(): boolean {
    try {
      return isInputCaptureBlocked(this.dbFn() as any);
    } catch {
      return isInputCaptureBlocked(null);
    }
  }

  /* ----- estado para API/WS ----- */

  statusView(): KeypadStatusView {
    this.checkLearnExpiry();
    this.checkDetectExpiry();
    const perms: Record<string, { status: HelperPermStatus; hint: string | null }> = {};
    for (const [area, p] of this.permissions) perms[area] = { ...p };
    return {
      helper: {
        alive: this.proc !== null,
        version: this.hello?.version ?? null,
        caps: this.hello?.caps ?? null,
        reason: this.proc !== null ? null : (this.binaryPath === null ? 'missing-binary' : (this.seenExit ? 'helper-exited' : 'not-started')),
      },
      permissions: perms,
      learning: this.learn
        ? { active: true, sessionId: this.learn.sessionId, deviceId: this.learn.deviceId, expiresAt: this.learn.expiresAt }
        : { active: false, sessionId: null, deviceId: null, expiresAt: null },
      detect: this.detect
        ? { active: true, sessionId: this.detect.sessionId, expiresAt: this.detect.expiresAt }
        : { active: false, sessionId: null, expiresAt: null },
      safeMode: this.isSafeMode(),
    };
  }

  getDetectedKeyboards(): HelperDeviceInfo[] {
    return [...this.helperDevices.values()];
  }

  getKeyboards(): KeypadKeyboardView[] {    let rows: LogicalDevice[] = [];
    try {
      rows = (this.dbFn().listDevices() ?? []).filter((r) => (r as any).kind === 'keypad');
    } catch { rows = []; }
    return rows.map((r) => {
      const size = resolveKeypadSize(r as any);
      const helperId = [...this.helperDevices.values()].find((h) =>
        matchLogicalDevice([r], h) !== null)?.id ?? null;
      const grabbed = helperId !== null && this.grabState.get(helperId)?.ok === true;
      const lastSeen = this.lastKeyAt.get(r.id) ?? null;
      // Presence drives the Connected badge: live helper enumeration wins,
      // falling back to recent key-event liveness when enumeration is stale.
      const present = helperId !== null || (lastSeen !== null && this.now() - lastSeen < KEYPAD_LIVENESS_MS);
      return {
        id: r.id,
        name: r.name,
        cols: size.cols,
        rows: size.rows,
        layout_model: (r as any).layout_model ?? null,
        capture_mode: (r as any).capture_mode ?? null,
        swallow: ((r as any).swallow ?? 1) === 1,
        hw: { vid: (r as any).hw_vid ?? null, pid: (r as any).hw_pid ?? null, serial: (r as any).hw_serial ?? null },
        present,
        grabbed,
        lastSeen,
      };
    });
  }

  isPresent(logicalId: string): boolean {
    try {
      const row = this.dbFn().getDevice(logicalId);
      if (!row || (row as any).kind !== 'keypad') return false;
      for (const h of this.helperDevices.values()) {
        if (matchLogicalDevice([row], h) !== null) return true;
      }
      const lastSeen = this.lastKeyAt.get(logicalId) ?? null;
      if (lastSeen !== null && this.now() - lastSeen < KEYPAD_LIVENESS_MS) return true;
      return false;
    } catch {
      return false;
    }
  }

  /* ----- learn ----- */

  startLearn(deviceId: string): { sessionId: string } {
    if (!deviceId || typeof deviceId !== 'string') {
      throw new Error('deviceId requerido');
    }
    let row: LogicalDevice | null = null;
    try {
      row = this.dbFn().getDevice(deviceId);
    } catch { row = null; }
    if (!row || (row as any).kind !== 'keypad') {
      throw new Error(`Keypad no encontrado: ${deviceId}`);
    }
    if (String((row as any).capture_mode ?? 'exclusive') === 'hotkey') {
      throw new Error('capture_mode hotkey no admite grabación: cambia a exclusive');
    }
    // Sin vínculo hardware la fila jamás matchea ningún aparato: el learn
    // arrancaría ok pero mudo (paso 3 que "no detecta nada"). Falla rápido
    // para que el wizard lo muestre y el usuario re-adopte (la fila
    // huérfana 00e160d6… del BlackWidow caía aquí en silencio).
    if (!hasHwBinding(row as any)) {
      throw new Error('keypad sin vínculo con hardware: re-adóptalo desde el asistente');
    }
    this.stopLearn();
    const sessionId = uuidv4();
    const expiresAt = this.now() + KEYPAD_LEARN_TIMEOUT_MS;
    const timer = this.schedule(() => {
      this.stopLearn(true);
    }, KEYPAD_LEARN_TIMEOUT_MS);
    this.learn = { sessionId, deviceId, expiresAt, timer, devs: [] };
    // La grabación necesita eventos del helper: agarra TODAS las interfaces
    // del aparato (MI_00/MI_01/… del mismo vid:pid). Con una sola, las
    // teclas de las demás interfaces se pierden en el helper (Windows
    // descarta el Raw no-grabeado y el hook pasa sin emitir). Si el
    // dispositivo aparece más tarde, el re-grab al aparecer lo cubre.
    // Durante el learn se traga TODO (sin allowlist: `swallow=true` sin
    // `usages` = tragar todas) para que las teclas en grabación NO lancen
    // acciones ni lleguen al SO: solo se emiten `input.key`/`input.learn`
    // para bindear. Al cerrar se restaura el grab normal (allowlist).
    // `devs` fija los helper ids en grabación: el match por vid/pid falla
    // cuando la lista está rancia o el id rotó (`#handle:`), así la
    // supresión de acciones en handleKey sigue funcionando.
    try {
      if (!this.captureBlocked()) {
        for (const h of [...this.helperDevices.values()]) {
          if (matchLogicalDevice([row as LogicalDevice], h) !== null) {
            this.send(cmdGrab(h.id, true));
            (this.learn as { devs: string[] }).devs.push(h.id);
          }
        }
      }
    } catch { /* sin helper visible aún: el re-grab al aparecer lo cubre */ }
    return { sessionId };
  }

  /** ¿El aparato del evento pertenece a la fila en grabación (learn)? */
  private isLearnDevice(h: HelperDeviceInfo): boolean {
    if (!this.learn) return false;
    try {
      if (this.learn.devs.includes(h.id)) return true;
      const row = this.dbFn().getDevice(this.learn.deviceId);
      if (!row || (row as any).kind !== 'keypad') return false;
      return matchLogicalDevice([row as LogicalDevice], h) !== null;
    } catch {
      return false;
    }
  }

  /** Supresión por id de helper (lista rancia / id rotado: el match falla). */
  private isLearnDevId(devId: string): boolean {
    return !!this.learn && this.learn.devs.includes(devId);
  }

  stopLearn(expired = false): { stopped: boolean } {
    if (!this.learn) return { stopped: false };
    try {
      if (this.learn.timer !== null && this.learn.timer !== undefined) {
        this.clearScheduled(this.learn.timer);
      }
    } catch { /* noop */ }
    const done = this.learn;
    this.learn = null;
    try {
      this.broadcastFn('input.learn', { session: done.sessionId, stopped: true, expired, dev: done.deviceId }, 'input');
    } catch { /* noop */ }
    // Restaura el grab normal (allowlist del layout_map) tras el swallow
    // total del learn. Best-effort: sin helper visible no hay nada que hacer.
    try {
      this.refreshGrab(done.deviceId);
    } catch { /* noop */ }
    return { stopped: true };
  }

  /** Caduca la sesión si pasó el timeout (el timer real también la cierra). */
  checkLearnExpiry(nowMs?: number): boolean {
    if (!this.learn) return false;
    if ((nowMs ?? this.now()) >= this.learn.expiresAt) {
      this.stopLearn(true);
      return true;
    }
    return false;
  }

  /* ----- detect (paso 1 del wizard) ----- */

  /**
   * Abre una sesión de detección: monitor-grabs inocuos (`swallow=false` +
   * allowlist vacía) en los dispositivos no-primarios sin fila vinculada.
   * Verificado inocuo por SO:
   * - Linux: `swallow=false` → lectura compartida SIN `EVIOCGRAB` (nada que
   *   reemitir: el kernel sigue entregando todo a las apps).
   * - Windows: `swallow=false` → Raw Input atribuye + emite sin instalar el
   *   hook `WH_KEYBOARD_LL` (el hook solo se instala con algún `swallow=true`).
   * - macOS: el tap encola y deja pasar (`wants_swallow=false` → devuelve el
   *   evento intacto).
   * La selección ocurre en el cliente con el primer `input.key`: al adoptar
   * (crear la fila) o al arrancar `learn` el grab real toma el relevo.
   * En modo seguro E2E no se envía ningún grab (la sesión sigue activa para
   * que la lista manual funcione).
   */
  startDetect(): { sessionId: string } {
    this.checkDetectExpiry();
    if (this.detect) return { sessionId: this.detect.sessionId };
    const sessionId = uuidv4();
    const expiresAt = this.now() + KEYPAD_DETECT_TIMEOUT_MS;
    const timer = this.schedule(() => {
      this.stopDetect(true);
    }, KEYPAD_DETECT_TIMEOUT_MS);
    const monitorDevs: string[] = [];
    try {
      if (!this.captureBlocked()) {
        let rows: LogicalDevice[] = [];
        try {
          rows = this.dbFn().listDevices();
        } catch { rows = []; }
        for (const h of this.helperDevices.values()) {
          if (h.isPrimary) continue;
          if (matchLogicalDevice(rows, h) !== null) continue;
          this.send(cmdGrab(h.id, false, []));
          monitorDevs.push(h.id);
        }
      }
    } catch { /* sin helper visible aún: handleDevices cubre a los nuevos */ }
    this.detect = { sessionId, expiresAt, timer, monitorDevs };
    try {
      this.broadcastFn('input.detect', { session: sessionId, active: true, expiresAt }, 'input');
    } catch { /* noop */ }
    return { sessionId };
  }

  stopDetect(expired = false): { stopped: boolean } {
    if (!this.detect) return { stopped: false };
    try {
      if (this.detect.timer !== null && this.detect.timer !== undefined) {
        this.clearScheduled(this.detect.timer);
      }
    } catch { /* noop */ }
    const done = this.detect;
    this.detect = null;
    // Suelta los monitor-grabs que sigan sin vincular. Los adoptados
    // conservan su grab real (lo re-emitió learn/start o devices/PUT).
    // El estado local se olvida: el helper ya soltó y un `devices` futuro
    // (o learn/start) re-grabea limpio en vez de fiarse de un ok rancio.
    try {
      let rows: LogicalDevice[] = [];
      try {
        rows = this.dbFn().listDevices();
      } catch { rows = []; }
      for (const id of done.monitorDevs) {
        const h = this.helperDevices.get(id);
        if (!h) {
          this.grabState.delete(id);
          continue;
        }
        if (matchLogicalDevice(rows, h) !== null) continue;
        this.send(cmdRelease(id));
        this.grabState.delete(id);
      }
    } catch { /* best-effort */ }
    try {
      this.broadcastFn('input.detect', { session: done.sessionId, stopped: true, expired, active: false }, 'input');
    } catch { /* noop */ }
    return { stopped: true };
  }

  /** Caduca la sesión si pasó el timeout (el timer real también la cierra). */
  checkDetectExpiry(nowMs?: number): boolean {
    if (!this.detect) return false;
    if ((nowMs ?? this.now()) >= this.detect.expiresAt) {
      this.stopDetect(true);
      return true;
    }
    return false;
  }

  /* ----- ingesta del helper ----- */

  /** Procesa una línea NDJSON (puro salvo efectos: tests la llaman directo). */
  ingestLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    const parsed = parseHelperLine(trimmed);
    if (parsed.error) {
      console.warn(`⚠️ keypad: línea inválida del helper (${parsed.error})`);
      return;
    }
    if (parsed.ignored || !parsed.msg) return;
    void this.handleMessage(parsed.msg);
  }

  private async handleMessage(msg: HelperMessage): Promise<void> {
    switch (msg.t) {
      case 'hello': {
        this.hello = msg.hello;
        this.send(cmdList());
        break;
      }
      case 'devices': {
        await this.handleDevices(msg.list);
        break;
      }
      case 'key': {
        await this.handleKey(msg);
        break;
      }
      case 'grab-result': {
        this.grabState.set(msg.dev, { ok: msg.ok });
        this.broadcastFn('input.devices', { list: this.devicesView() }, 'input');
        break;
      }
      case 'perm': {
        this.permissions.set(msg.area, { status: msg.status, hint: msg.hint });
        this.broadcastFn('input.perm', { area: msg.area, status: msg.status, hint: msg.hint }, 'input');
        break;
      }
    }
  }

  private async handleDevices(list: HelperDeviceInfo[]): Promise<void> {
    const prevHelpers = [...this.helperDevices.values()];
    const before = new Set(this.helperDevices.keys());
    // `isPrimary` se reenvía tal cual lo envía el helper (sin auto-marcado
    // en el helper: siempre `false`; se conserva por compatibilidad).
    this.helperDevices = new Map(list.map((d) => [d.id, d]));
    // Descubrimiento: difunde siempre (monitor de presencia de la UI).
    this.broadcastFn('input.devices', { list: this.devicesView() }, 'input');
    // Presence transitions: a bound apparatus that vanishes from the
    // helper enumeration drives the Connected badge via device.offline
    // (and device.online on return). Tombstoned hardware never matches
    // a row, so deleted devices stay silent here.
    try {
      const rows = (this.dbFn().listDevices() ?? []).filter((r) => (r as any).kind === 'keypad');
      for (const row of rows) {
        const wasPresent = prevHelpers.some((h) => matchLogicalDevice([row], h) !== null);
        const isNow = list.some((h) => matchLogicalDevice([row], h) !== null);
        if (wasPresent && !isNow) {
          this.broadcastFn('device.offline', { deviceId: row.id, online: false }, 'devices');
        } else if (!wasPresent && isNow) {
          this.broadcastFn('device.online', { deviceId: row.id, online: true }, 'devices');
        }
      }
    } catch { /* best-effort */ }
    // Re-grab al (re)aparecer: todo keypad deseado y presente sin grab.
    // Antes: backfill vid/pid en filas huérfanas que solo matchean por path.
    try {
      const rows = this.dbFn().listDevices();
      for (const h of list) {
        const row = matchLogicalDevice(rows, h);
        if (row) this.backfillRowFromHelper(row, h);
      }
    } catch { /* best-effort */ }
    for (const h of list) {
      if (!before.has(h.id) || this.grabState.get(h.id)?.ok !== true) {
        // Si el aparato (re)aparece en plena grabación de su fila, el grab
        // total (swallow-all) toma el relevo: sin esto el ensureGrab normal
        // restauraría la allowlist y las teclas volverían a lanzar acciones.
        if (this.learn && !this.captureBlocked() && this.isLearnDevice(h)) {
          this.send(cmdGrab(h.id, true));
          if (!this.learn.devs.includes(h.id)) this.learn.devs.push(h.id);
        } else {
          this.ensureGrab(h);
        }
      }
    }
    // Detección activa (paso 1 del wizard): monitor-grab inocuo para los
    // recién llegados no-primarios sin vincular (los ya presentes los cubrió
    // startDetect; en modo seguro no se toca nada).
    if (this.detect && !this.captureBlocked()) {
      let rows: LogicalDevice[] = [];
      try {
        rows = this.dbFn().listDevices();
      } catch { rows = []; }
      for (const h of list) {
        if (h.isPrimary) continue;
        if (matchLogicalDevice(rows, h) !== null) continue;
        if (this.detect.monitorDevs.includes(h.id)) continue;
        this.send(cmdGrab(h.id, false, []));
        this.detect.monitorDevs.push(h.id);
      }
    }
  }

  /** Vista de dispositivos del helper para WS/REST (contrato: {list}). */
  private devicesView(): Array<HelperDeviceInfo & { grabbed: boolean | null }> {
    return [...this.helperDevices.values()].map((d) => ({
      ...d,
      grabbed: this.grabState.get(d.id)?.ok ?? null,
    }));
  }

  /**
   * Backfill: si la fila solo matcheó por `hw_path` (base sin `#handle:`)
   * y tiene hw_vid/hw_pid nulos, persiste los del helper para que el
   * match vid:pid funcione aunque el path volátil cambie. Best-effort.
   * Tombstoned hardware is never backfilled (deleted stays deleted).
   */
  private backfillRowFromHelper(row: LogicalDevice, h: HelperDeviceInfo): void {
    try {
      const dbAny = this.dbFn() as any;
      if (typeof dbAny?.isKeypadHwForgotten === 'function' && dbAny.isKeypadHwForgotten(h)) return;
      if (typeof dbAny?.isDeviceForgotten === 'function' && dbAny.isDeviceForgotten(row.id)) return;
      const vid = (row as any).hw_vid;
      const pid = (row as any).hw_pid;
      const needsIds = vid == null || pid == null;
      if (!needsIds || h.vid === null || h.vid === undefined || h.pid === null || h.pid === undefined) return;
      // Solo si el match fue por path (no por vid:pid ya): si la fila trae
      // ids pero distintos, no se pisa (otro aparato).
      if (vid != null && pid != null && (String(vid) !== String(h.vid) || String(pid) !== String(h.pid))) return;
      const patch: Record<string, unknown> = { hw_vid: h.vid, hw_pid: h.pid };
      if (!(row as any).hw_serial && h.serial) patch.hw_serial = h.serial;
      const db = this.dbFn() as DbLike & { updateDevice?: (id: string, p: unknown) => unknown };
      if (typeof db.updateDevice !== 'function') return;
      db.updateDevice(row.id, patch);
    } catch { /* best-effort */ }
  }

  /** Pide grab si hay keypad vinculado que lo desee (capture_mode != hotkey).
   *  Sin fila vinculada NO se toca el dispositivo: sigue escribiendo con
   *  normalidad hasta que el usuario lo adopte ("Usar como BunDeck") o
   *  arranque una grabación sobre él. Trabar un teclado ajeno por defecto
   *  lo dejaría muerto sin que el usuario entienda por qué.
   *  El grab es selectivo: `usages` = teclas del layout_map efectivo
   *  (sin mapa → [] = no tragar nada, pero seguir recibiendo eventos). */
  private ensureGrab(h: HelperDeviceInfo): void {
    if (this.captureBlocked()) return; // modo seguro: neutralizar grab/hook
    let row: LogicalDevice | null = null;
    try {
      row = matchLogicalDevice(this.dbFn().listDevices(), h);
    } catch { row = null; }
    if (!row) return;
    this.backfillRowFromHelper(row, h);
    const mode = String((row as any).capture_mode ?? 'exclusive');
    if (mode === 'hotkey') return;
    const swallow = ((row as any).swallow ?? 1) === 1;
    this.send(cmdGrab(h.id, swallow, usagesForGrab(row as any)));
  }

  /**
   * Re-emite el grab de la fila lógica indicada con la allowlist actual
   * (para cambios de mapeo sin reconectar). Cubre TODAS las interfaces del
   * aparato (MI_00/MI_01/…): con una sola, las demás se pierden. Best-effort:
   * devuelve false si no hay fila keypad o no está presente. Nunca lanza.
   */
  refreshGrab(deviceId: string): boolean {
    try {
      if (!deviceId || typeof deviceId !== 'string') return false;
      let row: LogicalDevice | null = null;
      try {
        row = this.dbFn().getDevice(deviceId);
      } catch { return false; }
      if (!row || (row as any).kind !== 'keypad') return false;
      let any = false;
      for (const h of [...this.helperDevices.values()]) {
        if (matchLogicalDevice([row as LogicalDevice], h) === null) continue;
        this.ensureGrab(h);
        any = true;
      }
      return any;
    } catch {
      return false;
    }
  }

  private keyId(dev: string, usage: number): string {
    return `${dev}::${usage}`;
  }

  private async handleKey(msg: { dev: string; vid: number | null; pid: number | null; usage: number; code: string; down: boolean; ts: number }): Promise<void> {
    // El helper envía el usage completo (0x070059 = 458841): todo lo
    // interno y el WS usan el id corto (89), que es lo que entienden los
    // mapas, la allowlist y el frontend (ver `hidFromUsageId`).
    const hid = hidFromUsageId(msg.usage) ?? msg.usage;
    // Instrumentación temporal de latencia helper→daemon (misma máquina,
    // relojes comparables; solo debug, sin cambiar lógica de bind/capture).
    try {
      const dt = Date.now() - msg.ts;
      if (Number.isFinite(dt)) console.debug(`[input-latency] key dev=${msg.dev} usage=${hid} down=${msg.down} dt=${dt}ms`);
    } catch { /* nunca romper ingesta por el log */ }
    const h = this.helperDevices.get(msg.dev) ?? {
      id: msg.dev, vid: msg.vid, pid: msg.pid, serial: null,
      name: null, path: null, transport: 'unknown' as const, usages: [], isPrimary: false,
      parentName: null, mi: null, hasMouseSibling: false,
    };
    // Monitor: todo key se difunde (monitor + learn + toast "sin asignar").
    // `unassigned` solo en down: la fila vinculada existe pero el usage no
    // mapea a ninguna celda (puro, sin efectos: no auto-aprovisiona).
    // Se adjunta la identidad del aparato (vid/pid/serial/path, aditivo):
    // el wizard reconstruye el teclado aunque su lista esté rancia
    // (los ids del helper rotan con `#handle:` al reconectar).
    // Key-event liveness: a live key marks its bound row as recently seen,
    // so the Connected badge survives stale helper enumerations.
    let unassigned: boolean | undefined;
    if (msg.down) {
      try {
        const row = matchLogicalDevice(this.dbFn().listDevices(), h);
        unassigned = !!row && resolveKeypadPosition(row as any, hid, msg.code) == null;
        if (row) this.lastKeyAt.set(row.id, this.now());
      } catch {
        unassigned = undefined;
      }
    }
    this.broadcastFn('input.key', {
      dev: msg.dev, usage: hid, code: msg.code, down: msg.down,
      primary: h.isPrimary === true,
      vid: h.vid, pid: h.pid, serial: h.serial ?? null, path: h.path ?? null,
      ts: msg.ts,
      ...(unassigned === undefined ? {} : { unassigned }),
    }, 'input');
    // Learn: también se difunde el mapeo crudo (no inyecta). `down`+`ts`
    // aditivos: el wizard solo bindea en down y usa ts para debug.
    this.checkLearnExpiry();
    if (this.learn) {
      this.broadcastFn('input.learn', {
        session: this.learn.sessionId, usage: hid, code: msg.code, dev: this.learn.deviceId,
        down: msg.down, ts: msg.ts,
      }, 'input');
      // Supresión durante la grabación: las teclas del aparato en learn se
      // tragan (swallow-all en el helper) y NO ejecutan acciones. Se sigue
      // emitiendo `input.key`/`input.learn` para bindear. Otros aparatos (y
      // el monitor inocuo del paso 1 / detect) siguen intactos.
      if (this.isLearnDevId(msg.dev) || this.isLearnDevice(h)) return;
    }
    const key = this.keyId(msg.dev, hid);
    if (msg.down) {
      if (this.downKeys.has(key)) return; // auto-repeat: ignorar
      this.downKeys.add(key);
      // touch-start inmediato (solo con reglas, como el driver HW).
      await this.fireTouch({ dev: msg.dev, usage: hid, code: msg.code }, h, 'touch-start');
      this.tracker.down(key);
    } else {
      this.downKeys.delete(key);
      await this.fireTouch({ dev: msg.dev, usage: hid, code: msg.code }, h, 'touch-end');
      try {
        this.tracker.up(key);
      } catch (e) {
        console.error(`❌ keypad: error en tracker up ${key}:`, e);
      }
    }
  }

  private keyHasDouble(key: string): boolean {
    try {
      const { target } = this.resolveByKey(key) ?? {};
      return !!target && buttonHasTrigger(target.button?.data, 'double');
    } catch {
      return false;
    }
  }

  private resolveByKey(key: string): { target?: KeyTarget; reason?: string } | null {
    const sep = key.lastIndexOf('::');
    if (sep < 0) return null;
    const dev = key.slice(0, sep);
    const usage = Number(key.slice(sep + 2));
    if (!Number.isInteger(usage)) return null;
    const code = KEYPAD_USAGE_TO_CODE[usage] ?? null;
    const h = this.helperDevices.get(dev) ?? {
      id: dev, vid: null, pid: null, serial: null,
      name: null, path: null, transport: 'unknown' as const, usages: [], isPrimary: false,
      parentName: null, mi: null, hasMouseSibling: false,
    };
    try {
      return resolveKeyTarget(this.dbFn(), h, usage, code);
    } catch (e) {
      return { reason: e instanceof Error ? e.message : String(e) };
    }
  }

  private async fireTouch(
    msg: { dev: string; usage: number; code: string },
    h: HelperDeviceInfo,
    pressType: 'touch-start' | 'touch-end',
  ): Promise<void> {
    let resolved: { target?: KeyTarget; reason?: string };
    try {
      resolved = resolveKeyTarget(this.dbFn(), h, msg.usage, msg.code);
    } catch {
      return;
    }
    if (!resolved.target) return;
    if (!buttonHasTrigger(resolved.target.button?.data, pressType)) return;
    await this.inject(resolved.target, pressType);
  }

  private async fireTrackedPress(key: string, type: 'short' | 'long' | 'double'): Promise<void> {
    const resolved = this.resolveByKey(key);
    if (!resolved?.target) return;
    const { target } = resolved;
    if (!buttonHasTrigger(target.button?.data, type)) return;
    await this.inject(target, type);
  }

  /**
   * Inyección canónica: POST /api/v1/buttons/press interno con el deviceId
   * del keypad (misma ruta que la web y el Stream Deck HW).
   */
  private async inject(target: KeyTarget, pressType: string): Promise<void> {
    const context = {
      buttonId: target.button.id,
      pageId: target.pageId,
      profileId: target.profileId,
      position: target.position,
      source: 'keypad',
      deviceId: target.logical.id,
      deviceName: target.logical.name,
      usage: target.usage,
      code: target.code,
    };
    try {
      await this.poster(target.button.id, pressType, {
        ...context,
        timestamp: this.now(),
      });
    } catch (e) {
      console.error(`❌ keypad: press falló (keypad=${target.logical.id} pos=${target.position}):`, e instanceof Error ? e.message : e);
    }
  }

  /* ----- stdio ----- */

  private send(cmd: DaemonCommand): void {
    const p = this.proc;
    if (!p) return;
    try {
      const line = `${JSON.stringify(cmd)}\n`;
      const stdin: any = p.stdin;
      if (typeof stdin?.write === 'function') {
        const w = stdin.write(line);
        if (w && typeof w.then === 'function') {
          w.catch(() => { /* helper muerto: lo recoge el watcher */ });
        }
      } else if (stdin && typeof stdin.write === 'function') {
        stdin.write(line);
      }
    } catch { /* helper muerto: lo recoge el watcher */ }
  }

  private spawn(bin: string): void {
    const build = this.spawnFn ?? ((cmd: string[]) =>
      Bun.spawn(cmd as any, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] } as any));
    let proc: any;
    try {
      proc = build([bin]);
    } catch (e) {
      console.warn(`⚠️ keypad: no se pudo lanzar ${bin}:`, e instanceof Error ? e.message : e);
      this.proc = null;
      this.seenExit = true;
      return;
    }
    this.proc = proc;
    this.seenExit = false;
    try {
      const w = this.send.bind(this);
      void w(cmdList());
    } catch { /* noop */ }
    // Lector NDJSON en segundo plano (nunca bloquea el arranque).
    void this.readLoop(proc).catch((e) => {
      console.warn('⚠️ keypad: fin del lector del helper:', e instanceof Error ? e.message : e);
    });
    // El helper loguea a stderr (grab/release, hook, cada tecla no
    // correlacionada): si nadie lo drena, la tubería se llena y el helper se
    // bloquea en el `eprintln` (el hook LL corre en su hilo principal).
    // Se drena siempre, limitando las líneas ruidosas por tecla.
    void this.readStderrLoop(proc).catch((e) => {
      console.warn('⚠️ keypad: fin del lector stderr del helper:', e instanceof Error ? e.message : e);
    });
    // Supervisión: si el helper muere, reintentar (salvo stop explícito).
    void (async () => {
      try {
        await proc.exited;
      } catch { /* noop */ }
      if (this.proc !== proc) return; // ya reemplazado/parado
      this.proc = null;
      this.seenExit = true;
      this.helperDevices.clear();
      this.tracker.reset();
      try {
        this.broadcastFn('input.devices', { list: [] }, 'input');
      } catch { /* noop */ }
      if (!this.stopped) {
        console.warn(`⚠️ keypad: el helper terminó; reintentando en ${HELPER_RESTART_MS}ms`);
        this.restartTimer = this.schedule(() => {
          this.restartTimer = null;
          if (!this.stopped) this.start();
        }, HELPER_RESTART_MS);
      }
    })();
  }

  private async readLoop(proc: any): Promise<void> {
    const stream = proc.stdout;
    if (!stream || typeof stream.getReader !== 'function') return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          this.ingestLine(line);
        }
      }
      if (buf.trim()) this.ingestLine(buf);
    } finally {
      try { reader.releaseLock(); } catch { /* noop */ }
    }
  }

  /**
   * Drena el stderr del helper al log del daemon (prefijo `[helper]`).
   * Las líneas por tecla del hook (`hook pasa…`/`tragada…`) se limitan a
   * 1 cada 10 s con contador para no inundar; el resto (grab/release,
   * `hook LL instalado/no instalado`, errores Raw) siempre se registra:
   * son la señal para diagnosticar un hook muerto o bloqueado.
   */
  private helperNoisyLast = 0;
  private helperNoisySkipped = 0;

  private logHelperLine(line: string): void {
    const msg = line.replace(/\r$/, '');
    if (!msg.trim()) return;
    if (/hook (pasa|tragada)|sin raw coincidente|ambiguo/.test(msg)) {
      const now = this.now();
      this.helperNoisySkipped++;
      if (now - this.helperNoisyLast < 10_000) return;
      const n = this.helperNoisySkipped;
      this.helperNoisySkipped = 0;
      this.helperNoisyLast = now;
      console.warn(`⚠️ keypad: [helper] ${msg}${n > 1 ? ` (+${n - 1} similares)` : ''}`);
      return;
    }
    console.warn(`⚠️ keypad: [helper] ${msg}`);
  }

  private async readStderrLoop(proc: any): Promise<void> {
    const stream = proc?.stderr;
    if (!stream || typeof stream.getReader !== 'function') return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          this.logHelperLine(line);
        }
      }
      if (buf.trim()) this.logHelperLine(buf);
    } finally {
      try { reader.releaseLock(); } catch { /* noop */ }
    }
  }
}

async function defaultPoster(buttonId: string, pressType: string, context: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`http://localhost:${API_PORT}/api/v1/buttons/press`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ buttonId, pressType, context }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`POST /buttons/press → ${res.status} ${text.slice(0, 200)}`);
  }
  return res.json().catch(() => ({}));
}

/** Singleton del daemon (server.ts lo arranca; la API lo consulta). */
export const keypadManager = new KeypadManager();

/** Solo tests: manager aislado con deps inyectadas. */
export function createKeypadManagerForTests(deps?: KeypadManagerDeps): KeypadManager {
  return new KeypadManager(deps);
}
