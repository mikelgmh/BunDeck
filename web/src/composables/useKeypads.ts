/**
 * useKeypads — Teclados/numpads externos ("Stream Deck sin pantallas").
 *
 * Contrato congelado con el daemon (si algo no existe aún en dev, el
 * componente lo tolera y deja TODOs claros):
 * - GET /api/v1/input/keyboards → {keyboards:[{id,vid,pid,serial,name,path,transport,usages,parentName,mi,hasMouseSibling}], helper:{alive,version,caps}, permissions:{area:status}}
 * - POST /api/v1/input/learn/start {deviceId} → {ok, sessionId}
 * - POST /api/v1/input/learn/stop
 * - POST /api/v1/input/detect/start → {ok, sessionId} (paso 1 del wizard:
 *   monitor-grabs `swallow=false` inocuos; la selección ocurre en cliente)
 * - POST /api/v1/input/detect/stop
 * - GET /api/v1/input/status
 * - WS: `input.key` {dev,usage,code,down,unassigned?,primary?,vid?,pid?,serial?,path?}, `input.devices` {list},
 *        `input.learn` {session,usage,code,dev}, `input.perm` {...}
 *   (`primary` llega tal cual del helper —siempre `false`, sin auto-marcado—;
 *   ausente en payloads viejos: se trata como no-primario, sin toast).
 *   (`vid/pid/serial/path` los adjunta el daemon desde el aparato: el wizard
 *   reconstruye la identidad aunque su lista esté rancia —los ids del helper
 *   rotan con `#handle:` al reconectar—; ausentes en payloads viejos.)
 * - Dispositivo lógico kind 'keypad' con hw_vid/hw_pid/hw_serial,
 *   capture_mode ('exclusive'|'shared'|'hotkey'), swallow (bool),
 *   layout_model + layout_map (JSON usage→posición).
 *
 * Este fichero solo contiene tipos, constantes y funciones puras (+ wrappers
 * finos de fetch inyectando `req`) para que la lógica sea testeable en jsdom.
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
  /** Friendly del compuesto padre (puede coincidir con `name`). */
  parentName: string | null
  /** Nº de interfaz MI_xx (`null` si no aplica). */
  mi: number | null
  /** El mismo VID:PID expone colección de clase ratón. */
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

/** Eventos WS del subsistema de entrada (nombres congelados). */
export const INPUT_WS = {
  KEY: 'input.key',
  DEVICES: 'input.devices',
  LEARN: 'input.learn',
  PERM: 'input.perm',
} as const

/** Geometría por defecto al dar de alta un keypad: 4×5 (clásico). */
export const DEFAULT_KEYPAD_COLS = 4
export const DEFAULT_KEYPAD_ROWS = 5
export const DEFAULT_KEYPAD_MODEL = 'generic-17'

/** Modelos conocidos del daemon (semilla `keypad_models`, migración 12). */
export const KEYPAD_MODEL_SIZES: Record<string, { cols: number; rows: number }> = {
  'generic-17': { cols: 4, rows: 5 },
  'generic-18': { cols: 3, rows: 6 },
  'macropad-12': { cols: 3, rows: 4 },
  'macropad-6': { cols: 3, rows: 2 },
  'fpad-12': { cols: 4, rows: 3 },
}

/** Modelo conocido para una geometría, o null (el tamaño lo mandan cols/rows). */
export function modelForSize(cols: number, rows: number): string | null {
  for (const [id, s] of Object.entries(KEYPAD_MODEL_SIZES)) {
    if (s.cols === cols && s.rows === rows) return id
  }
  return null
}

/** timeout visible del asistente de grabación (ms). */
export const LEARN_TIMEOUT_MS = 30_000
/** timeout del modo detección (paso 1: escucha inocua hasta pulsar tecla). */
export const DETECT_TIMEOUT_MS = 60_000

/** Presets de geometría del paso 2 (mismo orden que el mockup). */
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

/** Sanea una geometría a los límites del wizard (1–12 cols, 1–8 filas). */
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
// Usages HID (página 0x07): helpers puros
// ---------------------------------------------------------------------------

/** "0x04" — forma canónica de las claves de layout_map. */
export function usageKey(u: number): string {
  const n = Math.trunc(Number(u))
  if (!Number.isFinite(n) || n < 0) return '0x00'
  return `0x${n.toString(16).toUpperCase().padStart(2, '0')}`
}

/**
 * Acepta "0x04", "0X4", "4" o número; null si no es un usage válido.
 *
 * El helper envía el usage COMPLETO de 32 bits (`0x07 << 16 | id`, p. ej.
 * `458841` = Numpad1), pero los mapas y el grab usan el id corto (89):
 * aquí se normaliza (`458841` → `89`, `"0x70059"` → `89`). Sin esto el
 * paso 3 ignoraba TODAS las teclas reales en silencio (`null` → return).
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
  // Página Keyboard/Keypad (0x07): quitar la página, quedarse el id.
  if (n > 0xffff) {
    if ((n >>> 16) === 0x07) return n & 0xffff
    return null
  }
  return n
}

/** Normaliza un layout_map crudo (claves a "0x..", valores a enteros). */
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

/** Primera celda sin mapear (0..total-1); null si el mapa está completo. */
export function nextFreePosition(map: Record<string, number>, total: number): number | null {
  const used = new Set(Object.values(map))
  for (let i = 0; i < total; i++) {
    if (!used.has(i)) return i
  }
  return null
}

export interface BindingResult {
  map: Record<string, number>
  /** La tecla ya estaba enlazada en otra celda: se mueve (re-grab). */
  movedFrom: number | null
  /** La celda ya tenía otra tecla: queda desalojada. */
  evictedUsage: number | null
}

/**
 * Enlaza `usage` → `pos` sobre una copia del mapa.
 * - Si el usage ya estaba en otra celda, se mueve (avisa, no duplica).
 * - Si la celda tenía otro usage, ese queda sin asignar (avisa).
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

/** Quita el binding de una celda (si lo hay). Devuelve copia + usage liberado. */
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
// Plantilla genérica 17 teclas (numpad clásico)
// ---------------------------------------------------------------------------

/** Usages HID del numpad clásico, en orden de celda 0..16. */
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

/** Mapa usage→posición prefabricado para la plantilla de 17. */
export function defaultLayoutMap17(): Record<string, number> {
  const out: Record<string, number> = {}
  GENERIC_17_USAGES.forEach((u, i) => {
    out[usageKey(u)] = i
  })
  return out
}

/** Etiquetas legibles para usages conocidos (independientes del idioma). */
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

/** Describe un usage para la UI (los desconocidos muestran "Uso 0x.."). */
export function describeUsage(usage: number): UsageInfo {
  const code = usageKey(usage)
  const name = KNOWN_USAGE_NAMES[usage] ?? null
  return { usage, code, known: name !== null, name }
}

// ---------------------------------------------------------------------------
// Presentación / permisos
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

/** Tono del pill de permiso: 'ok' | 'warn' | 'err'. */
export function permTone(status: unknown): 'ok' | 'warn' | 'err' {
  const s = String(status ?? '').toLowerCase()
  if (s === 'granted' || s === 'ok' || s === 'allowed') return 'ok'
  if (s === 'denied' || s === 'required' || s === 'error') return 'err'
  return 'warn'
}

/** ¿Hay algún permiso pendiente de arreglo? */
export function hasPermIssue(permissions: Record<string, unknown> | null | undefined): boolean {
  if (!permissions) return false
  return Object.values(permissions).some((s) => permTone(s) !== 'ok')
}

// ---------------------------------------------------------------------------
// Agrupado de interfaces HID (un teclado físico = varias interfaces)
// ---------------------------------------------------------------------------

/** Un teclado físico con todas sus interfaces HID detectadas. */
export interface KeyboardGroup {
  /** Clave de agrupado (vid+pid+serial+nombre+transporte normalizados). */
  key: string
  /** Todas las interfaces del grupo (para adoptar/grabar en cualquiera). */
  members: InputKeyboard[]
  /** Representante para mostrar y adoptar (primera interfaz). */
  rep: InputKeyboard
  /** Nº de interfaces del grupo. */
  count: number
}

const normGroupPart = (v: unknown): string => String(v ?? '').trim().toLowerCase()

/** Clave de agrupado: mismo aparato aunque exponga MI_00/MI_01/…. */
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
 * Agrupa interfaces HID por dispositivo físico (mismo VID:PID + serie +
 * nombre + transporte). La adopción/grabado/learn siguen funcionando sobre
 * TODAS las interfaces del grupo: el wizard recibe la lista plana para
 * atribuir `input.key` venga de donde venga, y el daemon matchea por
 * vid/pid; aquí solo se fusiona lo visual.
 *
 * El representante es la interfaz con la MI más baja (MI_00 = función
 * principal del aparato; los botones macro de un ratón cuelgan de MI_01+).
 * Sin MI en ninguna (daemon viejo), la primera. Así el icono del grupo
 * refleja la interfaz principal: el Razer sale teclado aunque su MI_01
 * comparta grupo, y el G203 (una sola MI_01) sale ratón.
 *
 * LIMITACIÓN CONOCIDA: dos teclados físicos gemelos (mismo modelo, sin
 * serie) no se distinguen y se fusionan visualmente en una sola fila.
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

/** Representante del grupo: MI más baja (nulos al final), empate → primera. */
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

/** ¿Es un nombre auto-generado por el helper sin producto real?
 *  Solo el formato exacto `Teclado HID (vid:pid)` (lo que el helper pone
 *  cuando el SO no da nombre): los nombres de usuario o del wizard
 *  ("Numpad externo", "Teclado macro", …) NO son fallback.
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
 * Base del path HID sin sufijo volátil (`#handle:…` o `#<hex>` final).
 * El handle rota en cada reconexión; la base (MI_00) es estable.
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
 * ¿La fila lógica tiene algún enlace con el hardware? (vid, pid, serie o
 * path). Tras un unlink todos quedan nulos: la fila es huérfana (conserva
 * nombre/geometría/mapa) y NO debe contarse como vinculada —si no, la UI
 * la mostraría como Linked y a la vez el grupo físico como libre: duplicado.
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
 * Nombre a mostrar para una fila vinculada: si su nombre lógico es un
 * fallback congelado al adoptar (`Teclado HID (vid:pid)`, de cuando el
 * helper aún no resolvía) y el teclado detectado en vivo trae el producto
 * real, se muestra el vivo. No toca el nombre guardado (renombrable).
 * Si la fila es huérfana (sin vid/pid) se usa la base del `hw_path`
 * (sin `#handle:`) como fallback.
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
  // Fallback por path para filas huérfanas (hw_vid/hw_pid nulos): la base
  // del hw_path (sin `#handle:`) enlaza con la interfaz viva del grupo.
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
 * Heurística del icono de ratón (mantener sincronizada con
 * `is_mouse_keyboard_collection` en `launcher/src/input/naming.rs`):
 *
 * > icono de RATÓN si `parentName`/`name` ~ /mouse|rat[óo]n|maus|souris/i
 * > O (`hasMouseSibling && (mi ?? 0) > 0`); teclado en otro caso.
 * > Sin excepciones: no hay concepto de "teclado principal".
 *
 * Fundamento: los teclados reales suelen colgar la colección de teclado en
 * MI_00; los botones macro de un ratón (p. ej. G203) cuelgan de MI_01 o
 * superior del mismo compuesto. Gemelos idénticos sin serie se fusionan
 * visualmente (limitación ya aceptada del agrupado).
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
// API (wrappers finos; `req` inyectado para tests)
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
      // Campos del helper para el icono ratón/teclado (contrato aditivo):
      // el daemon viejo los omite → null/false (teclado por defecto).
      parentName: typeof k.parentName === 'string' && k.parentName ? k.parentName : null,
      mi: Number.isInteger(k.mi) && (k.mi as number) >= 0 ? (k.mi as number) : null,
      hasMouseSibling: k.hasMouseSibling === true,
    }))
    .filter((k) => k.id)
}

/** GET /api/v1/input/keyboards (tolerante: sin daemon → listas vacías). */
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
 * Busca la fila keypad ya vinculada al mismo aparato (idempotencia de adopt:
 * doble-click, reapertura o reintento no deben crear duplicados). Misma
 * prioridad que el daemon (`matchLogicalDevice`): serie exacta > vid+pid
 * sin serie > base del hw_path. Solo cuentan filas con enlace HW.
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
    /* best-effort: la sesión expira sola en el daemon */
  }
}

/**
 * POST /api/v1/input/detect/start → sessionId (paso 1 del wizard).
 * El daemon abre monitor-grabs `swallow=false` inocuos en los teclados
 * sin vincular; la selección ocurre en el cliente con el primer `input.key`.
 */
export async function startDetectSession(req: ReqFn): Promise<string | null> {
  try {
    const body = await req('/input/detect/start', { method: 'POST', body: JSON.stringify({}) })
    return typeof body?.sessionId === 'string' ? body.sessionId : null
  } catch {
    return null
  }
}

/** POST /api/v1/input/detect/stop (best-effort: suelta monitor-grabs). */
export async function stopDetectSession(req: ReqFn): Promise<void> {
  try {
    await req('/input/detect/stop', { method: 'POST', body: JSON.stringify({}) })
  } catch {
    /* best-effort: la sesión expira sola en el daemon */
  }
}

/**
 * Da de alta un keypad enlazado a un teclado detectado (4×5 por defecto,
 * plantilla `generic-17` SIN mapa precargado: cada mando barato envía usages
 * distintos y hay que grabarlos con el asistente).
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

/** PUT /api/v1/devices/:id con parche de keypad. */
export async function updateKeypad(req: ReqFn, id: string, patch: KeypadPatch): Promise<any> {
  return req(`/devices/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

/**
 * Desvincula el hardware del keypad (conserva páginas y asignaciones).
 * Limpia también `hw_path`: si no, el path obsoleto resucita como
 * `present:true` en el siguiente `devices` del helper.
 */
export async function unlinkKeypad(req: ReqFn, id: string): Promise<any> {
  return updateKeypad(req, id, { hw_path: null, hw_vid: null, hw_pid: null, hw_serial: null })
}

/** Evento WS `input.key` (nombres congelados; `primary` lo añade el helper). */
export interface InputKeyEvent {
  dev?: string | null
  usage?: number | null
  code?: number | string | null
  down?: boolean
  /** El daemon lo pone a true cuando la tecla aún no abre nada. */
  unassigned?: boolean
  /**
   * True = viene del teclado principal (sigue escribiendo igual; solo se
   * interceptan las teclas ya mapeadas). Ausente/falsy = keypad dedicado
   * (compat: los payloads viejos sin `primary` se tratan como no-primarios).
   */
  primary?: boolean
  /**
   * Identidad del aparato (la adjunta el daemon; ausente en payloads
   * viejos). El wizard la usa para no crear filas huérfanas cuando su
   * lista de `keyboards` está rancia (ids con `#handle:` volátil).
   */
  vid?: number | string | null
  pid?: number | string | null
  serial?: string | null
  path?: string | null
}

/**
 * ¿El teclado trae identidad suficiente para crear una fila vinculada?
 * Sin vid+pid (distintos de 0 = desconocido para el helper) ni path, la
 * fila resultante jamás matchearía ningún aparato: grabar sobre ella es
 * un callejón sin salida (radar que nunca detecta). La serie sola no
 * basta: el daemon solo la usa como tercer factor (vid+pid+serie).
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
 * ¿Debe mostrarse el toast "tecla sin asignar → asignar ahora"?
 * Solo `unassigned===true` Y `primary!==true` (el teclado principal nunca
 * lo dispara, aunque la tecla no esté mapeada).
 */
export function shouldShowUnassignedToast(p: InputKeyEvent | null | undefined): boolean {
  if (!p || p.unassigned !== true) return false
  if (p.primary === true) return false
  return true
}

/** Clave de la preferencia "avisar al pulsar tecla sin asignar". */
export const UNASSIGNED_TOAST_PREF = 'bundeck:keypad-unassigned-toast'

export function loadUnassignedToastPref(): boolean {
  // Apagado por defecto: solo avisa si el usuario lo activó alguna vez.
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
// Grid libre (GridStack): widgets ↔ layout_map
// ---------------------------------------------------------------------------

/**
 * Widget del grid libre: una tecla física (con usage asignado o vacía).
 * `x/y/w/h` en celdas GridStack; el ancla (`y*cols+x`) es la posición que
 * se persiste en `layout_map`.
 */
export interface KeypadWidget {
  id: string
  x: number
  y: number
  w: number
  h: number
  /** Id corto HID (p. ej. 83) o null = celda vacía. */
  usage: number | null
}

/**
 * Clave canónica de persistencia para un usage: id corto en decimal
 * (`"83"`). Es el formato que aceptan `validateKeypadLayout`,
 * `resolveKeypadPosition` y `usagesForGrab` del daemon (rango 1..1024 o
 * código canónico Numpad0-9/F13-F24). NO usar `0x..` en mayúsculas.
 */
export function canonicalLayoutKey(usage: number): string {
  return String(Math.trunc(usage))
}

/**
 * Anclas dispersas canónicas del 4×5 clásico (huecos 11/17/19 para las
 * teclas anchas). Es el formato del daemon (`DEFAULT_KEYPAD_USAGE_MAP`):
 * la plantilla densa del wizard (0..16 seguidos) migra aquí al abrir el
 * grid libre.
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

/** ¿El mapa contiene justo los 17 usages de la plantilla clásica? */
function isGeneric17Map(usages: number[]): boolean {
  if (usages.length !== GENERIC_17_USAGES.length) return false
  const set = new Set(usages)
  return GENERIC_17_USAGES.every((u) => set.has(u))
}

/**
 * Migra un `layout_map` clásico (usage→posición en grid cols×rows) a
 * widgets del grid libre. La plantilla clásica 4×5 (`generic-17` o sin
 * modelo, con justo los 17 usages) migra a las anclas dispersas canónicas
 * con teclas anchas (Numpad0 w=2, + y Enter h=2), venga de la plantilla
 * densa del wizard (0..16) o de un mapa disperso ya grabado. Los mapas
 * grabados a mano quedan 1×1 en su ancla registrada.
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
  // Orden estable: por posición, para ids deterministas.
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

/** Bounding box de los widgets → geometría cols×rows a persistir. */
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
 * Convierte widgets a `layout_map` persistible (claves decimales
 * canónicas) + geometría del bounding box. Los choques de ancla se
 * resuelven quedándose con el primer widget (orden y,x); las celdas
 * vacías no se persisten.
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

/** Tecla inicial para clonar el layout del device en una página nueva
 *  ("add screen"): `position` es el ancla del `layout_map` (la usa el
 *  daemon para resolver pulsaciones) y `x/y/w/h` la geometría GridStack. */
export interface KeypadPageKey {
  position: number
  x: number
  y: number
  w: number
  h: number
}

/**
 * Clona 1:1 el layout grabado del device (`layout_map` + `layout_model`) a
 * la lista de teclas con la que se crea su página libre bloqueada:
 * mismo nº de botones, misma posición y mismo tamaño que el diseño elegido
 * en ajustes/wizard (p. ej. el 4×5 con Numpad0 ancho y +/Enter altos).
 * Sin mapa (vacío/nulo) devuelve `[]` y el llamador aplica el fallback de
 * rejilla completa. Las posiciones fuera de `cols*rows` se descartan (como
 * hacía el parseo anterior) y las anclas duplicadas se quedan con la
 * primera. A diferencia del parseo anterior (solo posiciones → todo 1×1),
 * aquí se conserva la geometría ancha: solo se aplica el span canónico
 * cuando el ancla grabada coincide con la del widget (un mapa denso 0..16
 * con los 17 usages se queda denso 1×1 para no romper la resolución de
 * pulsaciones del daemon, que usa los anclas grabados).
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
  // Entradas con posición válida, ancla única (la primera gana).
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
  // Geometría canónica (anchas) para las entradas parseables.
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
  // Decisión global: spans canónicos solo si TODAS las anclas grabadas
  // coinciden con su widget (si no, p. ej. mapa denso 0..16, todo 1×1 en
  // lo grabado para no solapar teclas ni romper pulsaciones). Mezclar
  // spans con densas solapaba celdas y se perdían teclas.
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
    // Clave no parseable (p. ej. código canónico): se conserva la celda
    // 1×1 salvo que pise una tecla ancha ya aceptada.
    const x = e.pos % c
    const y = Math.floor(e.pos / c)
    if (overlaps(x, y, 1, 1)) continue
    const spec = { position: e.pos, x, y, w: 1, h: 1 }
    out.push(spec)
    occupied.push(spec)
  }
  return out.sort((a, b) => a.position - b.position)
}
