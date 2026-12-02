/**
 * Nombres/descripciones de acciones de plugin según el idioma efectivo,
 * más campos de schema (title/description/placeholder/options) y
 * manifiestos. Toda la UI de plugins localiza aquí (único punto de
 * verdad en web; la fuente es el dict `i18n` del manifiesto, ver
 * daemon/src/plugins/plugin-i18n.ts).
 *
 * Cada acción puede traer `i18n: { es: { name, description }, en: ... }`.
 * Cada propiedad de schema: `i18n: { es: { title, description,
 * placeholder, options: { value: label } }, en: ... }`.
 * Cada opción: `{ value, label, i18n: { es: { label }, en: ... } }`.
 * Cada variable/state: `{ ..., label, i18n: { es: { label }, en: ... } }`.
 * Cada manifiesto: `i18n: { es: { name, description, instructions },
 * en: ... }`.
 *
 * Cadena de fallback (por campo): locale → en → valor actual.
 */
import { ref } from 'vue'
import { useI18nStore } from './useI18n'

/** Duplicado local de DEFAULT_LOCALE: no se importa de useI18n para
 *  no romper los mocks parciales de tests (solo mockean useI18nStore). */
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

/** Resuelve un campo genérico de un dict: locale → en → valor plano. */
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

/** Label del dict propio de la opción (sin fallback a plano). */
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

/** Label localizado de una opción `{ value, label, i18n? }`. */
export function localizeOptionLabel(option: any, locale: string, fallback = ''): string {
  if (!option) return fallback
  return localizeOwnOptionLabel(option, locale) ?? asText(option.label) ?? asText(option.value) ?? fallback
}

/** Lista de opciones localizada (sin mutar la original). */
export function localizeOptions<T extends { value?: unknown; label?: unknown; i18n?: unknown }>(
  options: T[] | null | undefined,
  locale: string
): Array<T & { label: string }> {
  if (!Array.isArray(options)) return []
  return options.map((o) => ({ ...o, label: localizeOptionLabel(o, locale, String((o as any)?.label ?? (o as any)?.value ?? '')) }))
}

/** Label localizado dentro del dict `options` de la propiedad
 *  (`i18n.{locale}.options` como mapa valor→label o como array). */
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
 * Propiedad de schema localizada (title → description → placeholder →
 * labels de options). Fallback por campo: locale → en → valor plano.
 * Las opciones se resuelven por opción (`i18n.label`), por dict de la
 * propiedad (`i18n.{locale}.options`) y por último valor plano.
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
    // Prioridad: dict propio de la opción → dict options de la prop →
    // etiqueta plana → value. (El plano NO puede ir antes del dict de la
    // prop: ocultaría la traducción del idioma efectivo.)
    const own = localizeOwnOptionLabel(o, locale)
    if (own) return { value: o.value, label: own }
    const fromProp = optionLabelFromPropDict(prop, o.value, locale)
    if (fromProp) return { value: o.value, label: fromProp }
    return { value: o.value, label: String(o.label ?? o.value) }
  })
  return { title, description, placeholder, options }
}

/** Label localizado de un state/variable (`{ label, i18n? }`). */
export function localizeLabeledItem(item: any, locale: string, fallback = ''): string {
  if (!item) return fallback
  const hit = localizeTextValue(item, 'label', locale, '')
  if (hit) return hit
  return asText(item.label) ?? fallback
}

/** Campo de manifiesto localizado (name/description/instructions). */
export function localizeManifestField(
  manifest: any,
  field: 'name' | 'description' | 'instructions',
  locale: string,
  fallback = ''
): string {
  return localizeTextValue(manifest, field, locale, fallback)
}

export function usePluginLocale() {
  // Tolerante con los mocks de tests (solo `t`): sin currentLocale se
  // usa el idioma por defecto sin reactividad.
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

  /** Propiedad de schema localizada con el idioma efectivo. */
  const schemaProp = (prop: any): LocalizedSchemaProp =>
    localizeProp(prop, currentLocale.value)

  /** Opciones localizadas con el idioma efectivo. */
  const schemaOptions = <T extends { value?: unknown; label?: unknown; i18n?: unknown }>(options: T[]) =>
    localizeOptions(options, currentLocale.value)

  /** Campo de manifiesto localizado con el idioma efectivo. */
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
