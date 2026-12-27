/**
 * Plugin action names/descriptions per the effective language,
 * plus schema fields (title/description/placeholder/options) and
 * manifests. The whole plugin UI localizes here (single point of
 * truth in web; the source is the manifest `i18n` dict, see
 * daemon/src/plugins/plugin-i18n.ts).
 *
 * Each action may carry `i18n: { es: { name, description }, en: ... }`.
 * Each schema property: `i18n: { es: { title, description,
 * placeholder, options: { value: label } }, en: ... }`.
 * Each option: `{ value, label, i18n: { es: { label }, en: ... } }`.
 * Each variable/state: `{ ..., label, i18n: { es: { label }, en: ... } }`.
 * Each manifest: `i18n: { es: { name, description, instructions },
 * en: ... }`.
 *
 * Fallback chain (per field): locale -> en -> current value.
 */
import { ref } from 'vue'
import { useI18nStore } from './useI18n'

/** Local duplicate of DEFAULT_LOCALE: not imported from useI18n so as
 *  not to break partial test mocks (they only mock useI18nStore). */
const DEFAULT_PLUGIN_LOCALE = 'en'

export type PluginLocale = 'en' | 'es'

function pickLocale(adata: any, field: 'name' | 'description', locale: string): string | undefined {
  const dict = adata?.i18n
  if (dict && typeof dict === 'object') {
    const hit = dict[locale]?.[field]
    if (typeof hit === 'string' && hit) return hit
    const en = dict.en?.[field]
    if (typeof en === 'string' && en) return en
  }
  return undefined
}

export function localizeActionField(
  adata: any,
  field: 'name' | 'description',
  locale: string,
  fallback = ''
): string {
  return pickLocale(adata, field, locale) ?? (typeof adata?.[field] === 'string' ? adata[field] : fallback)
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Resolves a generic field from a dict: locale -> en -> plain value. */
export function localizeTextValue(
  entry: any,
  field: string,
  locale: string,
  fallback = ''
): string {
  if (!entry) return fallback
  const dict = entry?.i18n
  if (dict && typeof dict === 'object') {
    const hit = dict[locale]?.[field]
    if (typeof hit === 'string' && hit) return hit
    if (locale !== 'en') {
      const en = dict.en?.[field]
      if (typeof en === 'string' && en) return en
    }
  }
  return asText(entry?.[field]) ?? fallback
}

/** Label from the option's own dict (no plain fallback). */
export function localizeOwnOptionLabel(option: any, locale: string): string | undefined {
  if (!option || typeof option !== 'object') return undefined
  const dict = option?.i18n
  if (!dict || typeof dict !== 'object') return undefined
  const hit = dict[locale]?.label
  if (typeof hit === 'string' && hit) return hit
  if (locale !== 'en') {
    const en = dict.en?.label
    if (typeof en === 'string' && en) return en
  }
  return undefined
}

/** Localized label of an option `{ value, label, i18n? }`. */
export function localizeOptionLabel(option: any, locale: string, fallback = ''): string {
  if (!option) return fallback
  return localizeOwnOptionLabel(option, locale) ?? asText(option.label) ?? asText(option.value) ?? fallback
}

/** Localized option list (original unmutated). */
export function localizeOptions<T extends { value?: unknown; label?: unknown; i18n?: unknown }>(
  options: T[] | null | undefined,
  locale: string
): Array<T & { label: string }> {
  if (!Array.isArray(options)) return []
  return options.map((o) => ({ ...o, label: localizeOptionLabel(o, locale, String((o as any)?.label ?? (o as any)?.value ?? '')) }))
}

/** Localized label inside the property's `options` dict
 *  (`i18n.{locale}.options` as a value->label map or as an array). */
function optionLabelFromPropDict(prop: any, value: unknown, locale: string): string | undefined {
  const dict = (prop?.i18n ?? {}) as Record<string, unknown>
  for (const lang of [locale, ...(locale === 'en' ? [] : ['en'])]) {
    const sub = dict[lang] as Record<string, unknown> | undefined
    if (!sub || typeof sub !== 'object') continue
    const opts = sub.options as unknown
    if (Array.isArray(opts)) {
      const hit = (opts as Array<{ value?: unknown; label?: unknown }>).find((o) => String(o?.value) === String(value))
      if (hit && typeof hit.label === 'string' && hit.label) return hit.label
    } else if (opts && typeof opts === 'object') {
      const hit = (opts as Record<string, unknown>)[String(value)]
      if (typeof hit === 'string' && hit) return hit
    }
  }
  return undefined
}

export interface LocalizedSchemaProp {
  title: string
  description: string
  placeholder: string
  options: Array<{ value: any; label: string }>
}

/**
 * Localized schema property (title -> description -> placeholder ->
 * option labels). Fallback per field: locale -> en -> plain value.
 * Options resolve per option (`i18n.label`), by the property dict
 * (`i18n.{locale}.options`) and finally the plain value.
 */
export function localizeProp(prop: any, locale: string): LocalizedSchemaProp {
  if (!prop || typeof prop !== 'object') return { title: '', description: '', placeholder: '', options: [] }
  const title = localizeTextValue(prop, 'title', locale, asText(prop.title) ?? '')
  const description = localizeTextValue(prop, 'description', locale, asText(prop.description) ?? '')
  const uiPlaceholder = asText(prop.ui?.placeholder) ?? ''
  const dictPlaceholder = localizeTextValue(prop, 'placeholder', locale, '')
  const placeholder = dictPlaceholder || uiPlaceholder
  const rawOptions: Array<{ value: any; label: string; i18n?: unknown }> = Array.isArray(prop.ui?.options)
    ? prop.ui.options
    : []
  const options = rawOptions.map((o) => {
    // Priority: option's own dict -> prop options dict ->
    // plain label -> value. (The plain value must NOT go before the prop
    // dict: it would hide the effective-language translation.)
    const own = localizeOwnOptionLabel(o, locale)
    if (own) return { value: o.value, label: own }
    const fromProp = optionLabelFromPropDict(prop, o.value, locale)
    if (fromProp) return { value: o.value, label: fromProp }
    return { value: o.value, label: String(o.label ?? o.value) }
  })
  return { title, description, placeholder, options }
}

/** Localized label of a state/variable (`{ label, i18n? }`). */
export function localizeLabeledItem(item: any, locale: string, fallback = ''): string {
  if (!item) return fallback
  const hit = localizeTextValue(item, 'label', locale, '')
  if (hit) return hit
  return asText(item.label) ?? fallback
}

/** Localized manifest field (name/description/instructions). */
export function localizeManifestField(
  manifest: any,
  field: 'name' | 'description' | 'instructions',
  locale: string,
  fallback = ''
): string {
  return localizeTextValue(manifest, field, locale, fallback)
}

export function usePluginLocale() {
  // Tolerant with test mocks (only `t`): with no currentLocale the
  // default language is used with no reactivity.
  let currentLocale: { value: string };
  try {
    const store = useI18nStore() as unknown as { currentLocale?: { value: string } };
    currentLocale = store?.currentLocale ?? ref(DEFAULT_PLUGIN_LOCALE);
  } catch {
    currentLocale = ref(DEFAULT_PLUGIN_LOCALE);
  }

  const actionName = (adata: any, fallback = ''): string =>
    localizeActionField(adata, 'name', currentLocale.value, fallback)

  const actionDescription = (adata: any, fallback = ''): string =>
    localizeActionField(adata, 'description', currentLocale.value, fallback)

  /** Schema property localized with the effective language. */
  const schemaProp = (prop: any): LocalizedSchemaProp =>
    localizeProp(prop, currentLocale.value)

  /** Options localized with the effective language. */
  const schemaOptions = <T extends { value?: unknown; label?: unknown; i18n?: unknown }>(options: T[]) =>
    localizeOptions(options, currentLocale.value)

  /** Manifest field localized with the effective language. */
  const manifestField = (
    manifest: any,
    field: 'name' | 'description' | 'instructions',
    fallback = ''
  ): string => localizeManifestField(manifest, field, currentLocale.value, fallback)

  return {
    currentLocale,
    actionName,
    actionDescription,
    localizeActionField,
    localizeTextValue,
    localizeOptionLabel,
    localizeOwnOptionLabel,
    localizeOptions,
    localizeProp,
    localizeLabeledItem,
    localizeManifestField,
    schemaProp,
    schemaOptions,
    manifestField,
  }
}
