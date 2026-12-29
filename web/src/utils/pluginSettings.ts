/**
 * pluginSettings — ÚNICA fuente de verdad web para "plugin pendiente de
 * configurar" y para describir los campos de ajustes de un plugin.
 *
 * La consumen: el paso Settings del wizard, su contador en el rail,
 * el aviso en Ajustes→Plugins (PluginsPane) y el propio
 * PluginSettingsDialog (extracción de su lista de campos). Nada de
 * recalcular la misma lógica en dos sitios con resultados divergentes.
 *
 * Reglas (espejo del daemon, plugins/connection-status.ts +
 * plugin-loader.getPluginSettingsBundle):
 * - Un plugin solo está pendiente si su esquema/settings real declara el
 *   campo como requerido (`settingsSchema.required`, o el `missing` que el
 *   daemon ya calculó en bundle/detailed para casos especiales OAuth
 *   Discord/Tuya) y el valor efectivo está vacío/ausente.
 * - `manifest.requiresConfiguration === false` desactiva el gating.
 * - Sin mecanismo declarado ⇒ nunca pendiente (no se inventan campos).
 * - `quick` NO existe como concepto en el esquema real de plugins: solo
 *   se muestran requeridos (verificado en los manifiestos y en el diálogo).
 */

export interface PluginSettingsField {
  key: string
  title: string
  description: string
  type: string
  enum: any[] | null
  options: any[] | null
  minimum: any
  maximum: any
  placeholder: string
  required: boolean
  secret: boolean
}

export interface PluginSettingsEntry {
  id: string
  name?: string
  /** settingsSchema (o ui.settingsSchema legacy) del manifest/bundle. */
  schema?: any | null
  manifest?: any
  /** Valores guardados (bundle) o ausentes (detailed de PluginsPane). */
  values?: Record<string, any> | null
  /** Missing ya calculado por el daemon (bundle/detailed), si viene. */
  missing?: string[]
  requiresConfiguration?: boolean
  secretFields?: string[]
}

export interface PendingPlugin {
  id: string
  name: string
  fields: PluginSettingsField[]
  missingKeys: string[]
}

export function isEmptySettingValue(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '')
}

export function getSettingsSchemaOf(entryOrSchema: any): any | null {
  if (!entryOrSchema || typeof entryOrSchema !== 'object') return null
  // Entrada ({schema}|{manifest}) o esquema directo.
  return (
    entryOrSchema.settingsSchema ??
    entryOrSchema.schema ??
    entryOrSchema.manifest?.settingsSchema ??
    entryOrSchema.manifest?.ui?.settingsSchema ??
    entryOrSchema.ui?.settingsSchema ??
    null
  )
}

export function getRequiredSettings(schema: any): string[] {
  if (!schema || !Array.isArray(schema.required)) return []
  return schema.required.filter((k: unknown) => typeof k === 'string' && k.length > 0)
}

/** Localización opcional por propiedad de esquema (usePluginLocale del
 *  diálogo): si se pasa, título/ayuda/opciones/placeholder salen localizados
 *  con el mismo fallback que el diálogo; sin ella, los textos crudos del
 *  esquema (comportamiento histórico del paso settings). */
export type PluginFieldLocalize = (prop: any) => {
  title?: string
  description?: string
  placeholder?: string
  options?: any[]
}

/** Descriptor de campo idéntico al que construía PluginSettingsDialog. */
export function pluginSettingsFields(
  schema: any,
  secretFields: string[] = [],
  excludeKeys: ReadonlySet<string> = new Set(),
  localize?: PluginFieldLocalize,
): PluginSettingsField[] {
  const propsMap = schema?.properties ?? {}
  const required = new Set<string>(getRequiredSettings(schema))
  return Object.entries<any>(propsMap)
    .filter(([key]) => !excludeKeys.has(key))
    .map(([key, p]) => {
      const loc = localize?.(p)
      return {
        key,
        title: (loc?.title || p.title) ?? key,
        description: (loc?.description || p.description) ?? '',
        type: p.type ?? 'string',
        enum: Array.isArray(p.enum) ? p.enum : null,
        options: loc?.options?.length ? loc.options : p.ui?.options ?? null,
        minimum: p.minimum,
        maximum: p.maximum,
        placeholder: (loc?.placeholder || p.ui?.placeholder) ?? p.examples?.[0] ?? '',
        required: required.has(key),
        secret:
          secretFields.includes(key) ||
          p.secret === true ||
          p.format === 'password' ||
          p.ui?.type === 'password' ||
          /token|password|secret|passwd|api[_-]?key/i.test(key + ' ' + (p.title ?? '')),
      }
    })
}

function fieldForKey(schema: any, key: string, secretFields: string[] = [], localize?: PluginFieldLocalize): PluginSettingsField {
  const found = pluginSettingsFields(schema, secretFields, new Set(), localize).find((f) => f.key === key)
  if (found) return found
  return {
    key,
    title: key,
    description: '',
    type: 'string',
    enum: null,
    options: null,
    minimum: undefined,
    maximum: undefined,
    placeholder: '',
    required: true,
    secret: secretFields.includes(key) || /token|password|secret|passwd|api[_-]?key/i.test(key),
  }
}

/**
 * Plugins pendientes de configurar entre las entradas dadas, con los campos
 * requeridos sin rellenar (valores efectivos ya fusionados por el llamante).
 */
export function computePendingPlugins(
  entries: PluginSettingsEntry[],
  localize?: PluginFieldLocalize,
): PendingPlugin[] {
  const out: PendingPlugin[] = []
  for (const entry of entries) {
    if (!entry?.id) continue
    if (entry.requiresConfiguration === false) continue
    const manifest = (entry as any).manifest
    if (manifest && typeof manifest.requiresConfiguration === 'boolean' && manifest.requiresConfiguration === false) {
      continue
    }
    const schema = getSettingsSchemaOf(entry)
    const schemaRequired = getRequiredSettings(schema)
    // Precedencia (3.0): si el servidor manda `missing` (array, aunque sea
    // vacío), manda el servidor sobre derivar del esquema —así el badge de
    // Plugins coincide con el estado real del bundle (Discord/Tuya OAuth).
    // Sin `missing` del servidor, se deriva de schema.required vs valores.
    const effectiveRequired = Array.isArray(entry.missing) ? entry.missing : schemaRequired
    if (!effectiveRequired.length) continue
    const values = entry.values ?? {}
    const missingKeys = effectiveRequired.filter((k) => isEmptySettingValue(values[k]))
    if (!missingKeys.length) continue
    out.push({
      id: entry.id,
      name: entry.name ?? manifest?.name ?? entry.id,
      fields: missingKeys.map((k) => fieldForKey(schema, k, entry.secretFields ?? [], localize)),
      missingKeys,
    })
  }
  return out
}

/** ¿Este plugin (según su entrada detailed/bundle) está pendiente? */
export function pluginNeedsConfiguration(entry: PluginSettingsEntry): boolean {
  return computePendingPlugins([entry]).length > 0
}

/**
 * pluginIds referenciados por botones de packs/páginas (acciones de nivel
 * botón y anidadas de multiaction), para el conjunto "elegidos" del paso
 * settings. Los bloques sin pluginId (genéricos) no cuentan.
 */
export function collectPluginIdsFromActions(value: any, out = new Set<string>(), depth = 0): Set<string> {
  if (!value || typeof value !== 'object' || depth > 8) return out
  if (Array.isArray(value)) {
    for (const v of value) collectPluginIdsFromActions(v, out, depth + 1)
    return out
  }
  if (typeof value.pluginId === 'string' && value.pluginId) out.add(value.pluginId)
  for (const v of Object.values(value)) collectPluginIdsFromActions(v, out, depth + 1)
  return out
}
