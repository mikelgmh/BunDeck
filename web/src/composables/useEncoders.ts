/**
 * useEncoders — forma de datos de un dial/encoder (item 232, Fase 2).
 *
 * Espejo web de `EncoderData` (daemon/src/db.ts, Fase 4): el contenido
 * de cada trigger vive en `data.triggers` como listas de acciones de
 * la UI (`{id, type, parameters}`), igual que `pressActions` en teclas;
 * el daemon las convierte a nodos al ejecutar (y también acepta nodos
 * de flow ya construidos). `touch`/`longTouch`/`swipe` se conservan
 * intactos al guardar: son de la tira táctil (item 233), aún sin uso.
 *
 * Claves de subtab usadas por el inspector y la paleta:
 *   'ccw' | 'cw' | 'push:short' | 'push:long' | 'push:double' | 'push:triple'
 */

export type EncoderPushKind = 'short' | 'long' | 'double' | 'triple'
export type EncoderTabKey = 'ccw' | 'cw' | `push:${EncoderPushKind}`

export interface EncoderDataShape {
  label?: string
  icon?: any
  triggers?: {
    cw?: any[]
    ccw?: any[]
    push?: Partial<Record<EncoderPushKind, any[]>>
    touch?: any
    longTouch?: any
    swipe?: any
    [key: string]: any
  }
  feedback?: { titleTemplate?: string; valueVar?: string; format?: string }
  [key: string]: any
}

const asList = (v: unknown): any[] => (Array.isArray(v) ? v : [])

const isRecord = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/** Data de dial vacía con la forma persistida completa (push por tipo). */
export function emptyEncoderData(): EncoderDataShape {
  return {
    triggers: {
      cw: [],
      ccw: [],
      push: { short: [], long: [], double: [], triple: [] },
    },
  }
}

/** Normaliza un `data` crudo del daemon a la forma de trabajo (sin perder claves). */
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
      push: {
        short: asList(push.short),
        long: asList(push.long),
        double: asList(push.double),
        triple: asList(push.triple),
      },
    },
  }
}

/** Lista de acciones de un subtab. */
export function encoderListFor(data: EncoderDataShape | undefined | null, key: EncoderTabKey): any[] {
  if (!isRecord(data)) return []
  const t = (data.triggers ?? {}) as any
  if (key === 'cw' || key === 'ccw') return asList(t[key])
  const kind = key.slice('push:'.length) as EncoderPushKind
  return asList(t.push?.[kind])
}

/** Devuelve un data NUEVO con la lista del subtab fijada (conserva el resto, incl. touch/swipe). */
export function setEncoderList(
  data: EncoderDataShape | undefined | null,
  key: EncoderTabKey,
  list: any[],
): EncoderDataShape {
  const next = normalizeEncoderData(data)
  const clean = asList(list).filter((a) => a && typeof a === 'object')
  if (key === 'cw' || key === 'ccw') {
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

/** Path de paleta del inspector de dial → clave de subtab (null si no es de dial). */
export function parseEncoderPalettePath(path: string): EncoderTabKey | null {
  if (path === 'encoder:cw' || path === 'encoder:ccw') return path.slice('encoder:'.length) as EncoderTabKey
  const m = /^encoder:push:(short|long|double|triple)$/.exec(path)
  return m ? (`push:${m[1]}` as EncoderTabKey) : null
}

/** Contexto de prueba "Probar" por subtab (mismo camino que el driver HW). */
export function encoderTestContext(key: EncoderTabKey): {
  trigger: 'cw' | 'ccw' | 'push'
  pressType?: EncoderPushKind
  ticks: number
  pressed: boolean
} {
  if (key === 'cw') return { trigger: 'cw', ticks: 1, pressed: false }
  if (key === 'ccw') return { trigger: 'ccw', ticks: -1, pressed: false }
  const pressType = key.slice('push:'.length) as EncoderPushKind
  // pressed según el subtipo: el long dispara con el dial aún pulsado;
  // short/double/triple disparan tras soltar.
  return { trigger: 'push', pressType, ticks: 0, pressed: pressType === 'long' }
}
