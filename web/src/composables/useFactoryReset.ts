/**
 * useFactoryReset - full reset to factory values.
 *
 * The button lives in the Advanced section of SettingsDialog (via
 * FactoryResetSection.vue). The daemon deletes EVERYTHING (profiles, pages,
 * buttons, variables, settings, sessions...) and restores the default
 * seed; here only the browser local state is cleared.
 */
import { LAN_SESSION_KEY } from '../utils/lanInvite'

/** localStorage keys belonging to this browser that must be cleared. */
export const FACTORY_RESET_STORAGE_KEYS = [
  'bundeck:ui',
  'bundeck:settings-mock',
  'bundeck:vars',
  'bundeck:deck-layouts-v1',
  'bundeck:deck-ui',
  LAN_SESSION_KEY,
]

/** Deletes the reset local keys. Returns the deleted ones. */
export function clearFactoryResetLocalStorage(
  storage?: Pick<Storage, 'removeItem'> | null,
): string[] {
  const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  const removed: string[] = []
  if (!s) return removed
  for (const k of FACTORY_RESET_STORAGE_KEYS) {
    try {
      s.removeItem(k)
      removed.push(k)
    } catch {
      /* storage unavailable: continue */
    }
  }
  return removed
}

export interface FactoryResetSummary {
  success: boolean
  profileId?: string
  profiles?: number
  pages?: number
  buttons?: number
  plugins?: number
}

/** POST /api/v1/admin/reset with explicit confirmation. Throws on failure. */
export async function requestFactoryReset(apiBase: string): Promise<FactoryResetSummary> {
  const res = await fetch(`${apiBase}/admin/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: true }),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
  return body
}

/** Downloads the full copy (GET /backups/export) before deleting. */
export async function downloadFullBackup(apiBase: string): Promise<void> {
  const res = await fetch(`${apiBase}/backups/export`)
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
  const blob = await res.blob()
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  const date = new Date().toISOString().slice(0, 10)
  link.download = `bundeck-backup-${date}.json`
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(href), 1000)
}
