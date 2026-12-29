/**
 * Texto humano de triggers de automatización (listas, recap, auto-nombre).
 * La `t` inyectada es la del store i18n (`t('bd.…')`); testeable sin Vue.
 */

export type TranslateFn = (key: string, params?: Record<string, unknown>) => string

const DAY_KEYS = ['bd.studioDaySun', 'bd.studioDayMon', 'bd.studioDayTue', 'bd.studioDayWed', 'bd.studioDayThu', 'bd.studioDayFri', 'bd.studioDaySat']

/** Descripción corta de UN trigger (el subtítulo de fila en la lista). */
export function describeTrigger(trigger: any, t: TranslateFn): string {
  if (!trigger || typeof trigger !== 'object') return t('bd.studioTriggerPending')
  switch (trigger.kind) {
    case 'time': {
      const days: number[] = Array.isArray(trigger.days) ? trigger.days : []
      if (!days.length) return t('bd.studioEveryDayAt', { time: trigger.at ?? '--:--' })
      // ISO 1(lun)–7(dom) → índice JS Sun=0..Sat=6
      const names = days.map((d) => t(DAY_KEYS[d === 7 ? 0 : d])).join(', ')
      return t('bd.studioAtDays', { time: trigger.at ?? '--:--', days: names })
    }
    case 'interval':
      return t('bd.studioEveryMinutes', { n: trigger.everyMin ?? 15 })
    case 'timer':
      return t('bd.studioEverySeconds', { n: trigger.everySec ?? 5 })
    case 'change':
      return trigger.varName ? t('bd.studioWhenVarChanges', { name: trigger.varName }) : t('bd.studioPickVar')
    case 'var':
      return trigger.varName ? t('bd.studioWhenVarChanges', { name: trigger.varName }) : t('bd.studioPickVar')
    case 'when': {
      const hold = Number(trigger.holdSec ?? 0) > 0 ? ` (${trigger.holdSec}s)` : ''
      return t('bd.studioWhenCond', { cond: String(trigger.cond ?? '').trim() || '…' }) + hold
    }
    case 'start':
      return t('bd.studioAtStart')
    case 'event':
      return t('bd.studioOnEvent', { event: trigger.event ?? '…' })
    case 'load':
      return t('bd.studioOnPageLoad')
    default:
      return String(trigger.kind ?? t('bd.studioTriggerPending'))
  }
}

/** Todos los triggers de una automatización: principal + also (OR). */
export function describeAutomation(a: any, t: TranslateFn): string {
  const parts = [a?.trigger, ...(Array.isArray(a?.also) ? a.also : [])]
    .filter((x) => x && typeof x === 'object')
    .map((tr) => describeTrigger(tr, t))
  return parts.join(` ${t('bd.studioOr')} `) || t('bd.studioTriggerPending')
}

/** ¿El trigger tiene lo mínimo para poder disparar/guardar con sentido? */
export function isTriggerReady(trigger: any): boolean {
  if (!trigger || typeof trigger !== 'object') return false
  switch (trigger.kind) {
    case 'time':
      return /^\d{2}:\d{2}$/.test(String(trigger.at ?? ''))
    case 'interval':
      return Number(trigger.everyMin) >= 1
    case 'timer':
      return Number(trigger.everySec) >= 1
    case 'change':
    case 'var':
      return !!String(trigger.varName ?? '').trim()
    case 'when':
      return !!String(trigger.cond ?? '').trim()
    case 'event':
      return !!String(trigger.event ?? '').trim()
    case 'start':
    case 'load':
      return true
    default:
      return false
  }
}

/**
 * Auto-nombre: «trigger: primera acción» (máx. 80 chars), patrón DashHub.
 * `actionLabel` resuelve el nombre visible de la primera acción simple.
 */
export function autoName(a: any, t: TranslateFn, actionLabel?: (type: string) => string): string {
  const when = isTriggerReady(a?.trigger) ? describeTrigger(a?.trigger, t) : t('bd.studioTriggerPending')
  const first = (Array.isArray(a?.actions) ? a.actions : (Array.isArray(a?.nodes) ? a.nodes : []))
    .find((n: any) => n && (n.kind === 'action' || n.type))
  const label = first ? (actionLabel?.(first.type) ?? first.type) : ''
  const name = label ? `${when}: ${label}` : when
  return name.slice(0, 80)
}

/** Nombre visible de una acción buscándolo en los plugins cargados. */
export function actionLabelOf(type: string, plugins: any[] | undefined): string {
  if (!type) return type
  for (const entry of plugins ?? []) {
    const [pid, pdata] = Array.isArray(entry) ? entry : [entry?.id, entry]
    for (const [aid, adata] of pdata?.actions ?? []) {
      if (`${pid}.${aid}` === type) return adata?.name ?? type
    }
    // Formato plano {id, actions:[{id,name}]} de algunos mocks/listados.
    const acts = pdata?.actions
    if (Array.isArray(acts)) {
      for (const adata of acts) {
        if (`${pid}.${adata?.id ?? adata?.actionId}` === type) return adata?.name ?? type
      }
    }
  }
  return type
}

export type CreatableKind = 'time' | 'interval' | 'change' | 'when' | 'start' | 'event'

/** Trigger recién elegido desde una tarjeta (valores por defecto de UI). */
export function freshTrigger(kind: CreatableKind): Record<string, any> {
  switch (kind) {
    case 'time': return { kind: 'time', at: '09:00', days: [] }
    case 'interval': return { kind: 'interval', everyMin: 30 }
    case 'change': return { kind: 'change', varName: '' }
    case 'when': return { kind: 'when', cond: '', holdSec: 0 }
    case 'start': return { kind: 'start' }
    case 'event': return { kind: 'event', event: '' }
  }
}

/** Etiqueta de hace-cuánto para timestamps en ms (o s si < 1000 en el caller). */
export function agoLabel(tsMs: number, t: TranslateFn, nowMs: number = Date.now()): string {
  const diff = Math.max(0, nowMs - tsMs)
  const sec = Math.floor(diff / 1000)
  if (sec < 5) return t('bd.studioAgoNow')
  if (sec < 60) return t('bd.studioAgoSeconds', { n: sec })
  const min = Math.floor(sec / 60)
  if (min < 60) return t('bd.studioAgoMinutes', { n: min })
  const h = Math.floor(min / 60)
  if (h < 24) return t('bd.studioAgoHours', { n: h })
  return t('bd.studioAgoDays', { n: Math.floor(h / 24) })
}
