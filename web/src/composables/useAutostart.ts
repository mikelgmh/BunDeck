/**
 * useAutostart - real switch for "Iniciar con el sistema".
 *
 * FLOW (see daemon/src/system-autostart.ts):
 * this composable only reads/writes the daemon `system.autostart` setting
 * (GET/POST /api/v1/settings, with WS `settings.changed` broadcast).
 * The Rust launcher (launcher/src/autostart.rs) takes it to the OS:
 * Windows HKCU...\Run, Linux ~/.config/autostart, macOS LaunchAgents.
 * The launcher tray is always active and updates are managed by the
 * launcher/updater: that is why there are no toggles for that here (the
 * mocks `mock.tray`, `mock.updates`, `mock.undo` were removed).
 */

export const AUTOSTART_KEY = 'system.autostart'

/** Normalizes whatever the daemon returns to boolean (never start by default). */
export function parseAutostartSetting(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number') return raw !== 0
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase()
    try {
      const parsed: unknown = JSON.parse(v)
      if (typeof parsed === 'boolean') return parsed
      if (typeof parsed === 'number') return (parsed as number) !== 0
    } catch {
      // It was not JSON: textual comparison.
    }
    return v === '1' || v === 'true' || v === 'on' || v === 'yes' || v === 'enabled'
  }
  return false
}

/** Canonical serialization for the POST (always the string 'true'/'false'). */
export function formatAutostartSetting(enabled: boolean): string {
  return enabled ? 'true' : 'false'
}

/** GET /api/v1/settings?key=system.autostart → boolean. */
export async function loadAutostart(apiBase: string): Promise<boolean> {
  const res = await fetch(`${apiBase}/settings?key=${encodeURIComponent(AUTOSTART_KEY)}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json().catch(() => null)
  return parseAutostartSetting(data?.value)
}

/** POST /api/v1/settings {key, value}. */
export async function saveAutostart(apiBase: string, enabled: boolean): Promise<void> {
  const res = await fetch(`${apiBase}/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: AUTOSTART_KEY, value: formatAutostartSetting(enabled) }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
}
