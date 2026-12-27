/**
 * Plugin configuration state (future-proof).
 *
 * Generic rule: a plugin "requires configuration" if its manifest
 * declares `settingsSchema.required` with at least one field. A plugin
 * is "configured" when all of those fields have a non-empty value
 * in the saved settings (`plugin.<id>.<campo>`).
 *
 * There is no hardcoded list of plugins: any future plugin that
 * declares `required` automatically enters the drawer gating.
 * If a plugin needs custom logic (e.g. OAuth with extra
 * validation), it can add an explicit `manifest.requiresConfiguration` or
 * implement its own check; this module is the generic fallback.
 */

export interface ConfiguredStatus {
  /** true if it requires nothing or everything required has a value. */
  configured: boolean
  /** Required fields without a value (empty if configured). */
  missing: string[]
  /** true if the manifest declares a non-empty required. */
  requiresConfiguration: boolean
}

function isEmptyValue(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '')
}

/**
 * Extracts the required fields from a manifest's settingsSchema.
 * Supports `settingsSchema` and legacy `ui.settingsSchema`.
 */
export function getRequiredSettings(manifest: any): string[] {
  const schema = manifest?.settingsSchema ?? manifest?.ui?.settingsSchema ?? null
  if (!schema || !Array.isArray(schema.required)) return []
  return schema.required.filter((k: unknown) => typeof k === 'string' && k.length > 0)
}

/**
 * Determines whether a plugin is configured given its manifest and values.
 * `values` is the flat `Record<campo, string>` map from getPluginSettings.
 */
export function getPluginConfiguredStatus(manifest: any, values: Record<string, any> | null | undefined): ConfiguredStatus {
  // Explicit future override: manifest.requiresConfiguration = false
  // disables gating even with required fields (e.g. a plugin with valid defaults).
  if (manifest && typeof manifest.requiresConfiguration === 'boolean' && manifest.requiresConfiguration === false) {
    return { configured: true, missing: [], requiresConfiguration: false }
  }
  const required = getRequiredSettings(manifest)
  if (required.length === 0) {
    return { configured: true, missing: [], requiresConfiguration: false }
  }
  const vals = values ?? {}
  const missing = required.filter((k) => isEmptyValue(vals[k]))
  return { configured: missing.length === 0, missing, requiresConfiguration: true }
}
