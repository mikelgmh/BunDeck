/**
 * useStartMinimized - real switch for "Iniciar minimizado".
 *
 * FLOW (see daemon/src/system-autostart.ts):
 * this composable only reads/writes the daemon `system.start_minimized` setting
 * (GET/POST /api/v1/settings, with WS `settings.changed` broadcast).
 * The Rust launcher (launcher/src/autostart.rs) takes it to the OS:
 * registers the exe with the `--minimized` flag so automatic startup
 * does not steal the window (tray anchor only).
 *
 * Default ON: absent or unreadable -> true (automatic startup must not
 * steal the window).
 */

export const START_MINIMIZED_KEY = 'system.start_minimized'

/** Normalizes whatever the daemon returns to boolean (absent -> true). */
export function parseStartMinimizedSetting(raw: unknown): boolean {
  if (raw === null || raw === undefined || raw === '') return true
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number') return raw !== 0
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase()
    if (v === '') return true
    try {
      const parsed: unknown = JSON.parse(v)
      if (typeof parsed === 'boolean') return parsed
      if (typeof parsed === 'number') return (parsed as number) !== 0
    } catch {
      // It was not JSON: textual comparison with explicit veto.
    }
    // Fail-open: only explicit off forms give false.
    if (v === 'false' || v === '0' || v === 'no' || v === 'off' || v === 'disabled') return false
    return true
  }
  return true
}

/** Canonical serialization for the POST (always the string 'true'/'false'). */
export function formatStartMinimizedSetting(enabled: boolean): string {
  return enabled ? 'true' : 'false'
}

/** GET /api/v1/settings?key=system.start_minimized → boolean. */
export async function loadStartMinimized(apiBase: string): Promise<boolean> {
  const res = await fetch(`${apiBase}/settings?key=${encodeURIComponent(START_MINIMIZED_KEY)}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json().catch(() => null)
  return parseStartMinimizedSetting(data?.value)
}

/** POST /api/v1/settings {key, value}. */
export async function saveStartMinimized(apiBase: string, enabled: boolean): Promise<void> {
  const res = await fetch(`${apiBase}/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: START_MINIMIZED_KEY, value: formatStartMinimizedSetting(enabled) }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
}
