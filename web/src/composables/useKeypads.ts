/**
 * useKeypads - External keyboards/numpads ("screenless Stream Deck").
 *
 * Frozen contract with the daemon (if something does not exist yet in dev, the
 * component tolerates it and leaves clear TODOs):
 * - GET /api/v1/input/keyboards -> {keyboards:[{id,vid,pid,serial,name,path,transport,usages,parentName,mi,hasMouseSibling}], helper:{alive,version,caps}, permissions:{area:status}}
 * - POST /api/v1/input/learn/start {deviceId} -> {ok, sessionId}
 * - POST /api/v1/input/learn/stop
 * - POST /api/v1/input/detect/start -> {ok, sessionId} (wizard step 1:
 *   harmless `swallow=false` monitor-grabs; selection happens client-side)
 * - POST /api/v1/input/detect/stop
 * - GET /api/v1/input/status
 * - WS: `input.key` {dev,usage,code,down,unassigned?,primary?,vid?,pid?,serial?,path?}, `input.devices` {list},
 *        `input.learn` {session,usage,code,dev}, `input.perm` {...}
 *   (`primary` arrives as-is from the helper -always `false`, no auto-mark-;
 *   absent in old payloads: treated as non-primary, no toast).
 *   (`vid/pid/serial/path` are attached by the daemon from the device: the wizard
 *   rebuilds identity even if its list is stale -helper ids
 *   rotate with `#handle:` on reconnect-; absent in old payloads.)
 * - Logical device kind 'keypad' with hw_vid/hw_pid/hw_serial,
 *   capture_mode ('exclusive'|'shared'|'hotkey'), swallow (bool),
 *   layout_model + layout_map (JSON usage->position).
 *
 * This file only holds types, constants and pure functions (+ thin
 * fetch wrappers injecting `req`) so the logic is testable in jsdom.
 */

export type CaptureMode = 'exclusive' | 'shared' | 'hotkey'
export type KeypadTransport = 'usb' | 'bt' | '2.4g' | 'unknown'

export interface InputKeyboard {
  id: string
  vid: string | number | null
  pid: string | number | null
  serial: string | null
  name: string
  path: string | null
  transport: KeypadTransport | string
  usages: number[]
  /** Parent composite friendly name (may match `name`). */
  parentName: string | null
  /** MI_xx interface number (`null` if n/a). */
  mi: number | null
  /** The same VID:PID exposes a mouse-class collection. */
  hasMouseSibling: boolean
}

export interface InputHelper {
  alive: boolean
  version: string | null
  caps: string[]
}

export type PermStatus = 'granted' | 'denied' | 'unknown' | 'required' | string

export interface KeypadPatch {
  name?: string
  cols?: number | null
  rows?: number | null
  hw_path?: string | null
  hw_vid?: string | null
  hw_pid?: string | null
  hw_serial?: string | null
  capture_mode?: CaptureMode | null
  swallow?: boolean | null
  layout_model?: string | null
  layout_map?: Record<string, number> | null
}

/** Input subsystem WS events (frozen names). */
export const INPUT_WS = {
  KEY: 'input.key',
  DEVICES: 'input.devices',
  LEARN: 'input.learn',
  PERM: 'input.perm',
} as const

/** Default geometry when creating a keypad: 4x5 (classic). */
export const DEFAULT_KEYPAD_COLS = 4
export const DEFAULT_KEYPAD_ROWS = 5
export const DEFAULT_KEYPAD_MODEL = 'generic-17'

/** Daemon known models (`keypad_models` seed, migration 12). */
export const KEYPAD_MODEL_SIZES: Record<string, { cols: number; rows: number }> = {
  'generic-17': { cols: 4, rows: 5 },
  'generic-18': { cols: 3, rows: 6 },
  'macropad-12': { cols: 3, rows: 4 },
  'macropad-6': { cols: 3, rows: 2 },
  'fpad-12': { cols: 4, rows: 3 },
}

/** Known model for a geometry, or null (size ruled by cols/rows). */
export function modelForSize(cols: number, rows: number): string | null {
  for (const [id, s] of Object.entries(KEYPAD_MODEL_SIZES)) {
    if (s.cols === cols && s.rows === rows) return id
  }
  return null
}

/** Visible timeout of the recording wizard (ms). */
export const LEARN_TIMEOUT_MS = 30_000
/** Detection-mode timeout (step 1: harmless listening until a key is pressed). */
export const DETECT_TIMEOUT_MS = 60_000

/** Step-2 geometry presets (same order as the mockup). */
export interface LayoutPreset {
  cols: number
  rows: number
}
export const LAYOUT_PRESETS: LayoutPreset[] = [
  { cols: 4, rows: 5 },
  { cols: 4, rows: 4 },
  { cols: 3, rows: 3 },
  { cols: 6, rows: 3 },
]

/** Sanitizes a geometry to the wizard limits (1-12 cols, 1-8 rows). */
export function clampLayout(cols: unknown, rows: unknown): { cols: number; rows: number } {
  const clean = (v: unknown, dflt: number, max: number): number => {
    if (v === null || v === undefined || v === '') return dflt
    const n = Math.trunc(Number(v))
    if (!Number.isFinite(n)) return dflt
    return Math.min(max, Math.max(1, n))
  }
  return { cols: clean(cols, DEFAULT_KEYPAD_COLS, 12), rows: clean(rows, DEFAULT_KEYPAD_ROWS, 8) }
}

// ---------------------------------------------------------------------------
// HID usages (page 0x07): pure helpers
// ---------------------------------------------------------------------------

/** "0x04" - canonical form of layout_map keys. */
export function usageKey(u: number): string {
  const n = Math.trunc(Number(u))
  if (!Number.isFinite(n) || n < 0) return '0x00'
  return `0x${n.toString(16).toUpperCase().padStart(2, '0')}`
}

/**
 * Accepts "0x04", "0X4", "4" or a number; null if not a valid usage.
 *
 * The helper sends the FULL 32-bit usage (`0x07 << 16 | id`, e.g.
 * `458841` = Numpad1), but maps and grab use the short id (89):
 * normalization happens here (`458841` -> `89`, `"0x70059"` -> `89`). Without this,
 * step 3 silently ignored ALL real keys (`null` -> return).
 */
export function parseUsage(v: unknown): number | null {
  let n: number | null = null
  if (typeof v === 'number' && Number.isFinite(v)) {
    n = Math.trunc(v)
  } else if (typeof v === 'string') {
    const t = v.trim()
    if (!t) return null
    n = /^0x/i.test(t) ? Number.parseInt(t, 16) : Number.parseInt(t, 10)
    if (!Number.isFinite(n)) return null
    n = Math.trunc(n)
  } else {
    return null
  }
  if (n < 0 || n > 0xffffffff) return null
  // Keyboard/Keypad page (0x07): drop the page, keep the id.
  if (n > 0xffff) {
    if ((n >>> 16) === 0x07) return n & 0xffff
    return null
  }
  return n
}

/** Normalizes a raw layout_map (keys to "0x..", values to integers). */
export function normalizeLayoutMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, number> = {}
  for (const [k, val] of Object.entries(raw as Record<string, unknown>)) {
    const u = parseUsage(k)
    const p = typeof val === 'number' ? val : Number.parseInt(String(val), 10)
    if (u === null || !Number.isFinite(p) || p < 0) continue
    out[usageKey(u)] = Math.trunc(p)
  }
  return out
}

export function positionForUsage(map: Record<string, number>, usage: number): number | null {
  const p = map[usageKey(usage)]
  return Number.isInteger(p) ? p : null
}

export function usageForPosition(map: Record<string, number>, pos: number): number | null {
  for (const [k, p] of Object.entries(map)) {
    if (p === pos) return parseUsage(k)
  }
  return null
}

/** First unmapped cell (0..total-1); null if the map is complete. */
export function nextFreePosition(map: Record<string, number>, total: number): number | null {
  const used = new Set(Object.values(map))
  for (let i = 0; i < total; i++) {
    if (!used.has(i)) return i
  }
  return null
}

export interface BindingResult {
  map: Record<string, number>
  /** The key was already linked in another cell: it moves (re-grab). */
  movedFrom: number | null
  /** The cell already had another key: it ends up evicted. */
  evictedUsage: number | null
}

/**
 * Links `usage` -> `pos` over a copy of the map.
 * - If the usage was already in another cell, it moves (warns, no duplicate).
 * - If the cell had another usage, that one becomes unassigned (warns).
 */
export function applyBinding(
  map: Record<string, number>,
  usage: number,
  pos: number,
): BindingResult {
  const next: Record<string, number> = { ...map }
  const key = usageKey(usage)
  const prev = Object.prototype.hasOwnProperty.call(next, key) ? next[key] : null
  const movedFrom = typeof prev === 'number' && prev !== pos ? prev : null
  let evictedUsage: number | null = null
  for (const [k, p] of Object.entries(next)) {
    if (p === pos && k !== key) {
      evictedUsage = parseUsage(k)
      delete next[k]
    }
  }
  next[key] = pos
  return { map: next, movedFrom, evictedUsage }
}

/** Removes a cell's binding (if any). Returns copy + freed usage. */
export function clearPosition(
  map: Record<string, number>,
  pos: number,
): { map: Record<string, number>; freed: number | null } {
  const next: Record<string, number> = { ...map }
  let freed: number | null = null
  for (const [k, p] of Object.entries(next)) {
    if (p === pos) {
      freed = parseUsage(k)
      delete next[k]
    }
  }
  return { map: next, freed }
}

// ---------------------------------------------------------------------------
// Generic 17-key template (classic numpad)
// ---------------------------------------------------------------------------

/** HID usages of the classic numpad, in cell order 0..16. */
export const GENERIC_17_USAGES: number[] = [
  0x53, // Num Lock
  0x54, // /
  0x55, // *
  0x56, // -
  0x5f, // 7
  0x60, // 8
  0x61, // 9
  0x57, // +
  0x5c, // 4
  0x5d, // 5
  0x5e, // 6
  0x59, // 1
  0x5a, // 2
  0x5b, // 3
  0x58, // Enter
  0x62, // 0
  0x63, // .
]

/** Prebuilt usage->position map for the 17 template. */
export function defaultLayoutMap17(): Record<string, number> {
  const out: Record<string, number> = {}
  GENERIC_17_USAGES.forEach((u, i) => {
    out[usageKey(u)] = i
  })
  return out
}

/** Readable labels for known usages (language-independent). */
const KNOWN_USAGE_NAMES: Record<number, string> = {
  0x28: 'Enter',
  0x29: 'Esc',
  0x2a: 'Retroceso',
  0x2b: 'Tab',
  0x2c: 'Espacio',
  0x35: '`',
  0x36: ',',
  0x37: '.',
  0x4f: '→',
  0x50: '←',
  0x51: '↓',
  0x52: '↑',
  0x53: 'Num Lock',
  0x54: '/',
  0x55: '*',
  0x56: '-',
  0x57: '+',
  0x58: 'Enter',
  0x59: '1',
  0x5a: '2',
  0x5b: '3',
  0x5c: '4',
  0x5d: '5',
  0x5e: '6',
  0x5f: '7',
  0x60: '8',
  0x61: '9',
  0x62: '0',
  0x63: '.',
}

export interface UsageInfo {
  usage: number
  code: string
  known: boolean
  name: string | null
}

/** Describes a usage for the UI (unknown ones show "Usage 0x.."). */
export function describeUsage(usage: number): UsageInfo {
  const code = usageKey(usage)
  const name = KNOWN_USAGE_NAMES[usage] ?? null
  return { usage, code, known: name !== null, name }
}

// ---------------------------------------------------------------------------
// Presentation / permissions
// ---------------------------------------------------------------------------

export function formatVidPid(vid: unknown, pid: unknown): string | null {
  const fmt = (v: unknown): string | null => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      return v.toString(16).toUpperCase().padStart(4, '0')
    }
    if (typeof v === 'string' && v.trim()) {
      const t = v.trim().replace(/^0x/i, '')
      if (/^[0-9a-fA-F]{1,4}$/.test(t)) return t.toUpperCase().padStart(4, '0')
      return v.trim()
    }
    return null
  }
  const a = fmt(vid)
  const b = fmt(pid)
  if (a && b) return `${a}:${b}`
  return a ?? b
}

export function transportKey(t: unknown): string {
  const v = String(t ?? '').toLowerCase()
  if (v === 'usb') return 'usb'
  if (v === 'bt' || v === 'bluetooth' || v === 'ble') return 'bt'
  if (v === '2.4g' || v === '2g' || v === 'dongle' || v === 'wireless' || v === 'pt24g') return '2.4g'
  return 'unknown'
}

/** Permission-pill tone: 'ok' | 'warn' | 'err'. */
export function permTone(status: unknown): 'ok' | 'warn' | 'err' {
  const s = String(status ?? '').toLowerCase()
  if (s === 'granted' || s === 'ok' || s === 'allowed') return 'ok'
  if (s === 'denied' || s === 'required' || s === 'error') return 'err'
  return 'warn'
}

/** Is any permission pending a fix? */
export function hasPermIssue(permissions: Record<string, unknown> | null | undefined): boolean {
  if (!permissions) return false
  return Object.values(permissions).some((s) => permTone(s) !== 'ok')
}

// ---------------------------------------------------------------------------
// HID interface grouping (one physical keyboard = several interfaces)
// ---------------------------------------------------------------------------

/** A physical keyboard with all its detected HID interfaces. */
export interface KeyboardGroup {
  /** Grouping key (normalized vid+pid+serial+name+transport). */
  key: string
  /** All group interfaces (to adopt/record on any of them). */
  members: InputKeyboard[]
  /** Representative for showing and adopting (first interface). */
  rep: InputKeyboard
  /** Number of group interfaces. */
  count: number
}

const normGroupPart = (v: unknown): string => String(v ?? '').trim().toLowerCase()

/** Grouping key: same device even exposing MI_00/MI_01/.... */
export function groupKeyOf(kb: InputKeyboard): string {
  return [
    normGroupPart(kb.vid),
    normGroupPart(kb.pid),
    normGroupPart(kb.serial),
    normGroupPart(kb.name),
    transportKey(kb.transport),
  ].join('|')
}

/**
 * Groups HID interfaces by physical device (same VID:PID + serial +
 * name + transport). Adoption/recording/learn keep working over
 * ALL group interfaces: the wizard gets the flat list to
 * attribute `input.key` from wherever it comes, and the daemon matches by
 * vid/pid; here only the visual side merges.
 *
 * The representative is the lowest-MI interface (MI_00 = main
 * device function; a mouse's macro buttons hang from MI_01+).
 * With no MI anywhere (old daemon), the first one. So the group icon
 * reflects the main interface: the Razer shows keyboard even if its MI_01
 * shares the group, and the G203 (a single MI_01) shows mouse.
 *
 * KNOWN LIMITATION: two twin physical keyboards (same model, no
 * serial) are indistinguishable and merge visually into one row.
 */
export function groupKeyboards(list: InputKeyboard[]): KeyboardGroup[] {
  const byKey = new Map<string, InputKeyboard[]>()
  for (const kb of list ?? []) {
    if (!kb) continue
    const k = groupKeyOf(kb)
    const arr = byKey.get(k)
    if (arr) arr.push(kb)
    else byKey.set(k, [kb])
  }
  return [...byKey.entries()].map(([key, members]) => ({
    key,
    members,
    rep: pickGroupRep(members),
    count: members.length,
  }))
}

/** Group representative: lowest MI (nulls last), tie -> first. */
function pickGroupRep(members: InputKeyboard[]): InputKeyboard {
  const miOf = (kb: InputKeyboard): number | null =>
    Number.isInteger(kb.mi) && (kb.mi as number) >= 0 ? (kb.mi as number) : null
  let best = members[0]
  let bestMi = miOf(best)
  for (const m of members) {
    const mi = miOf(m)
    if (mi !== null && (bestMi === null || mi < bestMi)) {
      best = m
      bestMi = mi
    }
  }
  return best
}

/** Is this a helper-auto-generated name with no real product?
 *  Only the exact `Teclado HID (vid:pid)` format (what the helper puts
 *  when the OS gives no name): user or wizard names
 *  ("Numpad externo", "Teclado macro", ...) are NOT fallback.
 */
export function isFallbackKeyboardName(name: unknown): boolean {
  if (typeof name !== 'string') return false
  return /^teclado\s+hid\s*\([0-9a-f]{1,4}:[0-9a-f]{1,4}\)$/i.test(name.trim())
}

function numEq(a: unknown, b: unknown): boolean {
  const x = typeof a === 'number' ? a : Number.parseInt(String(a ?? ''), 10)
  const y = typeof b === 'number' ? b : Number.parseInt(String(b ?? ''), 10)
  return Number.isFinite(x) && Number.isFinite(y) && x === y
}

/**
 * HID path base without the volatile suffix (`#handle:...` or trailing `#<hex>`).
 * The handle rotates on each reconnection; the base (MI_00) is stable.
 */
export function baseHwPath(p: unknown): string | null {
  if (typeof p !== 'string' || !p.trim()) return null
  const s = p.trim()
  const hi = s.indexOf('#handle:')
  if (hi >= 0) return s.slice(0, hi)
  const li = s.lastIndexOf('#')
  if (li > 0) {
    const tail = s.slice(li + 1)
    if (/^[0-9a-fA-F]+$/.test(tail) && !s.slice(li).includes('{') && !s.slice(li).includes('\\')) {
      return s.slice(0, li)
    }
  }
  return s
}

/**
 * Does the logical row have any hardware link? (vid, pid, serial or
 * path). After an unlink all turn null: the row is orphan (keeps
 * name/geometry/map) and must NOT count as linked -otherwise the UI
 * would show it as Linked while also showing the physical group as free: duplicate.
 */
export function hasHwBinding(kp: {
  hw_vid?: unknown
  hw_pid?: unknown
  hw_serial?: unknown
  hw_path?: unknown
} | null | undefined): boolean {
  if (!kp || typeof kp !== 'object') return false
  const nonEmpty = (v: unknown): boolean => {
    if (v === null || v === undefined) return false
    if (typeof v === 'string') return v.trim() !== ''
    return true
  }
  return (
    nonEmpty((kp as { hw_vid?: unknown }).hw_vid)
    || nonEmpty((kp as { hw_pid?: unknown }).hw_pid)
    || nonEmpty((kp as { hw_serial?: unknown }).hw_serial)
    || nonEmpty((kp as { hw_path?: unknown }).hw_path)
  )
}

/**
 * Name to show for a linked row: if its logical name is a
 * fallback frozen on adoption (`Teclado HID (vid:pid)`, from when the
 * helper did not resolve yet) and the live-detected keyboard brings the real
 * product, the live one shows. The saved name is untouched (renameable).
 * If the row is orphan (no vid/pid) the `hw_path` base is used
 * (without `#handle:`) as fallback.
 */
export function liveNameForKeypad(
  kp: { name?: unknown; hw_vid?: unknown; hw_pid?: unknown; hw_serial?: unknown; hw_path?: unknown },
  keyboards: InputKeyboard[],
): string {
  const cur = typeof kp?.name === 'string' && kp.name.trim() ? kp.name : ''
  if (!cur || !isFallbackKeyboardName(cur)) return cur
  for (const kb of keyboards ?? []) {
    if (!kb || kb.vid == null || kb.pid == null) continue
    if (!numEq(kb.vid, kp.hw_vid) || !numEq(kb.pid, kp.hw_pid)) continue
    const serial = kb.serial ?? null
    const want = (kp.hw_serial ?? null) as string | null
    if (want && serial && String(want) !== String(serial)) continue
    if (typeof kb.name === 'string' && kb.name.trim() && !isFallbackKeyboardName(kb.name)) {
      return kb.name
    }
  }
  // Path fallback for orphan rows (null hw_vid/hw_pid): the base
  // of hw_path (without `#handle:`) links to the group's live interface.
  const kpBase = baseHwPath(kp.hw_path)
  if (kpBase) {
    for (const kb of keyboards ?? []) {
      if (!kb || baseHwPath(kb.path) !== kpBase) continue
      if (typeof kb.name === 'string' && kb.name.trim() && !isFallbackKeyboardName(kb.name)) {
        return kb.name
      }
    }
  }
  return cur
}

/**
 * Mouse-icon heuristic (keep in sync with
 * `is_mouse_keyboard_collection` in `launcher/src/input/naming.rs`):
 *
 * > MOUSE icon if `parentName`/`name` ~ /mouse|rat[óo]n|maus|souris/i
 * > OR (`hasMouseSibling && (mi ?? 0) > 0`); keyboard otherwise.
 * > No exceptions: there is no "main keyboard" concept.
 *
 * Rationale: real keyboards usually hang the keyboard collection on
 * MI_00; a mouse's macro buttons (e.g. G203) hang from MI_01 or
 * higher on the same composite. Identical no-serial twins merge
 * visually (already-accepted grouping limitation).
 */
export function isMouseDevice(kb: {
  name?: unknown
  parentName?: unknown
  mi?: unknown
  hasMouseSibling?: unknown
} | null | undefined): boolean {
  if (!kb) return false
  if (looksLikeMouse(kb.name) || looksLikeMouse(kb.parentName)) return true
  const mi = kb.mi === null || kb.mi === undefined || kb.mi === ''
    ? null
    : Number(kb.mi)
  if (kb.hasMouseSibling === true && mi !== null && Number.isFinite(mi) && mi > 0) return true
  return false
}

function looksLikeMouse(v: unknown): boolean {
  if (typeof v !== 'string' || !v) return false
  const t = v.toLowerCase()
  return t.includes('mouse')
    || t.includes('ratón')
    || t.includes('raton')
    || t.includes('maus')
    || t.includes('souris')
}

export const CAPTURE_MODES: CaptureMode[] = ['exclusive', 'shared', 'hotkey']

// ---------------------------------------------------------------------------
// API (thin wrappers; `req` injected for tests)
// ---------------------------------------------------------------------------

export type ReqFn = (path: string, init?: RequestInit) => Promise<any>

export interface KeyboardsResult {
  keyboards: InputKeyboard[]
  helper: InputHelper | null
  permissions: Record<string, PermStatus>
}

function asKeyboards(raw: unknown): InputKeyboard[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((k) => k && typeof k === 'object')
    .map((k: any) => ({
      id: String(k.id ?? k.path ?? ''),
      vid: k.vid ?? null,
      pid: k.pid ?? null,
      serial: k.serial ?? null,
      name: String(k.name ?? k.id ?? ''),
      path: k.path ?? null,
      transport: k.transport ?? 'unknown',
      usages: Array.isArray(k.usages) ? k.usages.filter((u: any) => Number.isFinite(u)) : [],
      // Helper fields for the mouse/keyboard icon (additive contract):
      // an old daemon omits them -> null/false (keyboard by default).
      parentName: typeof k.parentName === 'string' && k.parentName ? k.parentName : null,
      mi: Number.isInteger(k.mi) && (k.mi as number) >= 0 ? (k.mi as number) : null,
      hasMouseSibling: k.hasMouseSibling === true,
    }))
    .filter((k) => k.id)
}

/** GET /api/v1/input/keyboards (tolerant: no daemon -> empty lists). */
export async function fetchKeyboards(req: ReqFn): Promise<KeyboardsResult> {
  const body = await req('/input/keyboards')
  const list = asKeyboards(body?.keyboards ?? body)
  const helper = body?.helper && typeof body.helper === 'object'
    ? {
      alive: !!body.helper.alive,
      version: body.helper.version != null ? String(body.helper.version) : null,
      caps: Array.isArray(body.helper.caps) ? body.helper.caps.map(String) : [],
    }
    : null
  const permissions =
    body?.permissions && typeof body.permissions === 'object' && !Array.isArray(body.permissions)
      ? (body.permissions as Record<string, PermStatus>)
      : {}
  return { keyboards: list, helper, permissions }
}

/**
 * Finds the keypad row already linked to the same device (adopt idempotency:
 * double-click, reopen or retry must not create duplicates). Same
 * priority as the daemon (`matchLogicalDevice`): exact serial > vid+pid
 * with no serial > hw_path base. Only HW-linked rows count.
 */
export function findKeypadIdForKeyboard(
  devices: Array<{ id?: unknown; kind?: unknown; hw_vid?: unknown; hw_pid?: unknown; hw_serial?: unknown; hw_path?: unknown }>,
  kb: InputKeyboard,
): string | null {
  const rows = (devices ?? []).filter(
    (d) => d && (d as { kind?: unknown }).kind === 'keypad' && hasHwBinding(d),
  );
  if (!rows.length || !kb) return null;
  const serialOf = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() ? v.trim() : null;
  const kbSerial = serialOf((kb as { serial?: unknown }).serial);
  if (kbSerial) {
    const exact = rows.find((d) =>
      numEq((d as { hw_vid?: unknown }).hw_vid, kb.vid)
      && numEq((d as { hw_pid?: unknown }).hw_pid, kb.pid)
      && serialOf((d as { hw_serial?: unknown }).hw_serial) === kbSerial,
    );
    if (exact) return String((exact as { id?: unknown }).id);
    return null;
  }
  if (kb.vid != null && kb.pid != null) {
    const loose = rows.find((d) =>
      numEq((d as { hw_vid?: unknown }).hw_vid, kb.vid)
      && numEq((d as { hw_pid?: unknown }).hw_pid, kb.pid)
      && !serialOf((d as { hw_serial?: unknown }).hw_serial),
    );
    if (loose) return String((loose as { id?: unknown }).id);
  }
  const kbBase = baseHwPath((kb as { path?: unknown }).path);
  if (kbBase) {
    const byPath = rows.find((d) => baseHwPath((d as { hw_path?: unknown }).hw_path) === kbBase);
    if (byPath) return String((byPath as { id?: unknown }).id);
  }
  return null;
}

/** GET /api/v1/input/status (tolerante). */
export async function fetchInputStatus(req: ReqFn): Promise<any> {
  return req('/input/status')
}

/** POST /api/v1/input/learn/start {deviceId} → {ok, sessionId}. */
export async function startLearnSession(req: ReqFn, deviceId: string): Promise<string | null> {
  const body = await req('/input/learn/start', {
    method: 'POST',
    body: JSON.stringify({ deviceId }),
  })
  return typeof body?.sessionId === 'string' ? body.sessionId : null
}

/** POST /api/v1/input/learn/stop (best-effort). */
export async function stopLearnSession(req: ReqFn): Promise<void> {
  try {
    await req('/input/learn/stop', { method: 'POST', body: JSON.stringify({}) })
  } catch {
    /* best-effort: the session expires on its own on the daemon */
  }
}

/**
 * POST /api/v1/input/detect/start -> sessionId (wizard step 1).
 * The daemon opens harmless `swallow=false` monitor-grabs on unlinked
 * keyboards; selection happens client-side with the first `input.key`.
 */
export async function startDetectSession(req: ReqFn): Promise<string | null> {
  try {
    const body = await req('/input/detect/start', { method: 'POST', body: JSON.stringify({}) })
    return typeof body?.sessionId === 'string' ? body.sessionId : null
  } catch {
    return null
  }
}

/** POST /api/v1/input/detect/stop (best-effort: releases monitor-grabs). */
export async function stopDetectSession(req: ReqFn): Promise<void> {
  try {
    await req('/input/detect/stop', { method: 'POST', body: JSON.stringify({}) })
  } catch {
    /* best-effort: the session expires on its own on the daemon */
  }
}

/**
 * Registers a keypad linked to a detected keyboard (4x5 by default,
 * `generic-17` template with NO preloaded map: each cheap pad sends different usages
 * and they must be recorded with the wizard).
 */
export async function createKeypadForKeyboard(
  req: ReqFn,
  kb: InputKeyboard,
  opts?: { name?: string; cols?: number; rows?: number; layoutModel?: string },
): Promise<any> {
  const geo = clampLayout(opts?.cols ?? DEFAULT_KEYPAD_COLS, opts?.rows ?? DEFAULT_KEYPAD_ROWS)
  return req('/devices', {
    method: 'POST',
    body: JSON.stringify({
      name: opts?.name?.trim() || kb.name || 'Numpad',
      kind: 'keypad',
      model: null,
      cols: geo.cols,
      rows: geo.rows,
      hw_vid: kb.vid != null ? String(kb.vid) : null,
      hw_pid: kb.pid != null ? String(kb.pid) : null,
      hw_serial: kb.serial ?? null,
      capture_mode: 'exclusive',
      swallow: true,
      layout_model: opts?.layoutModel ?? modelForSize(geo.cols, geo.rows),
      layout_map: {},
    }),
  })
}

/** PUT /api/v1/devices/:id with a keypad patch. */
export async function updateKeypad(req: ReqFn, id: string, patch: KeypadPatch): Promise<any> {
  return req(`/devices/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

/**
 * Unlinks the keypad hardware (keeps pages and assignments).
 * Also clears `hw_path`: otherwise the stale path resurrects as
 * `present:true` in the helper's next `devices`.
 */
export async function unlinkKeypad(req: ReqFn, id: string): Promise<any> {
  return updateKeypad(req, id, { hw_path: null, hw_vid: null, hw_pid: null, hw_serial: null })
}

/** WS `input.key` event (frozen names; `primary` is added by the helper). */
export interface InputKeyEvent {
  dev?: string | null
  usage?: number | null
  code?: number | string | null
  down?: boolean
  /** The daemon sets it true when the key still opens nothing. */
  unassigned?: boolean
  /**
   * True = comes from the main keyboard (keeps typing the same; only
   * already-mapped keys are intercepted). Absent/falsy = dedicated keypad
   * (compat: old payloads with no `primary` count as non-primary).
   */
  primary?: boolean
  /**
   * Device identity (attached by the daemon; absent in old
   * payloads). The wizard uses it so as not to create orphan rows when its
   * `keyboards` list is stale (ids with volatile `#handle:`).
   */
  vid?: number | string | null
  pid?: number | string | null
  serial?: string | null
  path?: string | null
}

/**
 * Does the keyboard bring enough identity to create a linked row?
 * With no vid+pid (nonzero = unknown to the helper) nor path, the
 * resulting row would never match any device: recording on it is a
 * dead end (a radar that never detects). Serial alone does not
 * suffice: the daemon uses it only as third factor (vid+pid+serial).
 */
export function hasKbIdentity(kb: {
  vid?: unknown
  pid?: unknown
  path?: unknown
} | null | undefined): boolean {
  if (!kb || typeof kb !== 'object') return false
  const num = (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null
    if (typeof v === 'string' && v.trim()) {
      const n = Number(v.trim())
      return Number.isFinite(n) ? n : null
    }
    return null
  }
  const vid = num((kb as { vid?: unknown }).vid)
  const pid = num((kb as { pid?: unknown }).pid)
  if (vid !== null && vid !== 0 && pid !== null && pid !== 0) return true
  const p = (kb as { path?: unknown }).path
  return typeof p === 'string' && p.trim() !== ''
}

/**
 * Should the "unassigned key -> assign now" toast show?
 * Only `unassigned===true` AND `primary!==true` (the main keyboard never
 * triggers it, even if the key is unmapped).
 */
export function shouldShowUnassignedToast(p: InputKeyEvent | null | undefined): boolean {
  if (!p || p.unassigned !== true) return false
  if (p.primary === true) return false
  return true
}

/** Key of the "warn on unassigned-key press" preference. */
export const UNASSIGNED_TOAST_PREF = 'bundeck:keypad-unassigned-toast'

export function loadUnassignedToastPref(): boolean {
  // Off by default: only warns if the user ever enabled it.
  try {
    const v = localStorage.getItem(UNASSIGNED_TOAST_PREF)
    return v === null ? false : v !== '0'
  } catch {
    return false
  }
}

export function saveUnassignedToastPref(on: boolean): void {
  try {
    localStorage.setItem(UNASSIGNED_TOAST_PREF, on ? '1' : '0')
  } catch {
    /* noop */
  }
}

// ---------------------------------------------------------------------------
// Free grid (GridStack): widgets <-> layout_map
// ---------------------------------------------------------------------------

/**
 * Free-grid widget: one physical key (with an assigned usage or empty).
 * `x/y/w/h` in GridStack cells; the anchor (`y*cols+x`) is the position
 * persisted in `layout_map`.
 */
export interface KeypadWidget {
  id: string
  x: number
  y: number
  w: number
  h: number
  /** Short HID id (e.g. 83) or null = empty cell. */
  usage: number | null
}

/**
 * Canonical persistence key for a usage: short decimal id
 * (`"83"`). It is the format accepted by `validateKeypadLayout`,
 * `resolveKeypadPosition` and `usagesForGrab` on the daemon (range 1..1024 or
 * canonical code Numpad0-9/F13-F24). Do NOT use uppercase `0x..`.
 */
export function canonicalLayoutKey(usage: number): string {
  return String(Math.trunc(usage))
}

/**
 * Canonical sparse anchors of the classic 4x5 (gaps 11/17/19 for the
 * wide keys). It is the daemon format (`DEFAULT_KEYPAD_USAGE_MAP`):
 * the wizard's dense template (0..16 in a row) migrates here when opening the
 * free grid.
 */
const GENERIC_17_ANCHORS: Record<number, { pos: number; w: number; h: number }> = {
  83: { pos: 0, w: 1, h: 1 }, 84: { pos: 1, w: 1, h: 1 },
  85: { pos: 2, w: 1, h: 1 }, 86: { pos: 3, w: 1, h: 1 },
  95: { pos: 4, w: 1, h: 1 }, 96: { pos: 5, w: 1, h: 1 },
  97: { pos: 6, w: 1, h: 1 }, 87: { pos: 7, w: 1, h: 2 },
  92: { pos: 8, w: 1, h: 1 }, 93: { pos: 9, w: 1, h: 1 },
  94: { pos: 10, w: 1, h: 1 },
  89: { pos: 12, w: 1, h: 1 }, 90: { pos: 13, w: 1, h: 1 },
  91: { pos: 14, w: 1, h: 1 }, 88: { pos: 15, w: 1, h: 2 },
  98: { pos: 16, w: 2, h: 1 }, 99: { pos: 18, w: 1, h: 1 },
}

/** Does the map hold exactly the classic template's 17 usages? */
function isGeneric17Map(usages: number[]): boolean {
  if (usages.length !== GENERIC_17_USAGES.length) return false
  const set = new Set(usages)
  return GENERIC_17_USAGES.every((u) => set.has(u))
}

/**
 * Migrates a classic `layout_map` (usage->position on a colsxrows grid) to
 * free-grid widgets. The classic 4x5 template (`generic-17` or no
 * model, with just the 17 usages) migrates to the canonical sparse anchors
 * with wide keys (Numpad0 w=2, + and Enter h=2), whether from the wizard's
 * dense template (0..16) or an already-recorded sparse map. Hand-recorded maps
 * stay 1x1 at their recorded anchor.
 */
export function layoutMapToWidgets(
  map: Record<string, number> | null | undefined,
  cols: number,
  rows: number,
  layoutModel?: string | null,
): KeypadWidget[] {
  const c = Math.max(1, Math.trunc(cols) || DEFAULT_KEYPAD_COLS)
  const r = Math.max(1, Math.trunc(rows) || DEFAULT_KEYPAD_ROWS)
  const out: KeypadWidget[] = []
  if (!map || typeof map !== 'object') return out
  const entries: Array<[number, number]> = []
  for (const [k, p] of Object.entries(map)) {
    const u = parseUsage(k)
    if (u === null || !Number.isInteger(p) || (p as number) < 0) continue
    entries.push([u, p as number])
  }
  if (c === 4 && r === 5 && (layoutModel === 'generic-17' || layoutModel == null)
    && isGeneric17Map(entries.map(([u]) => u))) {
    const sorted = [...entries].sort((a, b) => GENERIC_17_ANCHORS[a[0]].pos - GENERIC_17_ANCHORS[b[0]].pos)
    let n = 0
    for (const [u] of sorted) {
      const a = GENERIC_17_ANCHORS[u]
      out.push({ id: `w${n++}`, x: a.pos % c, y: Math.floor(a.pos / c), w: a.w, h: a.h, usage: u })
    }
    return out
  }
  // Stable order: by position, for deterministic ids.
  entries.sort((a, b) => a[1] - b[1])
  let n = 0
  for (const [u, p] of entries) {
    out.push({
      id: `w${n++}`,
      x: p % c,
      y: Math.floor(p / c),
      w: 1,
      h: 1,
      usage: u,
    })
  }
  return out
}

/** Widget bounding box -> colsxrows geometry to persist. */
export function widgetsBoundingBox(widgets: KeypadWidget[]): { cols: number; rows: number } {
  let cols = 1
  let rows = 1
  for (const w of widgets ?? []) {
    cols = Math.max(cols, Math.trunc(w.x) + Math.trunc(w.w))
    rows = Math.max(rows, Math.trunc(w.y) + Math.trunc(w.h))
  }
  return {
    cols: Math.min(12, Math.max(1, cols)),
    rows: Math.min(8, Math.max(1, rows)),
  }
}

/**
 * Converts widgets to a persistable `layout_map` (canonical
 * decimal keys) + bounding-box geometry. Anchor clashes
 * resolve by keeping the first widget (y,x order); empty
 * cells are not persisted.
 */
export function widgetsToLayoutMap(widgets: KeypadWidget[]): {
  map: Record<string, number>
  cols: number
  rows: number
} {
  const box = widgetsBoundingBox(widgets)
  const map: Record<string, number> = {}
  const seen = new Set<number>()
  const sorted = [...(widgets ?? [])].sort((a, b) => a.y - b.y || a.x - b.x)
  for (const w of sorted) {
    if (w.usage === null || !Number.isInteger(w.usage)) continue
    const pos = Math.trunc(w.y) * box.cols + Math.trunc(w.x)
    if (seen.has(pos)) continue
    seen.add(pos)
    map[canonicalLayoutKey(w.usage)] = pos
  }
  return { map, cols: box.cols, rows: box.rows }
}

/** Initial key to clone the device layout onto a new page
 *  ("add screen"): `position` is the `layout_map` anchor (used by the
 *  daemon to resolve presses) and `x/y/w/h` the GridStack geometry. */
export interface KeypadPageKey {
  position: number
  x: number
  y: number
  w: number
  h: number
}

/**
 * 1:1 clones the device's recorded layout (`layout_map` + `layout_model`) to
 * the key list its locked free page is created with:
 * same number of buttons, same position and same size as the design chosen
 * in settings/wizard (e.g. the 4x5 with wide Numpad0 and tall +/Enter).
 * With no map (empty/null) it returns `[]` and the caller applies the full-grid
 * fallback. Positions outside `cols*rows` are discarded (as the previous
 * parsing did) and duplicated anchors keep the first one. Unlike the previous
 * parsing (positions only -> all 1x1), wide geometry is preserved
 * here: the canonical span applies only when the recorded anchor
 * matches the widget's
 * (a dense 0..16 map with the 17 usages stays dense 1x1 so as not to break the
 * daemon's press resolution, which uses the recorded anchors).
 */
export function keypadPageKeys(
  rawMap: unknown,
  cols: number,
  rows: number,
  layoutModel?: string | null,
): KeypadPageKey[] {
  const c = Math.max(1, Math.trunc(cols) || DEFAULT_KEYPAD_COLS)
  const r = Math.max(1, Math.trunc(rows) || DEFAULT_KEYPAD_ROWS)
  const cells = c * r
  let cur: any = rawMap
  if (typeof cur === 'string') {
    const t = cur.trim()
    if (!t) return []
    try {
      cur = JSON.parse(t)
    } catch {
      return []
    }
  }
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return []
  // Entries with a valid position, unique anchor (first wins).
  const seen = new Set<number>()
  const entries: Array<{ key: string; pos: number }> = []
  for (const [k, v] of Object.entries(cur)) {
    const n = typeof v === 'number' ? v : Math.floor(Number(v))
    if (!Number.isInteger(n) || n < 0 || n >= cells || seen.has(n)) continue
    seen.add(n)
    entries.push({ key: String(k), pos: n })
  }
  if (!entries.length) return []
  entries.sort((a, b) => a.pos - b.pos)
  // Canonical (wide) geometry for parseable entries.
  const norm: Record<string, number> = {}
  for (const e of entries) {
    const u = parseUsage(e.key)
    if (u === null || norm[usageKey(u)] !== undefined) continue
    norm[usageKey(u)] = e.pos
  }
  const byUsage = new Map<number, KeypadWidget>()
  for (const w of layoutMapToWidgets(norm, c, r, layoutModel)) {
    if (w.usage !== null && !byUsage.has(w.usage)) byUsage.set(w.usage, w)
  }
  // Global decision: canonical spans only if ALL recorded anchors
  // match their widget (otherwise, e.g. a dense 0..16 map, everything 1x1 at
  // what was recorded so as not to overlap keys or break presses). Mixing
  // spans with dense ones overlapped cells and lost keys.
  const parseable = entries.filter((e) => parseUsage(e.key) !== null)
  const canonical =
    parseable.length > 0 &&
    parseable.length === byUsage.size &&
    parseable.every((e) => {
      const w = byUsage.get(parseUsage(e.key) as number)
      return !!w && w.x === e.pos % c && w.y === Math.floor(e.pos / c)
    })
  const out: KeypadPageKey[] = []
  const occupied: KeypadPageKey[] = []
  const overlaps = (x: number, y: number, w: number, h: number): boolean =>
    occupied.some((o) => x < o.x + o.w && o.x < x + w && y < o.y + o.h && o.y < y + h)
  if (canonical) {
    for (const w of byUsage.values()) {
      const spec = { position: w.y * c + w.x, x: w.x, y: w.y, w: w.w, h: w.h }
      out.push(spec)
      occupied.push(spec)
    }
  } else {
    for (const e of parseable) {
      const spec = { position: e.pos, x: e.pos % c, y: Math.floor(e.pos / c), w: 1, h: 1 }
      out.push(spec)
      occupied.push(spec)
    }
  }
  for (const e of entries) {
    if (parseUsage(e.key) !== null) continue
    // Unparseable key (e.g. canonical code): keep the 1x1 cell
    // unless it steps on an already-accepted wide key.
    const x = e.pos % c
    const y = Math.floor(e.pos / c)
    if (overlaps(x, y, 1, 1)) continue
    const spec = { position: e.pos, x, y, w: 1, h: 1 }
    out.push(spec)
    occupied.push(spec)
  }
  return out.sort((a, b) => a.position - b.position)
}
