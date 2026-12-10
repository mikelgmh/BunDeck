/**
 * Etiqueta e icono automáticos al añadir la primera acción de una tecla.
 *
 * Cuando una tecla vacía (sin texto ni visual propios) recibe su ÚNICA
 * acción directa, hereda de esa acción:
 * - `label`: nombre localizado del manifiesto (misma fuente que la
 *   biblioteca: `localizeActionField`, es/en con fallback en).
 * - `icon`: icono declarado por la acción, reutilizado tal cual.
 *
 * Criterio de mapeo icono→acción (genérico, sin switch por acción):
 * - Acciones de plugin: `adata.icon` del manifiesto tal cual. La UI ya lo
 *   resuelve por nombre dinámico (`useDynamicIcon`: Lucide PascalCase como
 *   `Gamepad2`, marca `si:<slug>` de `useSimpleIcons` o Material
 *   `mdi:<kebab>` de `useMdiIcons`); si el manifiesto
 *   no declara icono o trae un formato no válido para la UI, no se toca el
 *   icono de la tecla (el creador aplica después el Zap por defecto).
 * - Acciones locales (`local.*`): mismo icono estático que la biblioteca y
 *   las tarjetas (`ActionCard`/`ActionsPanel`: `Variable`, `ToggleLeft`,
 *   `MessageSquare`); el texto sale de `t('bd.varSet' | 'bd.varToggle' |
 *   'bd.varToast')`, sin strings hardcodeadas.
 *
 * Garantías:
 * - Solo actúa cuando la tecla queda con UNA única acción directa
 *   (click+double+triple+long, vía `normalizePressActions`). Con 0 o 2+ no
 *   toca nada: el contenido previo del usuario jamás se sobrescribe.
 * - Con 1 acción, solo rellena los campos vacíos: `label`/`textTop`/
 *   `textBottom` con texto se conservan (no se pisa la etiqueta), e
 *   `icon`/`iconImage`/`emoji` con valor se conservan (la imagen propia o
 *   el icono elegido mandan, aunque el nombre no sea un Lucide válido).
 * - Las acciones en reglas (`then`/`else`) no cuentan: son condicionales,
 *   no la acción directa de la tecla.
 * - Solo acciones `plain` (ejecución): las de superficie viva (`control`
 *   con widget propio, `data` con valor dinámico) pintan su propio
 *   contenido — una pegatina estática taparía el título del widget o
 *   metería ruido bajo la métrica (p. ej. `pc-vitals.monitor`).
 */

import { findActionAdata, actionTypeSurfaceKind } from './useActionPresentation'
import { localizeActionField } from './usePluginLocale'
import { normalizePressActions } from './usePressActions'

/** Icono estático de cada acción local (igual que ActionCard/ActionsPanel). */
export const LOCAL_ACTION_ICONS: Record<string, string> = {
  'local.set-var': 'Variable',
  'local.toggle-var': 'ToggleLeft',
  'local.toast': 'MessageSquare',
}

/** Clave i18n del nombre de cada acción local (es/en en es.json/en.json). */
export const LOCAL_ACTION_NAME_KEYS: Record<string, string> = {
  'local.set-var': 'bd.varSet',
  'local.toggle-var': 'bd.varToggle',
  'local.toast': 'bd.varToast',
}

/**
 * ¿Nombre de icono utilizable por la UI? Lucide PascalCase (`Gamepad2`),
 * marca Simple Icons (`si:steam`) o Material (`mdi:home-assistant`). El render
 * (`dynamicIcon`) cae a `Settings` con otro formato, así que esos valores no
 * se heredan.
 */
export function isValidButtonIconName(name: unknown): boolean {
  if (typeof name !== 'string' || !name) return false
  return (
    /^[A-Za-z][A-Za-z0-9]*$/.test(name) ||
    /^si:[a-z0-9]+$/.test(name) ||
    /^mdi:[a-z0-9]+(-[a-z0-9]+)*$/.test(name)
  )
}

export interface ActionDefaultContext {
  /** Tipo completo de la acción añadida (`steam.launch-game`, `local.toast`…). */
  type: string
  /** Lista `plugins` del store (parejas `[pid, pdata]`). */
  plugins: any[] | undefined
  /** Idioma efectivo (`currentLocale.value`, `es` o `en`). */
  locale: string
  /** Traductor `t` de la app (solo para `local.*`; sin él esas etiquetas quedan vacías). */
  t?: (key: string) => string
}

/** Icono por defecto aportado por la acción (o null si no declara uno válido). */
export function resolveActionDefaultIcon(type: string, plugins: any[] | undefined): string | null {
  if (typeof type === 'string' && LOCAL_ACTION_ICONS[type]) return LOCAL_ACTION_ICONS[type]
  const icon = findActionAdata(plugins, type)?.icon
  return isValidButtonIconName(icon) ? (icon as string) : null
}

/** Etiqueta por defecto aportada por la acción (o '' si no hay nombre). */
export function resolveActionDefaultLabel(ctx: ActionDefaultContext): string {
  const { type, plugins, locale, t } = ctx
  if (typeof type === 'string' && LOCAL_ACTION_NAME_KEYS[type]) {
    try {
      const s = t?.(LOCAL_ACTION_NAME_KEYS[type])
      return typeof s === 'string' ? s : ''
    } catch {
      return ''
    }
  }
  const adata = findActionAdata(plugins, type)
  if (!adata) return ''
  return localizeActionField(adata, 'name', locale, '')
}

const blank = (v: unknown): boolean => typeof v !== 'string' || v.trim().length === 0

/** ¿La tecla ya tiene texto propio (etiqueta o líneas superior/inferior)? */
export function hasCustomLabel(data: any): boolean {
  if (!data || typeof data !== 'object') return false
  return !blank(data.label) || !blank(data.textTop) || !blank(data.textBottom)
}

/** ¿La tecla ya tiene visual propio (icono, imagen o emoji)? */
export function hasCustomVisual(data: any): boolean {
  if (!data || typeof data !== 'object') return false
  return !blank(data.icon) || !blank(data.iconImage) || !blank(data.emoji)
}

/** Nº de acciones directas (click+double+triple+long, sin reglas). */
export function countDirectActions(data: any): number {
  if (!data || typeof data !== 'object') return 0
  try {
    const lists = normalizePressActions(data)
    return (['click', 'double', 'triple', 'long'] as const).reduce(
      (n, k) => n + (Array.isArray(lists[k]) ? lists[k].length : 0),
      0,
    )
  } catch {
    return 0
  }
}

/**
 * Hereda etiqueta e icono de la acción si la tecla queda con esa como ÚNICA
 * acción directa y no tenía texto/visual propios. Devuelve el mismo objeto
 * cuando no hay nada que heredar (sin copiar), o una copia con los campos
 * rellenos. Nunca borra ni pisa valores existentes.
 */
export function applySingleActionDefaults<T extends Record<string, any>>(
  data: T,
  ctx: ActionDefaultContext,
): T {
  if (!data || typeof data !== 'object') return data
  if (countDirectActions(data) !== 1) return data
  // Superficie viva (widget `control` o valor dinámico `data`): el contenido
  // lo pinta la propia acción; no se hereda etiqueta ni icono estáticos.
  if (actionTypeSurfaceKind(ctx.plugins, ctx.type) !== 'plain') return data
  const needLabel = !hasCustomLabel(data)
  const needIcon = !hasCustomVisual(data)
  if (!needLabel && !needIcon) return data
  const label = needLabel ? resolveActionDefaultLabel(ctx) : ''
  const icon = needIcon ? resolveActionDefaultIcon(ctx.type, ctx.plugins) : null
  if (!label && !icon) return data
  const next: Record<string, any> = { ...data }
  if (label) next.label = label
  if (icon) next.icon = icon
  return next as T
}
