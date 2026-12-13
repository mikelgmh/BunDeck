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

import { ref, type Ref } from 'vue'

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

export interface LanBindSetting {
  /** Current value; null = unknown (never loaded, or the load failed). Never
   *  silently false: callers must render the error state instead of "off". */
  enabled: Ref<boolean | null>
  /** A load or save is in flight (toggle stays disabled meanwhile). */
  loading: Ref<boolean>
  /** Last load/save failure message, if any. */
  error: Ref<string | null>
  /** (Re)read the setting from the daemon. */
  refresh: () => Promise<void>
  /** Persist a new value; on failure `error` is set and `enabled` is untouched. */
  setEnabled: (on: boolean) => Promise<void>
}

/**
 * Fail-loud state machine for the LAN toggle. A failed GET used to render
 * the toggle as OFF with no message, which is indistinguishable from
 * "disabled by default" — the exact silent failure behind the LAN reports.
 * Here `enabled` stays null and `error` is set, so the UI can say "unknown,
 * retry" instead of lying about the state.
 */
export function useLanBindSetting(apiBase: () => string): LanBindSetting {
  const enabled = ref<boolean | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  const refresh = async (): Promise<void> => {
    loading.value = true
    error.value = null
    try {
      enabled.value = await loadLanEnabled(apiBase())
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  const setEnabled = async (on: boolean): Promise<void> => {
    loading.value = true
    error.value = null
    try {
      await saveLanEnabled(apiBase(), on)
      enabled.value = on
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  return { enabled, loading, error, refresh, setEnabled }
}
