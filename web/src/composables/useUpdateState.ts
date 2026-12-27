/**
 * Shared update state (top nav <-> SystemUpdateDialog).
 *
 * The nav badge only knew about staged `pending` (`update/status`): that is why
 * an *available* version (detected by `/update/check`) never lit a
 * notification. This module stores both (staged pending + latest with update)
 * and persists them in localStorage so the badge survives reloads.
 */
import { ref } from 'vue'

export interface SharedUpdateCheck {
  current: string
  latest: string
  hasUpdate: boolean
}

interface SharedUpdateStatus {
  managed?: boolean
  active?: string | null
  pending?: string | null
  stagedComplete?: boolean
}

const STORAGE_KEY = 'bd-update-state'
const APPLY_FLAG_KEY = 'bd-update-applying'

const pendingVersion = ref<string | null>(null)
const availableVersion = ref<string | null>(null)
/** Download in progress (transient: not persisted, polling restores it). */
const downloading = ref<boolean>(false)
const downloadPct = ref<number | null>(null)
/**
 * Requested-download latch: POST /update/download only queues and the
 * launcher takes ~5 s to expose `download` in /update/status. With no latch, the
 * first refresh after queueing sees `download: null` and turns the spinner/button off.
 */
const downloadRequestedAt = ref<number>(0)
const DOWNLOAD_LATCH_MS = 60000
let hydrated = false

function readStored(): { pending?: string; available?: string } {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const o = parsed as Record<string, unknown>
    const out: { pending?: string; available?: string } = {}
    if (typeof o.pending === 'string' && o.pending) out.pending = o.pending
    if (typeof o.available === 'string' && o.available) out.available = o.available
    return out
  } catch {
    return {}
  }
}

function persist(): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ pending: pendingVersion.value, available: availableVersion.value })
    )
  } catch {
    /* storage unavailable: memory-only state */
  }
}

function hydrate(): void {
  if (hydrated) return
  hydrated = true
  const stored = readStored()
  if (stored.pending) pendingVersion.value = stored.pending
  if (stored.available) availableVersion.value = stored.available
}

/** Marks the staged version (requires restart). `null` clears it. */
export function setUpdatePending(version: string | null | undefined): void {
  hydrate()
  const next = typeof version === 'string' && version ? version : null
  if (pendingVersion.value === next) return
  pendingVersion.value = next
  // Staged includes available: no double warning.
  if (next && availableVersion.value === next) availableVersion.value = null
  persist()
}

/** Marks the latest version with an update detected by `/update/check`. */
export function setUpdateAvailable(version: string | null | undefined): void {
  hydrate()
  const next = typeof version === 'string' && version ? version : null
  if (availableVersion.value === next) return
  availableVersion.value = next
  persist()
}

export function setFromUpdateStatus(st: SharedUpdateStatus | null | undefined): void {
  hydrate()
  if (!st) {
    // No status (daemon down): keep the latch if recent.
    if (downloadRequestedAt.value && Date.now() - downloadRequestedAt.value < DOWNLOAD_LATCH_MS) {
      downloading.value = true
    }
    return
  }
  const pending = st.managed && st.pending && st.stagedComplete ? String(st.pending) : null
  setUpdatePending(pending)
  // Download progress for the nav badge (spinner + %).
  const d = (st as { download?: {
    stage?: string | null
    downloaded?: number | null
    total?: number | null
    done?: boolean
    error?: string | null
  } | null }).download
  const active = !!d && !d.done && !d.error && (d.downloaded != null || (d.stage ?? '') !== '')
  if (active) {
    downloadRequestedAt.value = 0
    downloading.value = true
    const total = typeof d.total === 'number' ? d.total : 0
    const done = typeof d.downloaded === 'number' ? d.downloaded : 0
    downloadPct.value = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null
    return
  }
  // Download finished (full staged or error/done): release the latch.
  if (pending || d?.done || d?.error) {
    downloadRequestedAt.value = 0
    downloading.value = false
    downloadPct.value = null
    return
  }
  // The launcher does not expose `download` yet: keep the spinner if the latch is recent.
  if (downloadRequestedAt.value && Date.now() - downloadRequestedAt.value < DOWNLOAD_LATCH_MS) {
    downloading.value = true
    // downloadPct stays null (= indeterminate) until there are totals.
    return
  }
  downloadRequestedAt.value = 0
  downloading.value = false
  downloadPct.value = null
}

/** Marks a download as requested: keeps spinner/button until the launcher exposes it. */
export function noteDownloadRequested(): void {
  hydrate()
  downloadRequestedAt.value = Date.now()
  downloading.value = true
  if (downloadPct.value == null) downloadPct.value = null
}

export function clearDownloadRequested(): void {
  downloadRequestedAt.value = 0
  downloading.value = false
  downloadPct.value = null
}

export function setFromUpdateCheck(check: SharedUpdateCheck | null | undefined): void {
  hydrate()
  if (!check || !check.hasUpdate) return
  // If there is already something staged, the restart badge rules.
  if (pendingVersion.value) return
  setUpdateAvailable(String(check.latest))
}

/** Target version of an in-progress apply (survives page reloads). */
export function getApplyTarget(): string | null {
  try {
    if (typeof sessionStorage === 'undefined') return null
    const v = sessionStorage.getItem(APPLY_FLAG_KEY)
    return v || null
  } catch {
    return null
  }
}

export function setApplyTarget(version: string | null | undefined): void {
  try {
    if (typeof sessionStorage === 'undefined') return
    if (version) sessionStorage.setItem(APPLY_FLAG_KEY, version)
    else sessionStorage.removeItem(APPLY_FLAG_KEY)
  } catch {
    /* no sessionStorage: the spinner lives in memory only */
  }
}

/** Badge progress-ring geometry (r=11 in a 28 viewBox). */
export const RING_R = 11
export const RING_C = 2 * Math.PI * RING_R
export function ringOffset(pct: number): number {
  const p = Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0
  return RING_C * (1 - p / 100)
}

export function useUpdateState() {
  hydrate()
  return {
    pendingVersion,
    availableVersion,
    downloading,
    downloadPct,
    downloadRequestedAt,
    setUpdatePending,
    setUpdateAvailable,
    setFromUpdateStatus,
    setFromUpdateCheck,
    noteDownloadRequested,
    clearDownloadRequested,
    getApplyTarget,
    setApplyTarget
  }
}
