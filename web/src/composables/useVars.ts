import { ref } from 'vue'
import { IDRE, RES, baseEnv } from './useExpressions'
import type { VarDef } from '../types/streamdeck'

const LS_KEY = 'bundeck:vars'

export const vars = ref<VarDef[]>(load())
/** Display tick: the engine increments it every second to re-evaluate conditions. */
export const displayTick = ref(0)
/** Variables version: incremented with each mutation (to invalidate caches). */
export const varsVersion = ref(0)

const bumpVars = () => { varsVersion.value++ }

type Listener = (name: string) => void
const listeners = new Set<Listener>()
export function onVarChange(cb: Listener): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

function load(): VarDef[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) ?? 'null')
    if (Array.isArray(raw)) {
      return raw
        .filter((v) => v && typeof v.n === 'string' && IDRE.test(v.n) && !RES.includes(v.n.toLowerCase()))
        .slice(0, 64)
        .map((v) => ({ n: v.n.slice(0, 40), t: v.t === 'bool' ? 'bool' : v.t === 'txt' ? 'txt' : 'num', v: coerceVal(v.t, v.v) }))
    }
  } catch { /* noop */ }
  return defaultVars()
}

function persist() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(vars.value))
  } catch { /* noop */ }
}

export function defaultVars(): VarDef[] {
  return [
    { n: 'contador', t: 'num', v: 0 },
    { n: 'micSilenciado', t: 'bool', v: false },
    { n: 'modoDirecto', t: 'txt', v: 'charla' }
  ]
}

export function coerceVal(t: VarDef['t'], v: any): number | string | boolean {
  if (t === 'num') { const x = +v; return Number.isFinite(x) ? x : 0 }
  if (t === 'bool') return v === true || v === 'true' || (typeof v === 'number' && v !== 0)
  return String(v ?? '')
}

/** Daemon types (text|numeric|bool|color) -> local types (txt|num|bool). */
export function daemonTypeToLocal(t: unknown): VarDef['t'] | undefined {
  const s = String(t ?? '').toLowerCase()
  if (s === 'bool' || s === 'boolean') return 'bool'
  if (s === 'numeric' || s === 'num' || s === 'number') return 'num'
  if (s === 'text' || s === 'txt' || s === 'string' || s === 'color' || s === 'colour') return 'txt'
  return undefined
}

/** Local types -> daemon types (to create/re-type on the fly). */
export function localTypeToDaemon(t: VarDef['t']): string {
  return t === 'bool' ? 'bool' : t === 'num' ? 'numeric' : 'text'
}

/**
 * Web -> daemon push over WS (`variable.set`): local variable edits
 * (inspector grid, Settings) must reach the hardware and the
 * daemon rules, not stay only in localStorage. The daemon
 * answers with a `variable.changed` broadcast returning the value to us.
 * Best-effort: with no registered socket it does nothing.
 */
type VarPushSender = (message: unknown) => void
let varPushSender: VarPushSender | null = null
export function setVarPushSender(fn: VarPushSender | null): void {
  varPushSender = fn
}
/** Sends {name, value, type} to the daemon. Returns false with no socket. */
export function pushVarToDaemon(name: string): boolean {
  const v = getVar(name)
  if (!v || !varPushSender) return false
  try {
    varPushSender({ type: 'variable.set', payload: { name: v.n, value: v.v, type: localTypeToDaemon(v.t) } })
    return true
  } catch { return false }
}

export function persistVars(): void {
  persist()
}

export function getVar(name: string): VarDef | undefined {
  return vars.value.find((x) => x.n === name)
}

export function setVarValue(name: string, val: any): boolean {
  const v = getVar(name)
  if (!v) return false
  const nv = v.t === 'num' ? (Number.isFinite(+val) ? +val : 0) : v.t === 'bool' ? !!val : String(val)
  if (nv === v.v) return false
  v.v = nv as any
  persist()
  bumpVars()
  listeners.forEach((cb) => { try { cb(name) } catch { /* noop */ } })
  return true
}

export function toggleVar(name: string): boolean {
  const v = getVar(name)
  if (!v) return false
  const nv = v.t === 'bool' ? !v.v : v.t === 'num' ? (v.v ? 0 : 1) : v.v ? '' : 'sí'
  return setVarValue(name, nv)
}

export function addVar(n?: string): VarDef {
  let i = 1
  let name = (n || '').trim()
  if (!name || !IDRE.test(name) || RES.includes(name.toLowerCase()) || getVar(name)) {
    while (getVar(`variable${i}`)) i++
    name = `variable${i}`
  }
  const v: VarDef = { n: name.slice(0, 40), t: 'num', v: 0 }
  vars.value.push(v)
  persist()
  bumpVars()
  return v
}

export function removeVar(name: string): VarDef | null {
  const i = vars.value.findIndex((x) => x.n === name)
  if (i < 0) return null
  const [v] = vars.value.splice(i, 1)
  persist()
  bumpVars()
  return v
}

/**
 * Merges a daemon value (WS `variable.changed`, typed-variables service)
 * into the local store with no reload. Creates the variable if missing
 * (action-exposed ones are born on the daemon, not in Settings).
 * Daemon -> local types: bool->bool, numeric->num, text/color->txt.
 * If the payload carries no type (old daemon), the local one is kept.
 */
export function upsertRemoteVar(name: string, value: unknown, type?: string): void {
  if (typeof name !== 'string' || !IDRE.test(name) || RES.includes(name.toLowerCase())) return
  const v = getVar(name)
  const mapped = daemonTypeToLocal(type)
  const t: VarDef['t'] = mapped ?? v?.t ?? 'txt'
  const nv = coerceVal(t, value)
  if (!v) {
    vars.value.push({ n: name.slice(0, 40), t, v: nv })
    persist()
    bumpVars()
    listeners.forEach((cb) => { try { cb(name) } catch { /* noop */ } })
    return
  }
  if (v.t !== t) v.t = t
  if (nv !== v.v) {
    v.v = nv
    persist()
    bumpVars()
    listeners.forEach((cb) => { try { cb(name) } catch { /* noop */ } })
  }
}

export function importVar(def: { n: string; t: VarDef['t']; v: any }): boolean {
  if (getVar(def.n)) return false
  if (!IDRE.test(def.n) || RES.includes(def.n.toLowerCase())) return false
  vars.value.push({ n: def.n.slice(0, 40), t: def.t === 'bool' ? 'bool' : def.t === 'txt' ? 'txt' : 'num', v: coerceVal(def.t, def.v) })
  persist()
  bumpVars()
  return true
}

/** Evaluation environment: variables + built-ins. `now` reuses an already-created Date
 *  (the engine creates one per tick instead of one per key). */
export function getEnv(perfil = '', pagina = '', now?: Date): Record<string, any> {
  return baseEnv(vars.value, perfil, pagina, now)
}
