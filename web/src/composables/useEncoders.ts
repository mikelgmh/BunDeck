/**
 * useEncoders - dial/encoder data shape (item 232, Phase 2).
 *
 * Web mirror of `EncoderData` (daemon/src/db.ts, Phase 4): each trigger's
 * content lives in `data.triggers` as UI action lists
 * (`{id, type, parameters}`), same as `pressActions` on keys;
 * the daemon converts them to nodes when running (and also accepts already-built
 * flow nodes). The touch strip (item 233) adds the flat `touch` lists
 * (short tap), `longTouch` (long press) and `swipe`
 * (sweep), and the `feedback` block paints title+value on the segment.
 *
 * Subtab keys used by the inspector and the palette:
 *   'ccw' | 'cw' | 'push:short' | 'push:long' | 'push:double' | 'push:triple'
 *   | 'touch' | 'longTouch' | 'swipe'
 */

export type EncoderPushKind = 'short' | 'long' | 'double' | 'triple'
export type EncoderStripKind = 'touch' | 'longTouch' | 'swipe'
export type EncoderTabKey = 'ccw' | 'cw' | `push:${EncoderPushKind}` | EncoderStripKind

export interface EncoderDataShape {
  label?: string
  icon?: any
  triggers?: {
    cw?: any[]
    ccw?: any[]
    push?: Partial<Record<EncoderPushKind, any[]>>
    touch?: any[]
    longTouch?: any[]
    swipe?: any[]
    [key: string]: any
  }
  feedback?: { titleTemplate?: string; valueVar?: string; format?: string }
  [key: string]: any
}

const asList = (v: unknown): any[] => (Array.isArray(v) ? v : [])

const isRecord = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/** Empty dial data with the full persisted shape (push by type). */
export function emptyEncoderData(): EncoderDataShape {
  return {
    triggers: {
      cw: [],
      ccw: [],
      push: { short: [], long: [], double: [], triple: [] },
      touch: [],
      longTouch: [],
      swipe: [],
    },
  }
}

/** Normalizes a raw daemon `data` to the working shape (losing no keys). */
export function normalizeEncoderData(data?: any): EncoderDataShape {
  const base = emptyEncoderData()
  if (!isRecord(data)) return base
  const t = isRecord(data.triggers) ? data.triggers : {}
  const push = isRecord(t.push) ? t.push : {}
  return {
    ...data,
    triggers: {
      ...t,
      ccw: asList(t.ccw),
      cw: asList(t.cw),
      touch: asList(t.touch),
      longTouch: asList(t.longTouch),
      swipe: asList(t.swipe),
      push: {
        short: asList(push.short),
        long: asList(push.long),
        double: asList(push.double),
        triple: asList(push.triple),
      },
    },
  }
}

/** Action list of a subtab. */
export function encoderListFor(data: EncoderDataShape | undefined | null, key: EncoderTabKey): any[] {
  if (!isRecord(data)) return []
  const t = (data.triggers ?? {}) as any
  if (key === 'cw' || key === 'ccw' || key === 'touch' || key === 'longTouch' || key === 'swipe') return asList(t[key])
  const kind = key.slice('push:'.length) as EncoderPushKind
  return asList(t.push?.[kind])
}

/** Returns a NEW data with the subtab list pinned (keeps the rest, incl. touch/swipe). */
export function setEncoderList(
  data: EncoderDataShape | undefined | null,
  key: EncoderTabKey,
  list: any[],
): EncoderDataShape {
  const next = normalizeEncoderData(data)
  const clean = asList(list).filter((a) => a && typeof a === 'object')
  if (key === 'cw' || key === 'ccw' || key === 'touch' || key === 'longTouch' || key === 'swipe') {
    next.triggers = { ...next.triggers, [key]: clean }
  } else {
    const kind = key.slice('push:'.length) as EncoderPushKind
    next.triggers = {
      ...next.triggers,
      push: { ...(next.triggers?.push ?? {}), [kind]: clean },
    }
  }
  return next
}

/** Dial-inspector palette path -> subtab key (null if not a dial one). */
export function parseEncoderPalettePath(path: string): EncoderTabKey | null {
  if (path === 'encoder:cw' || path === 'encoder:ccw') return path.slice('encoder:'.length) as EncoderTabKey
  if (path === 'encoder:touch' || path === 'encoder:longTouch' || path === 'encoder:swipe') return path.slice('encoder:'.length) as EncoderTabKey
  const m = /^encoder:push:(short|long|double|triple)$/.exec(path)
  return m ? (`push:${m[1]}` as EncoderTabKey) : null
}

/** "Probar" test context per subtab (same path as the HW driver). */
export function encoderTestContext(key: EncoderTabKey): {
  trigger: 'cw' | 'ccw' | 'push' | 'touch' | 'longTouch' | 'swipe'
  pressType?: EncoderPushKind
  ticks: number
  pressed: boolean
  position?: { x: number; y: number }
  from?: { x: number; y: number }
  to?: { x: number; y: number }
} {
  if (key === 'cw') return { trigger: 'cw', ticks: 1, pressed: false }
  if (key === 'ccw') return { trigger: 'ccw', ticks: -1, pressed: false }
  // Touch strip (item 233): position inside the 200x100 segment.
  if (key === 'touch') return { trigger: 'touch', ticks: 0, pressed: false, position: { x: 100, y: 50 } }
  if (key === 'longTouch') return { trigger: 'longTouch', ticks: 0, pressed: false, position: { x: 100, y: 50 } }
  if (key === 'swipe') {
    const from = { x: 20, y: 50 }
    const to = { x: 180, y: 50 }
    return { trigger: 'swipe', ticks: 0, pressed: false, position: from, from, to }
  }
  const pressType = key.slice('push:'.length) as EncoderPushKind
  // pressed per subtype: long fires with the dial still held;
  // short/double/triple fire after release.
  return { trigger: 'push', pressType, ticks: 0, pressed: pressType === 'long' }
}
