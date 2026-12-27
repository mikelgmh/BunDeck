/**
 * Export / import keys as data (never code).
 * JSON is trimmed and validated at the edge; that does not replace reviewing the origin.
 */

import { IDRE, RES } from './useExpressions'

export interface SharedAction {
  id?: string
  type: string
  pluginId?: string | null
  parameters?: Record<string, any>
  /** Row off from the inspector: the engine skips it (`enabled: false`). */
  enabled?: boolean
}

export interface SharedRule {
  id?: string
  on?: boolean
  when?: string
  op?: 'if' | 'wait-until' | 'loop' | 'try-catch'
  every?: number
  vn?: string
  cond?: string
  then?: SharedAction[]
  else?: SharedAction[]
  timeoutMs?: number
  count?: number
  while?: string
}

export interface SharedLook {
  cond?: string
  t?: string
  /** Alternative top text (override, absent = inherits). */
  tt?: string
  /** Alternative bottom text (override, absent = inherits). */
  tb?: string
  i?: string
  /** Palette index (0-5) or free color `#rrggbb`. */
  c?: number | string | null
  /** Background index (0 = base) or free color `#rrggbb`. */
  bg?: number | string
  /** Alternative font size (override, null/absent = inherits). */
  fs?: number | null
  /** Alternative emboss (override, null/absent = inherits). */
  sh?: boolean | null
}

export interface SharedVar {
  n: string
  t: 'num' | 'txt' | 'bool'
  v: number | string | boolean
}

export interface SharedButtonData {
  label: string
  textTop?: string
  textBottom?: string
  fontSize?: number
  textRelief?: boolean
  marqueeSpeed?: number
  emoji?: string
  icon?: string
  iconImage?: string
  backgroundColor?: string
  textColor?: string
  showTitle?: boolean
  mode?: string
  actions: SharedAction[]
  /** Lists by press type (Phase B). `actions` = click (legacy). */
  pressActions?: {
    click?: SharedAction[]
    double?: SharedAction[]
    triple?: SharedAction[]
    long?: SharedAction[]
    press?: SharedAction[]
    release?: SharedAction[]
  }
  rules?: SharedRule[]
  looks?: SharedLook[]
  /** Numeric variable of N states (`variable == i`). */
  stateVar?: string
  [k: string]: any
}

export interface SharedPageButton {
  position: number
  data: SharedButtonData
}

export interface SharedPage {
  id: string
  name: string
  is_folder: number
  buttons: SharedPageButton[]
}

export interface SharedPlugin {
  id: string
  name: string
  version: string
  by?: string
  icon?: string
  manifest?: any
  actions?: Array<[string, any]>
  marketplaceUrl?: string | null
}

export interface SharedDoc {
  bundeck: 1
  type: 'key'
  app: string
  key: SharedButtonData
  pages: SharedPage[]
  plugins: SharedPlugin[]
  vars: SharedVar[]
}

const str = (v: any, n: number) => String(v ?? '').slice(0, n)
/**
 * Normalizes the API base: accepts both the origin (`http://host:3001`)
 * and the prefixed base (`http://host:3001/api/v1`, the `API_BASE` form
 * in BunDeckApp). Without this the upload concatenated `/api/v1/api/v1/assets`
 * and the daemon answered 404 `API endpoint not found`.
 */
export function normalizeApiBase(apiBase: unknown): string {
  const base = typeof apiBase === 'string' ? apiBase.replace(/\/+$/, '') : ''
  return base.replace(/\/api\/v1$/, '')
}
/** Absolute URL of an `/assets/...` asset against the API base (port 3001). */
export function assetUrl(apiBase: unknown, rel: unknown): string {
  if (typeof rel !== 'string' || !rel) return ''
  if (/^https?:\/\//i.test(rel) || rel.startsWith('data:')) return rel
  if (!rel.startsWith('/')) return rel
  const base = normalizeApiBase(apiBase)
  return `${base}${rel}`
}
/** file -> validated `/assets/...` (one segment, image extension). */
export function isAssetRef(v: unknown): v is string {
  if (typeof v !== 'string' || !v.startsWith('/assets/')) return false
  const base = v.split('?')[0].slice('/assets/'.length)
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(png|jpe?g|webp|gif|svg)$/i.test(base)
}
const num = (v: any, lo: number, hi: number, fb: number) => {
  const x = Number(v)
  if (!Number.isFinite(x)) return fb
  return Math.min(hi, Math.max(lo, x))
}

const MODES = ['seq', 'par', 'alt']
const WHEN = ['press', 'double', 'triple', 'long', 'touch-start', 'touch-end', 'load', 'timer', 'var']
const RULE_OPS = ['if', 'wait-until', 'loop', 'try-catch']
const VARTYPES = ['num', 'txt', 'bool']
/** Free color `#rrggbb`: kept as-is on export/import. */
const isHexColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)

export function cleanAction(a: any): SharedAction {
  const type = str(a?.type, 96)
  const params = a?.parameters && typeof a.parameters === 'object' ? { ...a.parameters } : {}
  // Trims long textual parameters (data, never executable code).
  for (const k of Object.keys(params)) {
    if (typeof params[k] === 'string') params[k] = params[k].slice(0, 500)
  }
  return {
    id: str(a?.id ?? Date.now().toString(), 48),
    type,
    pluginId: a?.pluginId == null ? null : str(a.pluginId, 64),
    parameters: params,
    // Per-row on/off (see KeyInspector): kept on export/import
    // so as not to re-light off rows on the round-trip.
    ...(typeof a?.enabled === 'boolean' ? { enabled: a.enabled } : {}),
  }
}

const cleanActions = (l: any): SharedAction[] =>
  (Array.isArray(l) ? l : []).slice(0, 32).map(cleanAction)

export function cleanRule(r: any): SharedRule {
  const countRaw = r?.count
  const countNum = Number(countRaw)
  return {
    id: str(r?.id, 48),
    on: r?.on !== false,
    when: WHEN.includes(r?.when) ? r.when : 'press',
    op: (RULE_OPS as string[]).includes(r?.op) ? r.op : 'if',
    every: num(r?.every, 1, 3600, 5),
    vn: str(r?.vn, 40),
    cond: str(r?.cond, 300),
    then: cleanActions(r?.then),
    else: cleanActions(r?.else),
    timeoutMs: num(r?.timeoutMs, 0, 120000, 10000),
    ...(countRaw === undefined || countRaw === null || String(countRaw).trim() === ''
      ? {}
      : { count: Number.isFinite(countNum) ? Math.min(1000, Math.max(0, Math.floor(countNum))) : 0 }),
    while: typeof r?.while === 'string' ? r.while.slice(0, 300) : undefined,
  }
}

export function cleanLook(l: any): SharedLook {
  const fsRaw = (l as any)?.fs ?? (l as any)?.fontSize
  const fsNum = Number(fsRaw)
  const shRaw = (l as any)?.sh ?? (l as any)?.relief
  return {
    cond: str(l?.cond, 300),
    t: str(l?.t, 40),
    tt: typeof l?.tt === 'string' ? l.tt.slice(0, 40) : undefined,
    tb: typeof l?.tb === 'string' ? l.tb.slice(0, 40) : undefined,
    i: typeof l?.i === 'string' ? l.i.slice(0, 48) : '',
    c: isHexColor(l?.c) ? l.c : (l?.c != null ? num(l.c, 0, 5, 0) : null),
    bg: isHexColor(l?.bg) ? l.bg : (l?.bg ? num(l.bg, 0, 5, 0) : 0),
    fs: Number.isFinite(fsNum) ? Math.min(48, Math.max(8, Math.round(fsNum))) : null,
    sh: typeof shRaw === 'boolean' ? shRaw : null,
  }
}

export function cleanVar(v: any): SharedVar | null {
  if (!v || typeof v.n !== 'string' || !IDRE.test(v.n) || RES.includes(v.n.toLowerCase())) return null
  if (!VARTYPES.includes(v.t)) return null
  return {
    n: v.n.slice(0, 40),
    t: v.t,
    v: v.t === 'num' ? num(v.v, -1e12, 1e12, 0) : v.t === 'bool' ? !!v.v : str(v.v, 200)
  }
}

export function cleanKey(k: any): SharedButtonData {
  const rawPa = k?.pressActions && typeof k.pressActions === 'object' ? k.pressActions : {}
  const cleanPa = {
    click: cleanActions(rawPa.click),
    double: cleanActions(rawPa.double),
    triple: cleanActions(rawPa.triple),
    long: cleanActions(rawPa.long),
    press: cleanActions(rawPa.press),
    release: cleanActions(rawPa.release),
  }
  const actions = cleanActions(k?.actions)
  // Legacy click mirror: whichever has content rules; otherwise, empty.
  const click = cleanPa.click.length ? cleanPa.click : actions
  const mqRaw = Number(k?.marqueeSpeed)
  const marqueeSpeed = Number.isFinite(mqRaw) ? Math.min(30, Math.max(2, Math.round(mqRaw))) : undefined
  return {
    label: str(k?.label, 40),
    textTop: str(k?.textTop, 40),
    textBottom: str(k?.textBottom, 40),
    fontSize: num(k?.fontSize, 8, 48, 14),
    textRelief: k?.textRelief === true,
    ...(marqueeSpeed !== undefined ? { marqueeSpeed } : {}),
    emoji: str(k?.emoji, 8),
    icon: str(k?.icon, 48),
    iconImage: isAssetRef(k?.iconImage) ? k.iconImage.slice(0, 200) : '',
    backgroundColor: str(k?.backgroundColor ?? '', 24),
    textColor: str(k?.textColor || '#e8e9eb', 24),
    showTitle: k?.showTitle !== false,
    mode: MODES.includes(k?.mode) ? k.mode : 'seq',
    actions: click.length ? click : actions,
    pressActions: cleanPa,
    rules: (Array.isArray(k?.rules) ? k.rules : []).slice(0, 16).map(cleanRule),
    looks: (Array.isArray(k?.looks) ? k.looks : []).slice(0, 16).map(cleanLook),
    stateVar: str(k?.stateVar ?? '', 40)
  }
}

const eachKeyAction = (key: SharedButtonData, fn: (a: SharedAction) => void) => {
  for (const a of key.actions ?? []) fn(a)
  for (const l of Object.values(key.pressActions ?? {})) {
    if (Array.isArray(l)) for (const a of l) fn(a)
  }
  for (const r of key.rules ?? []) {
    for (const a of r.then ?? []) fn(a)
    for (const a of r.else ?? []) fn(a)
  }
}

export function collectPageIds(key: SharedButtonData): string[] {
  const ids = new Set<string>()
  eachKeyAction(key, (a) => {
    const pid = a?.parameters?.pageId
    if (typeof pid === 'string' && pid) ids.add(pid)
  })
  return [...ids]
}

export function parseSharedDoc(text: string): { doc?: SharedDoc; error?: string } {
  const t = (text ?? '').trim()
  if (!t) return {}
  if (t.length > 200000) return { error: 'codeTooBig' }
  let d: any
  try {
    d = JSON.parse(t)
  } catch {
    return { error: 'notValidJson' }
  }
  if (!d || d.bundeck !== 1 || d.type !== 'key' || !d.key || !Array.isArray(d.key.actions)) {
    return { error: 'invalidKeyCode' }
  }
  const pages: SharedPage[] = (Array.isArray(d.pages) ? d.pages : [])
    .slice(0, 16)
    .filter((x: any) => x && typeof x.id === 'string')
    .map((x: any) => ({
      id: str(x.id, 64),
      name: str(x.name || 'Página', 60),
      is_folder: x.is_folder === 1 ? 1 : 0,
      buttons: (Array.isArray(x.buttons) ? x.buttons : [])
        .filter((b: any) => b && Number.isInteger(b.position))
        .slice(0, 64)
        .map((b: any) => ({ position: b.position, data: cleanKey(b.data) }))
    }))
  const plugins: SharedPlugin[] = (Array.isArray(d.plugins) ? d.plugins : [])
    .slice(0, 16)
    .filter((p: any) => p && typeof p.id === 'string')
    .map((p: any) => ({
      id: str(p.id, 64),
      name: str(p.name || p.id, 60),
      version: str(p.version || '0.0.0', 16),
      by: p.by ? str(p.by, 60) : undefined,
      icon: p.icon ? str(p.icon, 48) : undefined,
      manifest: p.manifest && typeof p.manifest === 'object' ? p.manifest : undefined,
      actions: Array.isArray(p.actions) ? p.actions.slice(0, 32) : undefined,
      marketplaceUrl: typeof p.marketplaceUrl === 'string' ? p.marketplaceUrl.slice(0, 500) : null
    }))
  const vars: SharedVar[] = (Array.isArray(d.vars) ? d.vars : [])
    .slice(0, 32)
    .map(cleanVar)
    .filter((v): v is SharedVar => v !== null)
  return { doc: { bundeck: 1, type: 'key', app: str(d.app || 'BunDeck', 60), key: cleanKey(d.key), pages, plugins, vars } }
}

/** Position of the first free slot, or null if none. */
export function firstFreePosition(total: number, taken: Set<number>): number | null {
  for (let i = 0; i < total; i++) if (!taken.has(i)) return i
  return null
}
