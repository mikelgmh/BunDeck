/**
 * Automatic label and icon when adding a key's first action.
 *
 * When an empty key (no own text or visual) receives its ONLY
 * direct action, it inherits from that action:
 * - `label`: localized manifest name (same source as the
 *   library: `localizeActionField`, es/en with en fallback).
 * - `icon`: icon declared by the action, reused as-is.
 *
 * Icon->action mapping criterion (generic, no per-action switch):
 * - Plugin actions: `adata.icon` from the manifest as-is. The UI already
 *   resolves it by dynamic name (`useDynamicIcon`: Lucide PascalCase like
 *   `Gamepad2`, `si:<slug>` brand from `useSimpleIcons` or Material
 *   `mdi:<kebab>` from `useMdiIcons`); if the manifest
 *   declares no icon or an invalid format for the UI, the key icon is left
 *   untouched (the creator later applies the Zap default).
 * - Local actions (`local.*`): same static icon as the library and the
 *   cards (`ActionCard`/`ActionsPanel`: `Variable`, `ToggleLeft`,
 *   `MessageSquare`); the text comes from `t('bd.varSet' | 'bd.varToggle' |
 *   'bd.varToast')`, with no hardcoded strings.
 *
 * Guarantees:
 * - Only acts when the key ends up with ONE single direct action
 *   (click+double+triple+long, via `normalizePressActions`). With 0 or 2+ it
 *   touches nothing: the user's previous content is never overwritten.
 * - With 1 action, only empty fields fill: `label`/`textTop`/
 *   `textBottom` with text are kept (the label is not clobbered), and
 *   `icon`/`iconImage`/`emoji` with a value are kept (own image or chosen
 *   icon wins, even if the name is not a valid Lucide).
 * - Actions in rules (`then`/`else`) do not count: they are conditional,
 *   not the key's direct action.
 * - `plain` (run) actions only: live-surface ones (`control`
 *   with own widget, `data` with a dynamic value) paint their own
 *   content - a static sticker would cover the widget title or
 *   add noise under the metric (e.g. `pc-vitals.monitor`).
 */

import { findActionAdata, actionTypeSurfaceKind } from './useActionPresentation'
import { localizeActionField } from './usePluginLocale'
import { normalizePressActions } from './usePressActions'

/** Static icon of each local action (same as ActionCard/ActionsPanel). */
export const LOCAL_ACTION_ICONS: Record<string, string> = {
  'local.set-var': 'Variable',
  'local.toggle-var': 'ToggleLeft',
  'local.toast': 'MessageSquare',
}

/** i18n key of each local action's name (es/en in es.json/en.json). */
export const LOCAL_ACTION_NAME_KEYS: Record<string, string> = {
  'local.set-var': 'bd.varSet',
  'local.toggle-var': 'bd.varToggle',
  'local.toast': 'bd.varToast',
}

/**
 * Is this icon name usable by the UI? Lucide PascalCase (`Gamepad2`),
 * Simple Icons brand (`si:steam`) or Material (`mdi:home-assistant`). The render
 * (`dynamicIcon`) falls back to `Settings` with another format, so those values are not
 * inherited.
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
  /** Full type of the added action (`steam.launch-game`, `local.toast`...). */
  type: string
  /** Store `plugins` list (`[pid, pdata]` pairs). */
  plugins: any[] | undefined
  /** Effective language (`currentLocale.value`, `es` or `en`). */
  locale: string
  /** App translator `t` (for `local.*` only; without it those labels stay empty). */
  t?: (key: string) => string
}

/** Default icon provided by the action (or null if it declares none valid). */
export function resolveActionDefaultIcon(type: string, plugins: any[] | undefined): string | null {
  if (typeof type === 'string' && LOCAL_ACTION_ICONS[type]) return LOCAL_ACTION_ICONS[type]
  const icon = findActionAdata(plugins, type)?.icon
  return isValidButtonIconName(icon) ? (icon as string) : null
}

/** Default label provided by the action (or '' if no name). */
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

/** Does the key already have own text (label or top/bottom lines)? */
export function hasCustomLabel(data: any): boolean {
  if (!data || typeof data !== 'object') return false
  return !blank(data.label) || !blank(data.textTop) || !blank(data.textBottom)
}

/** Does the key already have its own visual (icon, image or emoji)? */
export function hasCustomVisual(data: any): boolean {
  if (!data || typeof data !== 'object') return false
  return !blank(data.icon) || !blank(data.iconImage) || !blank(data.emoji)
}

/** Number of direct actions (click+double+triple+long, no rules). */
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
 * Inherits label and icon from the action if the key ends up with it as the ONLY
 * direct action and had no own text/visual. Returns the same object
 * when there is nothing to inherit (no copy), or a copy with the fields
 * filled. Never deletes or clobbers existing values.
 */
export function applySingleActionDefaults<T extends Record<string, any>>(
  data: T,
  ctx: ActionDefaultContext,
): T {
  if (!data || typeof data !== 'object') return data
  if (countDirectActions(data) !== 1) return data
  // Live surface (widget `control` or dynamic `data` value): the content
  // is painted by the action itself; no static label or icon is inherited.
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
