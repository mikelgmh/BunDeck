/**
 * Actions per press type.
 *
 * Model: `pressActions?: { click, double, triple, long }` inside the key's
 * `data`. Legacy `actions[]` equals `click` and migrates on read
 * (never deleted on save: kept as a `click` mirror so older
 * versions / an un-updated daemon keep running the click).
 *
 * `when: double|triple` rules coexist with these lists: the subtab list
 * is that press type's direct action (sugar over
 * `actions` for click); same-`when` rules run AFTER
 * the list, just like `when: press/long` do today after `actions`.
 * No double semantics: list first, rules after.
 */

export type PressKind = 'click' | 'double' | 'triple' | 'long' | 'press' | 'release'

export const PRESS_KINDS: PressKind[] = ['click', 'double', 'triple', 'long', 'press', 'release']

/** Prototype multi-tap window (340 ms, max 3 touches). */
export const TAP_WINDOW_MS = 340
export const TAP_MAX = 3

export interface PressActions {
  click?: any[]
  double?: any[]
  triple?: any[]
  long?: any[]
  /** On physical press (press, hold): the daemon reads it as touch-start. */
  press?: any[]
  /** On physical release (release, hold): the daemon reads it as touch-end. */
  release?: any[]
}

const asList = (v: unknown): any[] => (Array.isArray(v) ? v : [])

function cleanList(l: unknown, cap = 32): any[] {
  return asList(l).slice(0, cap).filter((a) => a && typeof a === 'object')
}

/** Normalizes `pressActions` migrating legacy `actions[]` to `click`. */
export function normalizePressActions(data: any): Record<PressKind, any[]> {
  const legacy = cleanList(data?.actions)
  const pa = (data?.pressActions ?? {}) as PressActions
  return {
    click: cleanList(pa.click).length ? cleanList(pa.click) : legacy.slice(),
    double: cleanList(pa.double),
    triple: cleanList(pa.triple),
    long: cleanList(pa.long),
    press: cleanList(pa.press),
    release: cleanList(pa.release),
  }
}

/** Direct-action list for a press type. */
export function getActionsForKind(data: any, kind: PressKind): any[] {
  if (!data) return []
  // The effective click is pressActions.click if it has content, otherwise
  // actions[] (legacy mirror; see ensurePressMirror). Keys created
  // outside the editor (API/MCP/imports) may lack the mirror.
  if (kind === 'click') {
    const pa = cleanList((data as any)?.pressActions?.click)
    if (pa.length) return pa
    return cleanList(data.actions)
  }
  const pa = (data?.pressActions ?? {}) as PressActions
  return cleanList(pa[kind])
}

/** Pins a type's list; keeps `actions[]` as the `click` mirror. */
export function setActionsForKind(data: any, kind: PressKind, list: any[]): any {
  const base = data && typeof data === 'object' ? { ...data } : {}
  const lists = normalizePressActions(base)
  lists[kind] = cleanList(list)
  const next: any = { ...base, pressActions: { ...lists } }
  if (kind === 'click') next.actions = cleanList(list)
  // Legacy `actions[]` always mirrors `click` (old-version compat).
  if (kind !== 'click' && !cleanList(next.actions).length && lists.click.length) {
    next.actions = lists.click.slice()
  }
  if (kind !== 'click' && !next.actions) next.actions = lists.click.slice()
  return next
}

/** Does the key have anything distinguishing double/triple (list or rule)? */export function hasMultiTapContent(data: any): boolean {
  if (!data) return false
  const pa = (data?.pressActions ?? {}) as PressActions
  if (cleanList(pa.double).length || cleanList(pa.triple).length) return true
  const rules = asList(data?.rules)
  return rules.some((r: any) => r?.on !== false && (r?.when === 'double' || r?.when === 'triple'))
}

/** Does the key have anything runnable for a type (list or rule)? */
export function hasKindContent(data: any, kind: PressKind): boolean {
  if (!data) return false
  if (getActionsForKind(data, kind).length) return true
  const when = kind === 'click' ? 'press' : kind === 'press' ? 'touch-start' : kind === 'release' ? 'touch-end' : kind
  return asList(data?.rules).some((r: any) => r?.on !== false && (r?.when ?? 'press') === when)
}

/** Does the key have `long` rules (for the hold)? Includes the long list. */
export function hasLongContent(data: any): boolean {
  if (!data) return false
  if (getActionsForKind(data, 'long').length) return true
  return asList(data?.rules).some((r: any) => r?.on !== false && r?.when === 'long')
}

/**
 * Keeps `actions[]` and `pressActions.click` as mirrors (backward
 * compat: old readers and an un-updated daemon only see `actions[]`).
 * The effective click is `pressActions.click` if it has content, otherwise
 * `actions[]`; after normalizing both end up equal.
 */
export function ensurePressMirror(data: any): any {
  if (!data || typeof data !== 'object') return data
  const actions = cleanList(data?.actions)
  const raw = data?.pressActions && typeof data.pressActions === 'object' ? data.pressActions : {}
  const click = cleanList(raw.click)
  const merged = (click.length ? click : actions).slice()
  return {
    ...data,
    actions: merged.slice(),
    pressActions: {
      click: merged.slice(),
      double: cleanList(raw.double),
      triple: cleanList(raw.triple),
      long: cleanList(raw.long),
      press: cleanList(raw.press),
      release: cleanList(raw.release),
    },
  }
}

/** Number of actions in lists other than click (for hasContent). */
export function pressExtraCount(data: any): number {
  const raw = data?.pressActions
  if (!raw || typeof raw !== 'object') return 0
  let n = 0
  for (const k of ['double', 'triple', 'long', 'press', 'release'] as const) {
    if (Array.isArray(raw[k])) n += raw[k].length
  }
  return n
}
