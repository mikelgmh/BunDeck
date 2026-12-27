/**
 * keypad-manager.ts — Daemon core for external keypads/numpads
 * ("Stream Deck without screens").
 *
 * Supervises the `bundeck-input` helper (binary next to the daemon) over stdio
 * with the frozen NDJSON protocol:
 *
 * Helper→daemon (one JSON line per message):
 *   {"t":"hello","helper":"bundeck-input","version":"0.1.0","caps":{...}}
 *   {"t":"devices","list":[{id,vid,pid,serial,name,path,transport,usages,isPrimary,parentName,mi,hasMouseSibling}]}
 *   {"t":"key","dev":"<id>","vid":0,"pid":0,"usage":458810,"code":"Numpad1","down":true,"ts":123456}
 *   {"t":"grab-result","dev":"<id>","ok":true}
 *   {"t":"perm","area":"input-monitoring|evdev-open|hook","status":"granted|denied|unknown","hint":"…"}
 * (`parentName`/`mi`/`hasMouseSibling`: real name + MI interface no. +
 * mouse sibling. `isPrimary` is sent by the helper (always `false`: no
 * auto-marking) and the daemon forwards it as-is.)
 * Daemon→helper:
 *   {"c":"list"}, {"c":"grab","dev":"<id>","swallow":true,"usages":[89,90]},
 *   {"c":"release","dev":"<id>"}, {"c":"ping"}
 * (optional `usages`: only swallow those HID usages. Absent = legacy
 * —swallow everything if swallow=true—. Present, even [], = swallow only
 * the listed ones; [] swallows nothing but keeps receiving events for
 * monitor/learn. WS `input.key` adds `primary` exactly as from the helper.)
 *
 * There is no "primary keyboard" concept: the helper does not auto-mark
 * (always `false`) and there is no setting or endpoint to mark it.
 *
 * Responsibilities: spawn/supervision with retry, NDJSON parsing,
 * device registration (auto-provisions `devices` rows kind=keypad),
 * grab/release + re-grab when the device reappears, learn sessions with 30 s timeout,
 * usage→position resolution (layout_map or the numpad's default map of
 * 17 keys in 4×5) and injection into the canonical pipeline
 * POST /api/v1/buttons/press with the keypad's deviceId.
 *
 * Without binary: degraded feature with clear status (never takes down the daemon).
 * In E2E safe mode (see e2e-safe.ts): no grab/hook is sent.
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

/* ---------------- Protocol (pure, testable) ---------------- */

export const KEYPAD_LEARN_TIMEOUT_MS = 30_000;
/** Timeout for key-event liveness: a bound row with a recent key counts as
 *  connected even if the helper enumeration is momentarily stale. */
export const KEYPAD_LIVENESS_MS = 60_000;
/** Detection-mode timeout (wizard step 1): harmless listening with
 *  `swallow=false` monitor-grabs until the user presses a key. */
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
   * Whatever the helper says (always `false`: there is no auto-marking nor
   * "primary keyboard" concept). Forwarded as-is.
   */
  isPrimary: boolean;
  /** Parent composite's friendly name (may coincide with `name`). */
  parentName: string | null;
  /** MI_xx interface no. (`null` if not applicable). */
  mi: number | null;
  /** The same composite also exposes a mouse collection. */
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
 * Parses one NDJSON line from the helper. Returns `{ ignored: true }` for
 * unknown types (forward-compat) and `{ error }` for invalid lines.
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
          // No auto-marking: forwarded exactly as the helper sends it.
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
      // The helper sends the full usage (0x070059); the canonical code
      // lives in the short-id table (see `hidFromUsageId`).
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

/** Builders for daemon→helper commands (pure, byte-exact to the contract). */
export const cmdList = (): DaemonCommand => ({ c: 'list' });
export const cmdGrab = (dev: string, swallow: boolean, usages?: number[]): DaemonCommand =>
  usages === undefined ? { c: 'grab', dev, swallow } : { c: 'grab', dev, swallow, usages };
export const cmdRelease = (dev: string): DaemonCommand => ({ c: 'release', dev });
export const cmdPing = (): DaemonCommand => ({ c: 'ping' });

/**
 * Allowlist of HID usages to swallow for a keypad: numeric keys of the
 * effective `layout_map` (via `parseLayoutMap`, which tolerates object or JSON;
 * canonical-code keys —e.g. `F13`— resolve to their usage).
 * No custom map → `[]` (swallow nothing but keep receiving
 * events for monitor/learn). Sorted and deduplicated.
 *
 * Keys are normalized with `hidFromUsageId`: old maps with
 * full usages (`"458841"` / `"0x70059"`, from the step-3 scaling bug)
 * heal to their short id at runtime without migrating the DB.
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

/* ---------------- Resolution (pure except for db access) ---------------- */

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

/** Stable logical-row id for a helper device. */
export function logicalIdForHelper(helperId: string): string {
  const safe = String(helperId).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48);
  return `keypad-${safe}`;
}

/**
 * Pairs a helper device with its logical row: first by
 * exact serial (vid+pid+serial), then by vid+pid (row without serial),
 * then by hw_path (base without the volatile `#handle:` suffix).
 */
/**
 * Does the logical row have any link to the hardware? (vid, pid, serial or
 * path). After an unlink they are all null and the row is orphaned: without this,
 * `startLearn` started ok but mute. Mirror of the frontend's `hasHwBinding`
 * (`web/src/composables/useKeypads.ts`).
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
  // Final volatile `#<hex>` suffix without `{` or `\`: trimmed; the GUIDs
  // `#{...}` in HID paths are kept.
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
 * Pairs a helper device with its logical row: first by
 * exact serial (vid+pid+serial), then by vid+pid (row without serial),
 * then by hw_path (base without the volatile `#handle:` suffix).
 *
 * Ids are compared numerically: the column is INTEGER but SQLite is
 * dynamically typed and an old backup may store them as TEXT
 * (`'5426'`); with strict `===` that row never matched, no grab was made
 * and recording died silently. `serial` is compared as trimmed text
 * (empty = absent, same as `null`).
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
 * Resolves usage/code → {logical row, position, page, button}.
 * Creates the logical row (kind=keypad) if there is no match. Returns
 * `{ reason }` when there is nothing executable (no exception).
 */
export function resolveKeyTarget(
  db: DbLike,
  helperDev: HelperDeviceInfo,
  usage: number,
  code?: string | null,
): { target?: KeyTarget; reason?: string } {
  // The helper sends the full usage (0x070059): everything internal
  // (maps, allowlist, broadcast) uses the short id.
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
      // Race: another hello created it between the list and the insert.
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

/* ---------------- Manager (spawn + state) ---------------- */

export interface KeypadStatusView {
  helper: { alive: boolean; version: string | null; caps: HelperCaps | null; reason: string | null };
  permissions: Record<string, { status: HelperPermStatus; hint: string | null }>;
  learning: { active: boolean; sessionId: string | null; deviceId: string | null; expiresAt: number | null };
  /** Wizard step 1: harmless listening (`swallow=false`) on unbound
   *  non-primary devices to attribute the first key pressed. */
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
  /** Canonical injection (default: local POST /api/v1/buttons/press). */
  poster?: (buttonId: string, pressType: string, context: Record<string, unknown>) => Promise<unknown>;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => unknown;
  clearScheduled?: (t: unknown) => void;
  spawnFn?: (cmd: string[]) => any;
  binaryPath?: string | null;
  execDir?: string;
}

/** Candidate paths for the `bundeck-input` binary next to the daemon. */
export function helperBinaryCandidates(execDir?: string): string[] {
  const exe = process.platform === 'win32' ? 'bundeck-input.exe' : 'bundeck-input';
  const dirs: string[] = [];
  try {
    // Explicit override (dev, tests, non-standard layouts). Canonical BUNDECK_* prefix.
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
    // Stable anti-firewall shim (exe at the root): the versioned helper is
    // no longer next to the exe; resolved via `active.json`. Null in dev/flat layout.
    const managed = managedVersionDir();
    if (managed) dirs.push(managed);
  } catch { /* noop */ }
  try {
    if (typeof import.meta.dir === 'string') {
      dirs.push(join(import.meta.dir, '..', 'helpers'));
      dirs.push(join(import.meta.dir, '..', '..', 'bin'));
      // Dev: the helper is built under launcher/target/{debug,release}.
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
    } catch { /* continue */ }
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
   * Detection session (wizard step 1): `monitorDevs` are the helper
   * ids with an active monitor-grab (`swallow=false` + empty allowlist: it only
   * listens, swallowing nothing on any OS). On stop, only those still
   * unbound are released (adopting = the real grab takes over).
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

  /** Connects the real WS manager (server.ts, after creating it). */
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

  /* ----- lifecycle ----- */

  start(): void {
    this.stopped = false;
    if (this.proc) return;
    const bin = this.binaryOverride !== undefined
      ? this.binaryOverride
      : resolveHelperBinary(this.execDir);
    this.binaryPath = bin;
    if (!bin) {
      // Degraded feature: the API/WS report the reason without taking anything down.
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
    } catch { /* already finished */ }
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

  /** Is low-level capture blocked? (E2E safe mode: no grabs). */
  private captureBlocked(): boolean {
    try {
      return isInputCaptureBlocked(this.dbFn() as any);
    } catch {
      return isInputCaptureBlocked(null);
    }
  }

  /* ----- state for API/WS ----- */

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
    // Without a hardware link the row never matches any device: learn would
    // start ok but mute (step 3 that "detects nothing"). Fail fast
    // so the wizard shows it and the user re-adopts (the orphan row
    // 00e160d6… from the BlackWidow fell into this silently).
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
    // Recording needs helper events: grab ALL the device's interfaces
    // (MI_00/MI_01/… of the same vid:pid). With only one, keys from
    // the other interfaces are lost in the helper (Windows
    // discards ungrabbed Raw input and the hook passes through without emitting). If the
    // device appears later, the re-grab on appearance covers it.
    // During learn EVERYTHING is swallowed (no allowlist: `swallow=true` without
    // `usages` = swallow all) so keys being recorded do NOT trigger
    // actions nor reach the OS: only `input.key`/`input.learn` are emitted
    // for binding. On close the normal grab (allowlist) is restored.
    // `devs` pins the helper ids being recorded: the vid/pid match fails
    // when the list is stale or the id rotated (`#handle:`), so action
    // suppression in handleKey keeps working.
    try {
      if (!this.captureBlocked()) {
        for (const h of [...this.helperDevices.values()]) {
          if (matchLogicalDevice([row as LogicalDevice], h) !== null) {
            this.send(cmdGrab(h.id, true));
            (this.learn as { devs: string[] }).devs.push(h.id);
          }
        }
      }
    } catch { /* no helper visible yet: the re-grab on appearance covers it */ }
    return { sessionId };
  }

  /** Does the event's device belong to the row being recorded (learn)? */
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

  /** Suppression by helper id (stale list / rotated id: the match fails). */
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
    // Restores the normal grab (layout_map allowlist) after the learn
    // swallow-all. Best-effort: with no helper visible there is nothing to do.
    try {
      this.refreshGrab(done.deviceId);
    } catch { /* noop */ }
    return { stopped: true };
  }

  /** Expires the session if the timeout passed (the real timer also closes it). */
  checkLearnExpiry(nowMs?: number): boolean {
    if (!this.learn) return false;
    if ((nowMs ?? this.now()) >= this.learn.expiresAt) {
      this.stopLearn(true);
      return true;
    }
    return false;
  }

  /* ----- detect (wizard step 1) ----- */

  /**
   * Opens a detection session: harmless monitor-grabs (`swallow=false` +
   * empty allowlist) on non-primary devices with no linked row.
   * Verified harmless per OS:
   * - Linux: `swallow=false` → shared read WITHOUT `EVIOCGRAB` (nothing to
   *   re-emit: the kernel keeps delivering everything to apps).
   * - Windows: `swallow=false` → Raw Input attributes + emits without installing the
   *   `WH_KEYBOARD_LL` hook (the hook is only installed with some `swallow=true`).
   * - macOS: the tap queues and passes through (`wants_swallow=false` → returns the
   *   event intact).
   * Selection happens on the client with the first `input.key`: on adopting
   * (creating the row) or starting `learn` the real grab takes over.
   * In E2E safe mode no grab is sent (the session stays active so
   * the manual list works).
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
    } catch { /* no helper visible yet: handleDevices covers new devices */ }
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
    // Releases the monitor-grabs that are still unbound. Adopted ones
    // keep their real grab (re-emitted by learn/start or devices/PUT).
    // Local state is forgotten: the helper already released and a future `devices`
    // (or learn/start) re-grabs cleanly instead of trusting a stale ok.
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

  /** Expires the session if the timeout passed (the real timer also closes it). */
  checkDetectExpiry(nowMs?: number): boolean {
    if (!this.detect) return false;
    if ((nowMs ?? this.now()) >= this.detect.expiresAt) {
      this.stopDetect(true);
      return true;
    }
    return false;
  }

  /* ----- helper ingestion ----- */

  /** Processes one NDJSON line (pure except for effects: tests call it directly). */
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
    // `isPrimary` is forwarded exactly as the helper sends it (no auto-marking
    // in the helper: always `false`; kept for compatibility).
    this.helperDevices = new Map(list.map((d) => [d.id, d]));
    // Discovery: always broadcast (UI presence monitor).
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
    // Re-grab on (re)appearance: every wanted, present keypad without a grab.
    // Before that: vid/pid backfill on orphan rows that only match by path.
    try {
      const rows = this.dbFn().listDevices();
      for (const h of list) {
        const row = matchLogicalDevice(rows, h);
        if (row) this.backfillRowFromHelper(row, h);
      }
    } catch { /* best-effort */ }
    for (const h of list) {
      if (!before.has(h.id) || this.grabState.get(h.id)?.ok !== true) {
        // If the device (re)appears mid-recording of its row, the
        // swallow-all grab takes over: without this the normal ensureGrab
        // would restore the allowlist and keys would trigger actions again.
        if (this.learn && !this.captureBlocked() && this.isLearnDevice(h)) {
          this.send(cmdGrab(h.id, true));
          if (!this.learn.devs.includes(h.id)) this.learn.devs.push(h.id);
        } else {
          this.ensureGrab(h);
        }
      }
    }
    // Active detection (wizard step 1): harmless monitor-grab for
    // newly arrived unbound non-primaries (those already present were covered by
    // startDetect; in safe mode nothing is touched).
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

  /** Helper device view for WS/REST (contract: {list}). */
  private devicesView(): Array<HelperDeviceInfo & { grabbed: boolean | null }> {
    return [...this.helperDevices.values()].map((d) => ({
      ...d,
      grabbed: this.grabState.get(d.id)?.ok ?? null,
    }));
  }

  /**
   * Backfill: if the row only matched by `hw_path` (base without `#handle:`)
   * and has null hw_vid/hw_pid, persist the helper's so the
   * vid:pid match works even if the volatile path changes. Best-effort.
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
      // Only if the match was by path (not already by vid:pid): if the row has
      // ids but different ones, do not overwrite (another device).
      if (vid != null && pid != null && (String(vid) !== String(h.vid) || String(pid) !== String(h.pid))) return;
      const patch: Record<string, unknown> = { hw_vid: h.vid, hw_pid: h.pid };
      if (!(row as any).hw_serial && h.serial) patch.hw_serial = h.serial;
      const db = this.dbFn() as DbLike & { updateDevice?: (id: string, p: unknown) => unknown };
      if (typeof db.updateDevice !== 'function') return;
      db.updateDevice(row.id, patch);
    } catch { /* best-effort */ }
  }

  /** Requests a grab if there is a linked keypad that wants it (capture_mode != hotkey).
   *  With no linked row the device is NOT touched: it keeps typing
   *  normally until the user adopts it ("Usar como BunDeck") or
   *  starts a recording on it. Locking someone else's keyboard by default
   *  would leave it dead without the user understanding why.
   *  The grab is selective: `usages` = effective layout_map keys
   *  (no map → [] = swallow nothing, but keep receiving events). */
  private ensureGrab(h: HelperDeviceInfo): void {
    if (this.captureBlocked()) return; // safe mode: neutralize grab/hook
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
   * Re-emits the grab of the given logical row with the current allowlist
   * (for mapping changes without reconnecting). Covers ALL of the device's
   * interfaces (MI_00/MI_01/…): with only one, the others are lost. Best-effort:
   * returns false if there is no keypad row or it is not present. Never throws.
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
    // The helper sends the full usage (0x070059 = 458841): everything
    // internal and the WS use the short id (89), which is what the
    // maps, allowlist and frontend understand (see `hidFromUsageId`).
    const hid = hidFromUsageId(msg.usage) ?? msg.usage;
    // Temporary helper→daemon latency instrumentation (same machine,
    // comparable clocks; debug only, without changing bind/capture logic).
    try {
      const dt = Date.now() - msg.ts;
      if (Number.isFinite(dt)) console.debug(`[input-latency] key dev=${msg.dev} usage=${hid} down=${msg.down} dt=${dt}ms`);
    } catch { /* never break ingestion because of the log */ }
    const h = this.helperDevices.get(msg.dev) ?? {
      id: msg.dev, vid: msg.vid, pid: msg.pid, serial: null,
      name: null, path: null, transport: 'unknown' as const, usages: [], isPrimary: false,
      parentName: null, mi: null, hasMouseSibling: false,
    };
    // Monitor: every key is broadcast (monitor + learn + "sin asignar" toast).
    // `unassigned` only on down: the linked row exists but the usage does not
    // map to any cell (pure, no side effects: it does not auto-provision).
    // The device identity is attached (vid/pid/serial/path, additive):
    // the wizard rebuilds the keyboard even if its list is stale
    // (helper ids rotate with `#handle:` on reconnect).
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
    // Learn: the raw mapping is also broadcast (it does not inject). Additive `down`+`ts`:
    // the wizard only binds on down and uses ts for debug.
    this.checkLearnExpiry();
    if (this.learn) {
      this.broadcastFn('input.learn', {
        session: this.learn.sessionId, usage: hid, code: msg.code, dev: this.learn.deviceId,
        down: msg.down, ts: msg.ts,
      }, 'input');
      // Suppression during recording: keys from the device in learn are
      // swallowed (swallow-all in the helper) and do NOT run actions. Emission of
      // `input.key`/`input.learn` continues for binding. Other devices (and
      // the harmless step-1 / detect monitor) stay untouched.
      if (this.isLearnDevId(msg.dev) || this.isLearnDevice(h)) return;
    }
    const key = this.keyId(msg.dev, hid);
    if (msg.down) {
      if (this.downKeys.has(key)) return; // auto-repeat: ignore
      this.downKeys.add(key);
      // immediate touch-start (only with rules, like the HW driver).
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
   * Canonical injection: internal POST /api/v1/buttons/press with the
   * keypad's deviceId (same route as the web and the HW Stream Deck).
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
          w.catch(() => { /* dead helper: the watcher picks it up */ });
        }
      } else if (stdin && typeof stdin.write === 'function') {
        stdin.write(line);
      }
    } catch { /* dead helper: the watcher picks it up */ }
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
    // NDJSON reader in the background (never blocks startup).
    void this.readLoop(proc).catch((e) => {
      console.warn('⚠️ keypad: fin del lector del helper:', e instanceof Error ? e.message : e);
    });
    // The helper logs to stderr (grab/release, hook, each uncorrelated
    // key): if nobody drains it, the pipe fills up and the helper
    // blocks on `eprintln` (the LL hook runs on its main thread).
    // Always drained, rate-limiting the noisy per-key lines.
    void this.readStderrLoop(proc).catch((e) => {
      console.warn('⚠️ keypad: fin del lector stderr del helper:', e instanceof Error ? e.message : e);
    });
    // Supervision: if the helper dies, retry (unless explicitly stopped).
    void (async () => {
      try {
        await proc.exited;
      } catch { /* noop */ }
      if (this.proc !== proc) return; // already replaced/stopped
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
   * Drains the helper's stderr into the daemon log (prefix `[helper]`).
   * Per-key hook lines (`hook pasa…`/`tragada…`) are limited to
   * 1 every 10 s with a counter so as not to flood; the rest (grab/release,
   * `hook LL instalado/no instalado`, Raw errors) is always logged:
   * they are the signal to diagnose a dead or blocked hook.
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

/** Daemon singleton (server.ts starts it; the API queries it). */
export const keypadManager = new KeypadManager();

/** Tests only: isolated manager with injected deps. */
export function createKeypadManagerForTests(deps?: KeypadManagerDeps): KeypadManager {
  return new KeypadManager(deps);
}
