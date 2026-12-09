/**
 * useLanBind — opt-in persistente de red local (anti-firewall).
 *
 * El daemon bindea loopback por defecto para no disparar el firewall de
 * Windows. Solo escucha en 0.0.0.0 cuando:
 *  - este setting `network.lan_enabled` es '1'/'true' (Ajustes → Acceso remoto), o
 *  - el env BUNDECK_BIND_LAN=1 / BUNDECK_BIND=0.0.0.0 (dev.sh / override).
 *
 * Cambiarlo requiere reiniciar el daemon (el bind se decide al arrancar).
 * El shim estable `{app}\bundeck-daemon.exe` hace que la regla del firewall
 * sobreviva a los updates: se crea una vez (perfil privado) y listo.
 */

export const LAN_ENABLED_KEY = 'network.lan_enabled'

/** Normaliza lo que devuelva el daemon a booleano (apagado por defecto). */
export function parseLanEnabledSetting(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number') return raw !== 0
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase()
    return v === '1' || v === 'true' || v === 'on' || v === 'yes' || v === 'enabled'
  }
  return false
}

/** Serialización canónica para el POST (siempre string '1'/'0'). */
export function formatLanEnabledSetting(enabled: boolean): string {
  return enabled ? '1' : '0'
}

/** GET /api/v1/settings?key=network.lan_enabled → boolean. */
export async function loadLanEnabled(apiBase: string): Promise<boolean> {
  const res = await fetch(`${apiBase}/settings?key=${encodeURIComponent(LAN_ENABLED_KEY)}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json().catch(() => null)
  return parseLanEnabledSetting(data?.value)
}

/** POST /api/v1/settings {key, value}. */
export async function saveLanEnabled(apiBase: string, enabled: boolean): Promise<void> {
  const res = await fetch(`${apiBase}/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: LAN_ENABLED_KEY, value: formatLanEnabledSetting(enabled) }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
}
