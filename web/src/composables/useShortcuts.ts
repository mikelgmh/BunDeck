/**
 * useShortcuts - BunDeck keyboard shortcuts (Phase 1: in-app).
 *
 * - Stable IDs + default combos (show/hide panel, next/previous profile,
 *   mute all, enter/leave kiosk).
 * - Pure parser/matcher (testable with no DOM), conflict detection,
 *   persistence (localStorage + best-effort sync with the daemon
 *   via the `shortcuts.config` settings key).
 * - Global keydown listener: ignores edit foci and recapture mode.
 *
 * Phase 2 (globals with an unfocused window): the Rust launcher reads
 * `shortcuts.config` from the daemon and forwards with POST
 * `/api/v1/shortcuts/trigger`. Anti-double-run rule: first to capture
 * wins (800 ms window per id on the daemon + `executionId`
 * to ignore own echoes of the `shortcut.triggered` broadcast).
 */

export type ShortcutId =
  | 'toggle-panels'
  | 'next-profile'
  | 'prev-profile'
  | 'mute-all'
  | 'toggle-kiosk'

export interface ShortcutBinding {
  combo: string
  enabled: boolean
}

export type ShortcutMap = Record<ShortcutId, ShortcutBinding>

export const SHORTCUT_IDS: ShortcutId[] = [
  'toggle-panels',
  'next-profile',
  'prev-profile',
  'mute-all',
  'toggle-kiosk',
]

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  'toggle-panels': { combo: 'Ctrl+Alt+P', enabled: true },
  'next-profile': { combo: 'Ctrl+Alt+ArrowRight', enabled: true },
  'prev-profile': { combo: 'Ctrl+Alt+ArrowLeft', enabled: true },
  'mute-all': { combo: 'Ctrl+Alt+M', enabled: true },
  'toggle-kiosk': { combo: 'Ctrl+Alt+K', enabled: false },
}

export const SHORTCUTS_CONFIG_KEY = 'shortcuts.config'
const LS_KEY = 'bundeck:shortcuts:v1'

export interface ParsedCombo {
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  /** Normalized key (uppercase for letters, name for special keys). */
  key: string
}

/** Normalizes a key name (`KeyboardEvent.key`) or combo token. */
export function normalizeKey(raw: string): string {
  const k = String(raw ?? '').trim()
  if (!k) return ''
  if (k.length === 1) return k.toUpperCase()
  const lower = k.toLowerCase()
  const aliases: Record<string, string> = {
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown',
    ' ': 'Space',
    spacebar: 'Space',
    esc: 'Escape',
    del: 'Delete',
    ins: 'Insert',
    pgup: 'PageUp',
    pgdn: 'PageDown',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    return: 'Enter',
    apps: 'ContextMenu',
  }
  if (aliases[lower]) return aliases[lower]
  // F1..F24, Enter, Tab, Escape, Space, etc.: capitalize the first letter.
  return k.charAt(0).toUpperCase() + k.slice(1)
}

/** Parses "Ctrl+Alt+Shift+P" -> { ctrl, alt, shift, meta, key }. Null if invalid. */
export function parseShortcut(raw: string): ParsedCombo | null {
  const parts = String(raw ?? '')
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length === 0) return null
  let ctrl = false
  let alt = false
  let shift = false
  let meta = false
  const keys: string[] = []
  for (const p of parts) {
    const l = p.toLowerCase()
    if (l === 'ctrl' || l === 'control') ctrl = true
    else if (l === 'alt' || l === 'option') alt = true
    else if (l === 'shift') shift = true
    else if (l === 'meta' || l === 'cmd' || l === 'command' || l === 'win' || l === 'super') meta = true
    else keys.push(p)
  }
  if (keys.length !== 1) return null
  const key = normalizeKey(keys[0])
  if (!key) return null
  if (!ctrl && !alt && !shift && !meta) return null // requires at least one modifier
  return { ctrl, alt, shift, meta, key }
}

/** Canonical format "Ctrl+Alt+P" (fixed modifier order). */
export function formatShortcut(c: ParsedCombo): string {
  const out: string[] = []
  if (c.ctrl) out.push('Ctrl')
  if (c.alt) out.push('Alt')
  if (c.shift) out.push('Shift')
  if (c.meta) out.push('Meta')
  out.push(c.key)
  return out.join('+')
}

export interface KeyEventLike {
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

/** Does this event trigger the combo? Exact modifiers + key comparison. */
export function matchesShortcutEvent(ev: KeyEventLike, combo: string): boolean {
  const p = parseShortcut(combo)
  if (!p) return false
  return (
    !!ev.ctrlKey === p.ctrl &&
    !!ev.altKey === p.alt &&
    !!ev.shiftKey === p.shift &&
    !!ev.metaKey === p.meta &&
    normalizeKey(ev.key) === p.key
  )
}

/** Id of the shortcut the event triggers (null if none). Respects `enabled`. */
export function matchShortcutsEvent(
  ev: KeyEventLike,
  map: ShortcutMap,
): ShortcutId | null {
  for (const id of SHORTCUT_IDS) {
    const b = map[id]
    if (!b?.enabled) continue
    if (matchesShortcutEvent(ev, b.combo)) return id
  }
  return null
}

/** Ids sharing the same normalized combo (conflicts, enabled only). */
export function findShortcutConflicts(map: ShortcutMap): ShortcutId[][] {
  const byCombo = new Map<string, ShortcutId[]>()
  for (const id of SHORTCUT_IDS) {
    const b = map[id]
    if (!b?.enabled) continue
    const p = parseShortcut(b.combo)
    if (!p) continue
    const k = formatShortcut(p)
    const arr = byCombo.get(k) ?? []
    arr.push(id)
    byCombo.set(k, arr)
  }
  return [...byCombo.values()].filter((g) => g.length > 1)
}

export function isValidShortcutCombo(combo: string): boolean {
  return parseShortcut(combo) !== null
}

/** Builds a combo from a KeyboardEvent (for the recapture UI). Null if useless. */
export function comboFromEvent(ev: KeyEventLike): string | null {
  const key = normalizeKey(ev.key)
  // Purely-modifier keys are not assignable.
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return null
  if (!ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.metaKey) return null
  return formatShortcut({
    ctrl: !!ev.ctrlKey,
    alt: !!ev.altKey,
    shift: !!ev.shiftKey,
    meta: !!ev.metaKey,
    key,
  })
}

// ---- Persistence (injectable storage for tests) ----

export interface MinimalStorage {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
}

function memStorage(): MinimalStorage {
  const m = new Map<string, string>()
  return {
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    setItem: (k, v) => void m.set(k, v),
  }
}

function defaultStorage(): MinimalStorage {
  try {
    if (typeof localStorage !== 'undefined') return localStorage
  } catch {
    /* SSR/jsdom with no localStorage */
  }
  return memStorage()
}

function sanitizeMap(raw: unknown): ShortcutMap {
  const out: ShortcutMap = JSON.parse(JSON.stringify(DEFAULT_SHORTCUTS))
  if (!raw || typeof raw !== 'object') return out
  for (const id of SHORTCUT_IDS) {
    const b = (raw as Record<string, unknown>)[id] as Partial<ShortcutBinding> | undefined
    if (!b || typeof b !== 'object') continue
    if (typeof b.combo === 'string' && parseShortcut(b.combo)) out[id].combo = formatShortcut(parseShortcut(b.combo)!)
    if (typeof b.enabled === 'boolean') out[id].enabled = b.enabled
  }
  return out
}

export function loadShortcutsState(storage: MinimalStorage = defaultStorage()): ShortcutMap {
  try {
    const raw = storage.getItem(LS_KEY)
    if (!raw) return sanitizeMap(null)
    return sanitizeMap(JSON.parse(raw))
  } catch {
    return sanitizeMap(null)
  }
}

export function saveShortcutsState(
  map: ShortcutMap,
  storage: MinimalStorage = defaultStorage(),
): void {
  try {
    storage.setItem(LS_KEY, JSON.stringify(map))
  } catch {
    /* noop */
  }
}

/** Parses the daemon `shortcuts.config` value (JSON string or object). */
export function parseDaemonShortcutsConfig(value: unknown): ShortcutMap | null {
  try {
    const obj = typeof value === 'string' ? JSON.parse(value) : value
    const inner = obj && typeof obj === 'object' && 'shortcuts' in obj ? (obj as any).shortcuts : obj
    if (!inner || typeof inner !== 'object') return null
    return sanitizeMap(inner)
  } catch {
    return null
  }
}

export function serializeDaemonShortcutsConfig(map: ShortcutMap): string {
  return JSON.stringify({ version: 1, shortcuts: map })
}

// ---- Global listener + in-app run ----

export interface ShortcutRuntime {
  /** Profiles in navigation order. */
  getProfileIds: () => string[]
  getActiveProfileId: () => string | null
  onActivateProfile: (id: string) => void
  /** Shows/hides side panels. */
  onTogglePanels: () => void
  /** Enters/leaves kiosk. */
  onToggleKiosk: () => void
  /** Mutes everything (master). */
  onMuteAll: () => void
  notify?: (msg: string) => void
}

/** Is focus in an editable field? (shortcuts do not fire while typing). */
export function isEditableFocus(target: unknown): boolean {
  try {
    const el = target as HTMLElement | null
    if (!el || typeof (el as HTMLElement).tagName !== 'string') return false
    const tag = (el as HTMLElement).tagName.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
    if ((el as HTMLElement).isContentEditable) return true
  } catch {
    /* noop */
  }
  return false
}

/** Next/previous with wrap over the profile list. */
export function stepProfile(ids: string[], activeId: string | null, dir: 1 | -1): string | null {
  if (ids.length === 0) return null
  if (ids.length === 1) return ids[0]
  const i = activeId ? ids.indexOf(activeId) : -1
  if (i === -1) return dir === 1 ? ids[0] : ids[ids.length - 1]
  return ids[(i + dir + ids.length) % ids.length]
}

export function executeShortcutAction(id: ShortcutId, rt: ShortcutRuntime): void {
  switch (id) {
    case 'next-profile':
    case 'prev-profile': {
      const ids = rt.getProfileIds()
      const target = stepProfile(ids, rt.getActiveProfileId(), id === 'next-profile' ? 1 : -1)
      if (target) rt.onActivateProfile(target)
      else rt.notify?.('Sin perfiles para cambiar')
      break
    }
    case 'toggle-panels':
      rt.onTogglePanels()
      break
    case 'toggle-kiosk':
      rt.onToggleKiosk()
      break
    case 'mute-all':
      rt.onMuteAll()
      break
  }
}

export interface InstallOptions {
  getMap: () => ShortcutMap
  /** Optional: only used with manual `executeShortcutAction`; the listener
   *  delegates to `onTrigger` and needs no runtime. */
  runtime?: ShortcutRuntime
  /** While the recapture UI is capturing: do not fire. */
  isCapturing?: () => boolean
  /** Ids of already-seen executions (broadcast echoes): do not repeat. */
  seenExecutions?: Set<string>
}

/**
 * Installs the global keydown listener. Returns the uninstall function.
 * Calls `onTrigger(id, executionId)` with a unique id per press so
 * the daemon can apply the "first to capture wins" rule.
 */
export function installGlobalShortcuts(
  onTrigger: (id: ShortcutId, executionId: string) => void,
  opts: InstallOptions,
): () => void {
  const handler = (ev: KeyboardEvent) => {
    try {
      if (opts.isCapturing?.()) return
      if ((ev as KeyboardEvent).isComposing) return
      if (isEditableFocus(ev.target)) return
      // Do not steal browser/debug shortcuts (F5, F12, Ctrl+R/W/T...): only
      // fire if the combo includes Alt or is our Ctrl+Alt+* format.
      const id = matchShortcutsEvent(ev as unknown as KeyEventLike, opts.getMap())
      if (!id) return
      ev.preventDefault()
      const executionId =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `web-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
      onTrigger(id, executionId)
    } catch {
      /* never break the app keyboard over a shortcut */
    }
  }
  window.addEventListener('keydown', handler)
  return () => window.removeEventListener('keydown', handler)
}
