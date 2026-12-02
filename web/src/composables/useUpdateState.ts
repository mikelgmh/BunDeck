/**
 * Estado compartido de actualizaciones (nav superior ↔ SystemUpdateDialog).
 *
 * El badge del nav solo sabía de `pending` staged (`update/status`): por eso
 * una versión *disponible* (detectada por `/update/check`) nunca encendía
 * notificación. Este módulo guarda ambos (pending staged + latest con update)
 * y los persiste en localStorage para que el badge sobreviva a recargas.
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
    /* almacenamiento no disponible: estado solo en memoria */
  }
}

function hydrate(): void {
  if (hydrated) return
  hydrated = true
  const stored = readStored()
  if (stored.pending) pendingVersion.value = stored.pending
  if (stored.available) availableVersion.value = stored.available
}

/** Marca la versión staged (requiere reinicio). `null` la limpia. */
export function setUpdatePending(version: string | null | undefined): void {
  hydrate()
  const next = typeof version === 'string' && version ? version : null
  if (pendingVersion.value === next) return
  pendingVersion.value = next
  // Lo staged incluye lo disponible: sin doble aviso.
  if (next && availableVersion.value === next) availableVersion.value = null
  persist()
}

/** Marca la última versión con update detectado por `/update/check`. */
export function setUpdateAvailable(version: string | null | undefined): void {
  hydrate()
  const next = typeof version === 'string' && version ? version : null
  if (availableVersion.value === next) return
  availableVersion.value = next
  persist()
}

export function setFromUpdateStatus(st: SharedUpdateStatus | null | undefined): void {
  hydrate()
  if (!st) return
  const pending = st.managed && st.pending && st.stagedComplete ? String(st.pending) : null
  setUpdatePending(pending)
}

export function setFromUpdateCheck(check: SharedUpdateCheck | null | undefined): void {
  hydrate()
  if (!check || !check.hasUpdate) return
  // Si ya hay algo staged, el badge de reinicio manda.
  if (pendingVersion.value) return
  setUpdateAvailable(String(check.latest))
}

/** Versión objetivo de un apply en curso (sobrevive a recargas de página). */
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
    /* sin sessionStorage: el spinner vive solo en memoria */
  }
}

export function useUpdateState() {
  hydrate()
  return {
    pendingVersion,
    availableVersion,
    setUpdatePending,
    setUpdateAvailable,
    setFromUpdateStatus,
    setFromUpdateCheck,
    getApplyTarget,
    setApplyTarget
  }
}
