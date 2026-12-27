import { ref } from 'vue'
import { ev, evb, intp, usedVarNames, type LookLike } from './useExpressions'
import { getVar, setVarValue, toggleVar, vars, getEnv, displayTick, varsVersion } from './useVars'
import { getOrCreateDeviceId } from '../utils/sessionRouting'
import type { ButtonEntity } from '../types/streamdeck'
import {
  TAP_WINDOW_MS,
  getActionsForKind,
  hasKindContent,
  hasMultiTapContent,
  type PressKind,
} from './usePressActions'

/** Local actions («Lógica» group): run on the client, never on the daemon. */
export const LOCAL_ACTIONS = [
  { type: 'local.set-var', icon: 'Variable', nameKey: 'bd.varSet', defaults: { name: '', expr: '' } },
  { type: 'local.toggle-var', icon: 'ToggleLeft', nameKey: 'bd.varToggle', defaults: { name: '' } },
  { type: 'local.toast', icon: 'MessageSquare', nameKey: 'bd.varToast', defaults: { text: '' } }
] as const

export type Trigger = 'press' | 'long' | 'double' | 'triple' | 'touch-start' | 'touch-end' | 'load' | 'timer' | 'var'

export interface EngineDeps {
  getButton: (pos: number) => ButtonEntity | undefined
  /** Data to run: edited config if selected, otherwise the saved one. */
  getExecData: (pos: number) => any | null
  /** Runs a remote action against the daemon. */
  execRemote: (action: any, ctx: Record<string, any>) => Promise<any>
  toast: (msg: string) => void
  noActionsToast: () => void
  profileName: () => string
  pageName: () => string
  pageId: () => string
  executing: { value: number[] }
  /**
   * Is the key busy on ANOTHER device? (crossed spinner via WS).
   * If so, the local press is ignored too.
   */
  isExternallyExecuting?: (pos: number) => boolean
  /**
   * Best-effort report of `local.*` actions to the daemon (POST /press-logs):
   * they run on the client and never reach the daemon, but they are also
   * key activity and Logs must have no holes. Remote ones are
   * NOT reported here (the daemon already logs them when running).
   */
  reportPress?: (info: {
    actionType: string
    success: boolean
    error?: string | null
    durationMs?: number | null
    ctx: Record<string, any>
  }) => void
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const uid = () => 'g' + Math.random().toString(36).slice(2, 7)

export function createKeyEngine(deps: EngineDeps) {
  const altIndex = new Map<string, number>()
  let depth = 0

  /** A single Date per tick for the whole key sweep (before: one per key). */
  let envTickSeen = -1
  let envSharedNow: Date | null = null
  const env = () => {
    const tick = displayTick.value
    if (tick !== envTickSeen || !envSharedNow) {
      envTickSeen = tick
      envSharedNow = new Date()
    }
    return getEnv(deps.profileName(), deps.pageName(), envSharedNow)
  }

  const interpParams = (params: Record<string, any>, E: Record<string, any>) => {
    const out: Record<string, any> = { ...params }
    for (const k of Object.keys(out)) {
      if (k === 'pageId' || k === 'page_id') continue
      if (typeof out[k] === 'string') out[k] = intp(out[k], E)
    }
    return out
  }

  async function perform(o: any, ctx: Record<string, any>): Promise<void> {
    // Row off from the inspector (`enabled: false`): skipped on the
    // real press. "Probar" runs it anyway (explicit per-row gesture).
    if ((o as any)?.enabled === false) return
    const E = env()
    const t0 = Date.now()
    let localType: string | null =
      typeof o?.type === 'string' && o.type.startsWith('local.') ? o.type : null
    const report = (success: boolean, error?: unknown) => {
      if (!localType) return
      try {
        deps.reportPress?.({
          actionType: localType,
          success,
          error: error == null ? null : String((error as any)?.message ?? error).slice(0, 500),
          durationMs: Date.now() - t0,
          ctx,
        })
      } catch { /* best-effort: the press already ran */ }
    }
    try {
      switch (o?.type) {
        case 'local.set-var': {
          const name = String(o?.parameters?.name ?? '').trim()
          if (!name) throw new Error('Elige una variable')
          if (!getVar(name)) throw new Error(`Variable desconocida «${name}»`)
          setVarValue(name, ev(String(o?.parameters?.expr ?? ''), E))
          report(true)
          break
        }
        case 'local.toggle-var': {
          const name = String(o?.parameters?.name ?? '').trim()
          if (!name) throw new Error('Elige una variable')
          if (!getVar(name)) throw new Error(`Variable desconocida «${name}»`)
          toggleVar(name)
          report(true)
          break
        }
        case 'local.toast': {
          deps.toast(intp(String(o?.parameters?.text ?? ''), E) || '(mensaje vacío)')
          report(true)
          break
        }
        default: {
          localType = null
          await deps.execRemote({ ...o, parameters: interpParams(o?.parameters ?? {}, E) }, ctx)
        }
      }
    } catch (e: any) {
      report(false, e)
      deps.toast(`Error: ${e?.message ?? e}`)
    }
  }

  async function runList(L: any[], parallel: boolean, ctx: Record<string, any>): Promise<void> {
    const list = Array.isArray(L) ? L : []
    if (parallel) {
      await Promise.all(list.map((o) => perform(o, ctx)))
      return
    }
    for (const o of list) {
      await perform(o, ctx)
    }
  }

  async function runRule(K: any, r: any, ctx: Record<string, any>): Promise<void> {
    const op = typeof r?.op === 'string' ? r.op : 'if'
    if (depth < 4) {
      depth++
      try {
        if (op === 'wait-until') {
          const condSrc = String(r?.cond ?? '').trim()
          if (!condSrc) return
          const timeoutMs = Math.min(120000, Math.max(0, Number(r?.timeoutMs ?? 10000) || 0))
          const t0 = Date.now()
          for (;;) {
            let ok = false
            try {
              ok = !!ev(condSrc, env())
            } catch (e: any) {
              deps.toast(`Regla: ${e?.message ?? e}`)
              return
            }
            if (ok) break
            if (Date.now() - t0 >= timeoutMs) {
              deps.toast(`Regla: condición no cumplida en ${timeoutMs} ms`)
              return
            }
            await sleep(100)
          }
          await runList(r.then, false, ctx)
          return
        }
        if (op === 'loop') {
          const rawCount = r?.count
          const count = rawCount === undefined || rawCount === null || String(rawCount).trim() === ''
            ? NaN
            : Math.min(100, Math.max(0, Math.floor(Number(rawCount))))
          if (Number.isFinite(count)) {
            for (let k = 0; k < count; k++) await runList(r.then, false, { ...ctx, iteration: k })
            return
          }
          const whileSrc = String(r?.while ?? r?.cond ?? '').trim()
          if (!whileSrc) return
          let guard = 0
          for (;;) {
            if (guard++ >= 100) {
              deps.toast('Regla: límite de 100 iteraciones superado')
              return
            }
            let ok = false
            try {
              ok = !!ev(whileSrc, env())
            } catch (e: any) {
              deps.toast(`Regla: ${e?.message ?? e}`)
              return
            }
            if (!ok) break
            await runList(r.then, false, { ...ctx, iteration: guard - 1 })
          }
          return
        }
        if (op === 'try-catch') {
          const attempt = Array.isArray(r?.then) ? r.then : []
          if (!attempt.length) return
          // On web `perform` never throws (toast + continue): the try counts as
          // fulfilled and Then runs. The real catch lives
          // on the daemon (executeButtonFlow), which does see errors.
          await runList(attempt, false, ctx)
          return
        }
        let ok = true
        try {
          ok = (r?.cond || '').trim() ? !!ev(r.cond, env()) : true
        } catch (e: any) {
          deps.toast(`Regla: ${e?.message ?? e}`)
          return
        }
        await runList(ok ? r.then : r.else, false, ctx)
      } finally {
        depth--
      }
    }
  }

  function ctxFor(pos: number, trigger?: Trigger): Record<string, any> {
    const b = deps.getButton(pos)
    return {
      buttonId: b?.id ?? null,
      pageId: deps.pageId(),
      profileId: '',
      position: pos,
      // Canonical pressType for the daemon (`button_press_logs.press_type`):
      // the legacy 'press' trigger equals 'short'.
      pressType: !trigger || trigger === 'press' ? 'short' : trigger,
      deviceId: getOrCreateDeviceId(),
      source: 'web',
    }
  }

  async function execKey(pos: number, trigger: Trigger = 'press'): Promise<void> {
    const K = deps.getExecData(pos)
    if (!K) return
    // Maintenance: the dry-run key runs nothing (neither local nor remote).
    if ((K as any)?.disabled === true) return
    // A long press consumes the pending tap (no click may land afterwards).
    if (trigger === 'long') cancelTap(pos)
    const rules = Array.isArray(K.rules) ? K.rules : []
    const kind: PressKind =
      trigger === 'double' ? 'double'
      : trigger === 'triple' ? 'triple'
      : trigger === 'long' ? 'long'
      : trigger === 'touch-start' ? 'press'
      : trigger === 'touch-end' ? 'release'
      : 'click'
    const acts = getActionsForKind(K, kind)
    if (kind === 'click' && !acts.length && !rules.some((r: any) => r?.on && r?.when === 'press')) {
      deps.noActionsToast()
      return
    }
    // No content for this physical gesture: do nothing (no toast).
    if ((kind === 'double' || kind === 'triple' || kind === 'long' || kind === 'press' || kind === 'release') && !hasKindContent(K, kind)) {
      return
    }
    // Per-key lock: if a run is already in progress (local or remote
    // on another device), re-pressing is ignored (not queued).
    // Prevents bursts launching parallel flows against the daemon.
    // Exception: touch-start/touch-end (hold press/release) use
    // the same (key+gesture) lock as the daemon: an in-progress press
    // does not block its release (hold-to-mute) nor vice versa.
    const isHoldGesture = trigger === 'touch-start' || trigger === 'touch-end'
    if (!isHoldGesture && (deps.executing.value.includes(pos) || deps.isExternallyExecuting?.(pos))) return
    if (!isHoldGesture) deps.executing.value.push(pos)
    try {
      const ctx = ctxFor(pos, trigger)
      if (acts.length) {
        if ((K.mode ?? 'seq') === 'par') await runList(acts, true, ctx)
        // `alt` (rotate) applies to click only, same as the daemon.
        else if (kind === 'click' && (K.mode ?? 'seq') === 'alt') {
          const key = `${deps.pageId()}:${pos}`
          const i = altIndex.get(key) ?? 0
          const o = acts[i % acts.length]
          altIndex.set(key, i + 1)
          if (o) await perform(o, ctx)
        } else await runList(acts, false, ctx)
      }
      // Rules with a structural op (wait-until/loop/try-catch): the daemon runs them
      // as flow nodes; on web they evaluate here on the client.
      const when = trigger === 'press' ? 'press' : trigger
      for (const r of rules) {
        if (r?.on && r?.when === when) await runRule(K, r, ctx)
      }
    } finally {
      // The lock lasts exactly as long as the real run (no
      // visual minimum: an extra queue would create a dead zone swallowing
      // legitimate double taps on instant actions).
      if (!isHoldGesture) {
        const i = deps.executing.value.indexOf(pos)
        if (i > -1) deps.executing.value.splice(i, 1)
      }
    }
  }

  // ---- Multi-tap with debounce (Phase B) ----
  // The single click waits TAP_WINDOW_MS only if the key has
  // double/triple content; without it, it runs instantly (no latency penalty).
  // Documented: single-click takes ~340 ms on multi-tap keys.
  const tapState = new Map<number, { n: number; t: ReturnType<typeof setTimeout> | null }>()

  function fireTap(pos: number): void {
    const st = tapState.get(pos)
    tapState.delete(pos)
    if (!st) return
    const kind: PressKind = st.n >= 3 ? 'triple' : st.n === 2 ? 'double' : 'click'
    const trigger: Trigger = kind === 'click' ? 'press' : kind
    void execKey(pos, trigger)
  }

  /** One short touch: debounced to click/double/triple per the key. */
  function tapKey(pos: number): void {
    const K = deps.getExecData(pos)
    if (!K) return
    if (!hasMultiTapContent(K)) {
      void execKey(pos, 'press')
      return
    }
    const prev = tapState.get(pos)
    if (prev?.t) clearTimeout(prev.t)
    const n = Math.min(3, (prev?.n ?? 0) + 1)
    tapState.set(pos, {
      n,
      t: setTimeout(() => fireTap(pos), TAP_WINDOW_MS),
    })
  }

  /** Cancels the pending tap (long consumes it; also on unmount). */
  function cancelTap(pos?: number): void {
    if (pos === undefined) {
      for (const [, st] of tapState) if (st.t) clearTimeout(st.t)
      tapState.clear()
      return
    }
    const st = tapState.get(pos)
    if (st?.t) clearTimeout(st.t)
    tapState.delete(pos)
  }

  /** Tests only: number of accumulated pending touches. */
  function pendingTaps(pos: number): number {
    return tapState.get(pos)?.n ?? 0
  }

  /** Current-page «load» rules (after opening it). */
  function runLoad(getPositions: () => number[]): void {
    if (depth > 2) return
    depth++
    try {
      for (const pos of getPositions()) {
        const K = deps.getExecData(pos)
        if (!K) continue
        for (const r of K.rules ?? []) {
          if (r?.on && r?.when === 'load') void runRule(K, r, ctxFor(pos, 'load'))
        }
      }
    } finally {
      setTimeout(() => { depth-- }, 0)
    }
  }

  /** 1 s tick: timers. Returns whether anything changed (for re-render). */
  function onTick(getPositions: () => number[]): void {
    displayTick.value++
    for (const pos of getPositions()) {
      const K = deps.getExecData(pos)
      if (!K) continue
      for (const r of K.rules ?? []) {
        if (r?.on && r?.when === 'timer') {
          const every = Math.max(1, Math.round(+r.every || 5))
          if (displayTick.value % every === 0) void runRule(K, r, ctxFor(pos, 'timer'))
        }
      }
    }
  }

  /** On variable change: «var» rules observing it. */
  function onVarChange(name: string, getPositions: () => number[]): void {
    if (depth >= 4) return
    depth++
    try {
      for (const pos of getPositions()) {
        const K = deps.getExecData(pos)
        if (!K) continue
        for (const r of K.rules ?? []) {
          if (r?.on && r?.when === 'var' && r?.vn === name) void runRule(K, r, ctxFor(pos, 'var'))
        }
      }
    } finally {
      setTimeout(() => { depth-- }, 0)
    }
  }

  /** Effective appearance of a key (looks + {{vars}} in the title).
   *
   *  Memoization per key: the template reads ~10 props per key and the global
   *  tick re-fires the render every second. For static keys (no
   *  conds in looks nor {{}} in texts) the last result is reused with no
   *  re-evaluation. For dynamic keys, the cache invalidates only if
   *  the content, the used-vars values, or the tick when it uses
   *  time built-ins (hour/minute/second/day) changes.
   */
  interface DispEntry {
    sig: string
    result: any
    usedVars: string[]
    timeDep: boolean
    envSig: string
    /** varsVersion at computation: a newer version may carry variables that
     *  did not exist yet (poll-created), so the dep list must be rebuilt. */
    vv: number
  }
  const dispCache = new Map<string, DispEntry>()
  /** Dependency-list equality (stable order: the store's). */
  const sameStrArr = (a: string[], b: string[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i])
  /** Time-changing built-ins: only then does the tick invalidate. */
  const TIME_RE = /(^|[^\p{L}\p{N}_])(hora|minuto|segundo|dia)(?![\p{L}\p{N}_])/u
  /** perfil/pagina also go to the env: if they change, the cache must invalidate. */
  const SCOPE_RE = /(^|[^\p{L}\p{N}_])(perfil|pagina)(?![\p{L}\p{N}_])/u

  const dispTextOf = (raw: any): string => {
    const parts: string[] = []
    for (const l of (Array.isArray(raw?.looks) ? raw.looks : [])) {
      parts.push(
        String(l?.cond ?? ''), String(l?.t ?? ''),
        String((l as any)?.tt ?? ''), String((l as any)?.tb ?? ''),
      )
    }
    parts.push(
      String(raw?.label ?? ''), String(raw?.textTop ?? ''),
      String(raw?.textBottom ?? ''), String(raw?.title ?? ''),
      String(raw?.badge ?? '')
    )
    return parts.join('\n')
  }
  const rawSigOf = (raw: any): string => {
    try {
      return JSON.stringify([
        raw?.label, raw?.textTop, raw?.textBottom, raw?.title,
        raw?.icon, raw?.iconImage, raw?.emoji, raw?.textColor,
        raw?.backgroundColor, raw?.fontSize, raw?.textRelief, raw?.showTitle,
        raw?.marqueeSpeed,
        raw?.dynamicValue, raw?.badge,
        (Array.isArray(raw?.looks) ? raw.looks : []).map((l: any) => [l?.cond, l?.t, l?.tt ?? l?.top, l?.tb ?? l?.bottom, l?.i, l?.c, l?.bg, l?.fs ?? l?.fontSize, l?.sh ?? l?.relief]),
      ])
    } catch {
      return String((raw?.label ?? '') + (raw?.icon ?? '') + (raw?.looks?.length ?? 0))
    }
  }

  function resolveDisplay(pos: number): any {
    const raw = deps.getExecData(pos)
    if (!raw) return raw
    const btn = deps.getButton(pos)
    const key = btn?.id ? `id:${btn.id}` : `pos:${pos}`
    const sig = rawSigOf(raw)
    const cached = dispCache.get(key)
    // Subscribe to the tick and the vars version: without these reads the
    // parent computed does not re-render when a second passes or a var changes.
    const tick = displayTick.value
    void varsVersion.value

    let usedVars: string[]
    let timeDep: boolean
    if (cached && cached.sig === sig) {
      usedVars = cached.usedVars
      timeDep = cached.timeDep
      if (cached.vv !== varsVersion.value) {
        // The variable set changed since the last compute: rebuild
        // the dependency list (a variable created after the first paint
        // -e.g. by an http.api-poll poll- must enter
        // usedVars so the {{var}} title and looks follow it live
        // ). If neither list nor values change, the cached object is kept
        // (memoization against foreign changes).
        usedVars = usedVarNames(dispTextOf(raw), vars.value.map((v) => v.n))
      }
      // No relevant changes: reuse with no re-evaluation.
      let envSig = timeDep ? `t${tick}\u0000` : ''
      for (const n of usedVars) envSig += String(getVar(n)?.v ?? '') + '\u0000'
      if (envSig === cached.envSig && sameStrArr(usedVars, cached.usedVars)) return cached.result
    } else {
      const text = dispTextOf(raw)
      const names = vars.value.map((v) => v.n)
      // The dependency list recomputes when ANY variable changes
      // (vv): a variable created after the first paint
      // (e.g. by an http.api-poll poll) must enter usedVars so
      // the {{var}} title and looks follow it live.
      usedVars = usedVarNames(text, names)
      timeDep = TIME_RE.test(text) || SCOPE_RE.test(text)
    }

    const E = env()
    const looks = Array.isArray(raw.looks) ? raw.looks : []
    const L = looks.find((l: any) => l?.cond && evb(l.cond, E))
    let result: any
    const badgeText = String(intp(String(raw.badge ?? ''), E) ?? '').trim()
    const numFs = (v: unknown): number | null => {
      const n = Number(v)
      return Number.isFinite(n) && n > 0 ? Math.min(48, Math.max(8, Math.round(n))) : null
    }
    const boolSh = (v: unknown): boolean | null =>
      typeof v === 'boolean' ? v : null
    if (!L) {
      const hasTpl = /\{\{/.test(String(raw.label ?? '') + String(raw.textTop ?? '') + String(raw.textBottom ?? '') + String(raw.badge ?? ''))
      result = hasTpl || usedVars.length || timeDep
        ? {
            ...raw,
            label: intp(raw.label ?? '', E),
            textTop: intp(raw.textTop ?? '', E),
            textBottom: intp(raw.textBottom ?? '', E),
            badge: badgeText,
          }
        : { ...raw }
    } else {
      const lookFs = numFs((L as any)?.fs ?? (L as any)?.fontSize) ?? raw.fontSize
      const lookShRaw = boolSh((L as any)?.sh ?? (L as any)?.relief)
      result = {
        ...raw,
        label: intp(L.t || raw.label || '', E),
        textTop: typeof (L as any)?.tt === 'string' ? intp((L as any).tt, E) : intp(raw.textTop ?? '', E),
        textBottom: typeof (L as any)?.tb === 'string' ? intp((L as any).tb, E) : intp(raw.textBottom ?? '', E),
        icon: L.i || raw.icon || 'zap',
        textColor: L.c != null ? (hexColor(L.c) ?? COLORS[L.c as number] ?? raw.textColor) : raw.textColor,
        backgroundColor: L.bg ? (hexColor(L.bg) ?? BGS[L.bg as number] ?? raw.backgroundColor) : raw.backgroundColor,
        fontSize: lookFs,
        textRelief: lookShRaw ?? raw.textRelief,
        badge: badgeText
      }
    }
    let envSig = timeDep ? `t${tick}\u0000` : ''
    for (const n of usedVars) envSig += String(getVar(n)?.v ?? '') + '\u0000'
    const entry: DispEntry = { sig, result, usedVars, timeDep, envSig, vv: varsVersion.value }
    dispCache.set(key, entry)
    if (dispCache.size > 500) {
      const first = dispCache.keys().next()
      if (!first.done) dispCache.delete(first.value)
    }
    return result
  }

  /** Tests only: clears the appearance cache. */
  function clearDisplayCache(): void {
    dispCache.clear()
  }

  return { execKey, tapKey, cancelTap, pendingTaps, runLoad, onTick, onVarChange, resolveDisplay, clearDisplayCache, uid }
}

export const COLORS = ['#e8e9eb', '#e8b04e', '#86cba5', '#82b4ea', '#ec8e7f', '#c7a6e0']
const BGS: Array<string | undefined> = [undefined, '#5a2b2b', '#2b5a3a', '#2b3f5a', '#5a4a24', '#4b315e']
/** Free color `#rrggbb` in a look (versus palette index). */
const HEX_RE = /^#[0-9a-fA-F]{6}$/
const hexColor = (v: unknown): string | undefined =>
  (typeof v === 'string' && HEX_RE.test(v) ? v : undefined)

/** Variables used by a key (actions + rules + looks) and their pages. */
export function keyUsedVars(key: any, pages: Array<{ buttons: Array<{ data: any }> }>, allNames: string[]): string[] {
  const parts: string[] = []
  const push = (a: any) => {
    parts.push(JSON.stringify(a?.parameters ?? {}), String(a?.type ?? ''))
  }
  for (const a of key?.actions ?? []) push(a)
  for (const pa of Object.values(key?.pressActions ?? {})) {
    if (Array.isArray(pa)) for (const a of pa) push(a)
  }
  for (const r of key?.rules ?? []) {
    parts.push(String(r?.cond ?? ''), String(r?.vn ?? ''))
    for (const a of r?.then ?? []) push(a)
    for (const a of r?.else ?? []) push(a)
  }
  for (const l of key?.looks ?? []) parts.push(String(l?.cond ?? ''), String(l?.t ?? ''), String((l as any)?.tt ?? ''), String((l as any)?.tb ?? ''))
  for (const p of pages ?? []) for (const b of p.buttons ?? []) {
    for (const a of b?.data?.actions ?? []) push(a)
    for (const r of b?.data?.rules ?? []) {
      parts.push(String(r?.cond ?? ''))
      for (const a of r?.then ?? []) push(a)
      for (const a of r?.else ?? []) push(a)
    }
    for (const l of b?.data?.looks ?? []) parts.push(String(l?.cond ?? ''), String(l?.t ?? ''), String((l as any)?.tt ?? ''), String((l as any)?.tb ?? ''))
  }
  return usedVarNames(parts.join('\n'), allNames)
}

export type { LookLike }
export { vars, getVar }
