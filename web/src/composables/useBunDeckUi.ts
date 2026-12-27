import { ref, computed } from 'vue'
import { getTunnelToken, tunnelApiBase } from './useTunnel'
import { getStoredLanSession } from '../utils/lanInvite'
import { getOrCreateDeviceId } from '../utils/sessionRouting'

export type BdPalette = 'auto' | 'grafito' | 'papel' | 'medianoche' | 'bosque' | 'arena'
export type BdLabelMode = 'a' | 'h' | 'n'

interface BdToast {
  id: number
  message: string
  undo?: () => void
}

const LS_KEY = 'bundeck:ui'
/** Settings key on the daemon: shared source host <-> remotes. */
export const UI_APPEARANCE_KEY = 'ui.appearance'

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) ?? '{}')
  } catch {
    return {}
  }
}

// Singleton state (a single app)
const prefs = loadPrefs()
const wideEnough = typeof window !== 'undefined' && typeof window.innerWidth === 'number'
  ? window.innerWidth >= 1360
  : true
export const bdPalette = ref<BdPalette>(prefs.palette ?? 'auto')
export const bdLabelMode = ref<BdLabelMode>(prefs.labelMode ?? 'a')
export const bdKeySize = ref<number>(prefs.keySize ?? 76)
export const bdRadius = ref<number>(prefs.radius ?? 16)
export const bdBrightness = ref<number>(prefs.brightness ?? 80)
export const bdAnimations = ref<boolean>(prefs.animations ?? true)
/** Click sound on press (Web Audio, no assets). Default: off. */
export const bdClickSound = ref<boolean>(prefs.clickSound ?? false)
/** Vibration on press (navigator.vibrate, mobile above all). Default: on. */
export const bdHaptic = ref<boolean>(prefs.haptic ?? true)
/** Hold time for the long press (ms). Before, a fixed 600 in StageBoard. */
export const bdLongPressMs = ref<number>(
  Number.isFinite(+prefs.longPressMs) ? Math.min(1200, Math.max(200, Math.round(+prefs.longPressMs))) : 500,
)
// On narrow screens (<1360px) the library starts collapsed so the grid can breathe.
// NOTE: panels are per-screen local layout and are NOT synced.
export const bdShowLeft = ref<boolean>(prefs.showLeft ?? wideEnough)
export const bdShowRight = ref<boolean>(prefs.showRight ?? true)

const prefersLight =
  typeof window !== 'undefined' && typeof matchMedia !== 'undefined'
    ? matchMedia('(prefers-color-scheme: light)')
    : null
const systemLight = ref(prefersLight?.matches ?? false)
/**
 * HOST `systemLight` (arrives via the server). When the palette is `auto`,
 * remotes resolve with this value instead of their own: if the host's `auto`
 * landed dark, the iPad stays dark even if its system is
 * light. The host always uses its own matchMedia.
 */
const hostSystemLight = ref<boolean | null>(
  typeof prefs.hostSystemLight === 'boolean' ? prefs.hostSystemLight : null
)
/** Stamp of the last applied/sent appearance (avoids echoes and clobbering). */
let lastSyncAt = Number.isFinite(+prefs.updatedAt) ? +prefs.updatedAt : 0
/** While applying a remote change, do not re-emit to the server. */
let applyingRemote = false

/** Are we the host? localhost (or no window = SSR/tests -> treated as local host). */
export function isHostClient(): boolean {
  try {
    if (typeof window === 'undefined') return true
    if (getTunnelToken()) return false
    const h = String(window.location?.hostname ?? '').toLowerCase()
    return h === '' || h === 'localhost' || h === '127.0.0.1' || h === '::1'
  } catch {
    return true
  }
}

prefersLight?.addEventListener('change', (e) => {
  systemLight.value = e.matches
  // The host also broadcasts OS changes: with `auto` the remote must
  // follow the host with nobody touching the settings.
  if (isHostClient()) schedulePush()
})

/**
 * Resolved palette: 'auto' -> paper/graphite per the system.
 * On remotes with `auto`, the HOST system rules (if known).
 */
export const bdResolvedPalette = computed(() => {
  if (bdPalette.value !== 'auto') return bdPalette.value
  const light = !isHostClient() && hostSystemLight.value !== null
    ? hostSystemLight.value
    : systemLight.value
  return light ? 'papel' : 'grafito'
})

function persist() {
  try {
    localStorage.setItem(
      LS_KEY,
      JSON.stringify({
        palette: bdPalette.value,
        labelMode: bdLabelMode.value,
        keySize: bdKeySize.value,
        radius: bdRadius.value,
        brightness: bdBrightness.value,
        animations: bdAnimations.value,
        clickSound: bdClickSound.value,
        haptic: bdHaptic.value,
        longPressMs: bdLongPressMs.value,
        showLeft: bdShowLeft.value,
        showRight: bdShowRight.value,
        hostSystemLight: hostSystemLight.value,
        updatedAt: lastSyncAt
      })
    )
  } catch {
    /* noop */
  }
  schedulePush()
}

/** Syncable snapshot (no panels: per-screen local layout). */
function snapshot(now: number) {
  return {
    palette: bdPalette.value,
    labelMode: bdLabelMode.value,
    keySize: bdKeySize.value,
    radius: bdRadius.value,
    brightness: bdBrightness.value,
    animations: bdAnimations.value,
    clickSound: bdClickSound.value,
    haptic: bdHaptic.value,
    longPressMs: bdLongPressMs.value,
    // The system ruling with `auto` is the HOST's. Remotes never
    // clobber this field with their own: they preserve it.
    systemLight: isHostClient() ? systemLight.value : hostSystemLight.value,
    updatedAt: now,
    updatedBy: getOrCreateDeviceId(),
  }
}

export type SharedAppearance = ReturnType<typeof snapshot>

let cachedApiPort: number | null = null

async function appearanceApiBase(): Promise<string> {
  if (typeof window !== 'undefined') {
    try {
      const token = getTunnelToken()
      if (token) return tunnelApiBase(token)
      const protocol = window.location.protocol
      const hostname = window.location.hostname
      if (!hostname || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
        return 'http://localhost:3001/api/v1'
      }
      if (cachedApiPort) return `${protocol}//${hostname}:${cachedApiPort}/api/v1`
      try {
        const res = await fetch(`${protocol}//${hostname}:3001/config`)
        if (res.ok) {
          const cfg = await res.json().catch(() => ({}))
          if (Number.isFinite(+cfg?.apiPort)) cachedApiPort = +cfg.apiPort
        }
      } catch {
        /* default port */
      }
      return `${protocol}//${hostname}:${cachedApiPort ?? 3001}/api/v1`
    } catch {
      /* fallback local */
    }
  }
  return 'http://localhost:3001/api/v1'
}

function appearanceHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  try {
    if (!getTunnelToken()) {
      const sess = getStoredLanSession()
      if (sess) h['Authorization'] = `Bearer ${sess}`
    }
  } catch {
    /* no LAN session */
  }
  return h
}

let pushTimer: ReturnType<typeof setTimeout> | null = null

/** Emits the appearance to the daemon (debounced, best-effort). */
function schedulePush() {
  if (applyingRemote) return
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return
  if (pushTimer) return
  pushTimer = setTimeout(() => {
    pushTimer = null
    void pushAppearance()
  }, 400)
}

async function pushAppearance(): Promise<void> {
  if (applyingRemote) return
  try {
    const now = Date.now()
    // Only the host refreshes `systemLight` with its matchMedia; the remote
    // preserves the one it already knows so as not to clobber the host with its own OS.
    if (isHostClient()) hostSystemLight.value = systemLight.value
    const body = snapshot(now)
    lastSyncAt = now
    persistLocal()
    const base = await appearanceApiBase()
    await fetch(`${base}/settings`, {
      method: 'POST',
      headers: appearanceHeaders(),
      body: JSON.stringify({ key: UI_APPEARANCE_KEY, value: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null)
  } catch {
    /* best-effort: the local theme keeps working */
  }
}

function persistLocal() {
  try {
    localStorage.setItem(
      LS_KEY,
      JSON.stringify({
        palette: bdPalette.value,
        labelMode: bdLabelMode.value,
        keySize: bdKeySize.value,
        radius: bdRadius.value,
        brightness: bdBrightness.value,
        animations: bdAnimations.value,
        clickSound: bdClickSound.value,
        haptic: bdHaptic.value,
        longPressMs: bdLongPressMs.value,
        showLeft: bdShowLeft.value,
        showRight: bdShowRight.value,
        hostSystemLight: hostSystemLight.value,
        updatedAt: lastSyncAt
      })
    )
  } catch {
    /* noop */
  }
}

function parseAppearance(raw: unknown): SharedAppearance | null {
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!obj || typeof obj !== 'object') return null
    return obj as SharedAppearance
  } catch {
    return null
  }
}

const VALID_PALETTES: BdPalette[] = ['auto', 'grafito', 'papel', 'medianoche', 'bosque', 'arena']
const VALID_LABELS: BdLabelMode[] = ['a', 'h', 'n']
const num = (v: unknown, min: number, max: number, fb: number): number => {
  const n = + (v as number)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb
}

/**
 * Applies an appearance arriving from the server (boot or WS broadcast).
 * Forward-only (greater updatedAt): never clobbers a more recent local change.
 */
export function applyRemoteAppearance(raw: unknown): boolean {
  const body = parseAppearance(raw)
  if (!body) return false
  const at = Number.isFinite(+body.updatedAt) ? +body.updatedAt : 0
  if (at <= lastSyncAt) return false
  applyingRemote = true
  try {
    if (VALID_PALETTES.includes(body.palette as BdPalette)) bdPalette.value = body.palette as BdPalette
    if (VALID_LABELS.includes(body.labelMode as BdLabelMode)) bdLabelMode.value = body.labelMode as BdLabelMode
    bdKeySize.value = num(body.keySize, 56, 128, bdKeySize.value)
    bdRadius.value = num(body.radius, 8, 32, bdRadius.value)
    bdBrightness.value = num(body.brightness, 0, 100, bdBrightness.value)
    if (typeof body.animations === 'boolean') bdAnimations.value = body.animations
    if (typeof body.clickSound === 'boolean') bdClickSound.value = body.clickSound
    if (typeof body.haptic === 'boolean') bdHaptic.value = body.haptic
    const lp = +(body.longPressMs as number)
    if (Number.isFinite(lp)) bdLongPressMs.value = Math.min(1200, Math.max(200, Math.round(lp)))
    if (typeof body.systemLight === 'boolean') hostSystemLight.value = body.systemLight
    lastSyncAt = at
    persistLocal()
    return true
  } finally {
    applyingRemote = false
  }
}

let syncStarted = false
let refreshInFlight: Promise<void> | null = null
let lastRefreshAt = 0
const RESYNC_MIN_INTERVAL_MS = 2000

/** Tests only: resets the appearance re-sync throttle/dedupe. */
export function __resetAppearanceResyncForTests(): void {
  refreshInFlight = null
  lastRefreshAt = 0
}

/**
 * Initial sync with the daemon: if the server already has an appearance
 * (the host's), adopt it; otherwise publish the local one to seed.
 * Call once at app start (BunDeckApp onMounted).
 */
export async function initAppearanceSync(): Promise<void> {
  if (syncStarted) return
  syncStarted = true
  try {
    const base = await appearanceApiBase()
    const res = await fetch(`${base}/settings?key=${encodeURIComponent(UI_APPEARANCE_KEY)}`, {
      headers: appearanceHeaders(),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null)
    if (!res || !res.ok) return
    const data = await res.json().catch(() => null)
    lastRefreshAt = Date.now()
    const applied = applyRemoteAppearance(data?.value)
    if (!applied && (data?.value == null || data?.value === '')) {
      // Virgin server: seed with the local one (normally the host).
      if (isHostClient()) hostSystemLight.value = systemLight.value
      const now = Date.now()
      // Do not clobber a newer local updatedAt with the boot value.
      if (now > lastSyncAt) {
        lastSyncAt = now
        persistLocal()
        const base2 = await appearanceApiBase()
        await fetch(`${base2}/settings`, {
          method: 'POST',
          headers: appearanceHeaders(),
          body: JSON.stringify({ key: UI_APPEARANCE_KEY, value: JSON.stringify(snapshot(now)) }),
          signal: AbortSignal.timeout(10000),
        }).catch(() => null)
      }
    }
  } catch {
    /* no daemon: local theme */
  }
}

/**
 * Re-reads the daemon `ui.appearance` snapshot and applies it if newer.
 * Meant for WS reconnection and focus/visibility returns: lost
 * `settings.changed` broadcasts during the outage are not repeated, so without
 * this re-sync the theme stays stale until the page reloads.
 * Read-only (never emits): cannot loop with schedulePush.
 */
export async function refreshAppearanceFromServer(): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return
  const now = Date.now()
  if (now - lastRefreshAt < RESYNC_MIN_INTERVAL_MS) return
  if (refreshInFlight) {
    try {
      await refreshInFlight
    } catch {
      /* noop */
    }
    return
  }
  lastRefreshAt = now
  // A queued local push carries the pre-outage snapshot: after reconnecting
  // the server rules and that stale push must be discarded so as not to clobber
  // the host theme with a newer updatedAt but old content.
  if (pushTimer) {
    clearTimeout(pushTimer)
    pushTimer = null
  }
  refreshInFlight = (async () => {
    try {
      const base = await appearanceApiBase()
      const res = await fetch(`${base}/settings?key=${encodeURIComponent(UI_APPEARANCE_KEY)}`, {
        headers: appearanceHeaders(),
        signal: AbortSignal.timeout(10000),
      }).catch(() => null)
      if (!res || !res.ok) return
      const data = await res.json().catch(() => null)
      applyRemoteAppearance(data?.value)
    } catch {
      /* best-effort: the local theme keeps working */
    }
  })()
  try {
    await refreshInFlight
  } finally {
    refreshInFlight = null
  }
}

export function bdSetPalette(p: BdPalette) {
  bdPalette.value = p
  persist()
}
export function bdSetLabelMode(m: BdLabelMode) {
  bdLabelMode.value = m
  persist()
}
export function bdSetKeySize(v: number) {
  bdKeySize.value = v
  persist()
}
export function bdSetRadius(v: number) {
  bdRadius.value = v
  persist()
}
export function bdSetBrightness(v: number) {
  bdBrightness.value = v
  persist()
}
export function bdSetAnimations(v: boolean) {
  bdAnimations.value = v
  persist()
}
export function bdSetClickSound(v: boolean) {
  bdClickSound.value = v
  persist()
}
export function bdSetHaptic(v: boolean) {
  bdHaptic.value = v
  persist()
}
export function bdSetLongPressMs(v: number) {
  bdLongPressMs.value = Math.min(1200, Math.max(200, Math.round(+v || 500)))
  persist()
}
export function bdSetPanels(l: boolean, r: boolean) {
  bdShowLeft.value = l
  bdShowRight.value = r
  // Per-screen local layout: NOT synced and must not push the
  // appearance to the server (that push with an old snapshot clobbered the host theme
  // after a reconnection). Only persisted in localStorage.
  persistLocal()
}

// Toast with optional Undo
const toastId = ref(0)
export const bdToast = ref<BdToast | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | null = null

export function bdShowToast(message: string, undo?: () => void, ms = 6000) {
  const text = String(message ?? '')
  // Polling actions can report the same failure repeatedly. Keep the original
  // deadline instead of resetting it on every identical notification.
  if (toastTimer !== null && bdToast.value?.message === text) {
    if (undo && !bdToast.value.undo) {
      bdToast.value = { ...bdToast.value, undo }
    }
    return
  }
  if (toastTimer !== null) clearTimeout(toastTimer)
  const id = ++toastId.value
  const duration = Number.isFinite(ms) ? Math.min(10_000, Math.max(1_000, ms)) : 6000
  bdToast.value = { id, message: text, undo }
  toastTimer = setTimeout(() => {
    // An already-queued timeout from a replaced toast must not clear the
    // handle (or hide the message) belonging to the newer toast.
    if (bdToast.value?.id === id) {
      bdToast.value = null
      toastTimer = null
    }
  }, duration)
}

export function bdHideToast() {
  if (toastTimer !== null) clearTimeout(toastTimer)
  toastTimer = null
  bdToast.value = null
}
