import { ref } from 'vue'

/**
 * useDeviceDisplay - per-device HW brightness + dim + idle.
 *
 * Web mirror of `daemon/src/hw-driver/device-display.ts`: settings live
 * on the daemon (`devices.<id>.*`, per device) and here they are only read
 * (GET) and saved (POST). Interface brightness (`bdBrightness`, CSS
 * `--bd-br`) is NOT touched: it is per-screen local.
 *
 * It also exposes the idle veil for web/remotes: a fullscreen overlay
 * whose opacity grows with inactivity and resets with
 * pointerdown/keydown (`createWebIdleVeil`, tested with fake timers).
 */

export type DeviceIdleAction = 'off' | 'dim' | 'clock'
export const DEVICE_IDLE_ACTIONS: DeviceIdleAction[] = ['off', 'dim', 'clock']

export interface DeviceDisplay {
  /** 0-100. Base device HW brightness. */
  brightness: number
  /** Seconds without pressing before dimming. 0 = never. */
  dimAfterSec: number
  /** Minutes without pressing before the idle action. 0 = never. */
  idleMinutes: number
  /** What the HW does at rest. */
  idleAction: DeviceIdleAction
}

export const DEVICE_DISPLAY_DEFAULTS: DeviceDisplay = {
  brightness: 100,
  dimAfterSec: 0,
  idleMinutes: 0,
  idleAction: 'off',
}

const clampInt = (v: unknown, min: number, max: number, fb: number): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : typeof v === 'number' ? v : NaN
  if (!Number.isFinite(n)) return fb
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** Brightness 0-100 for the HW slider. */
export function clampHwBrightness(v: unknown): number {
  return clampInt(v, 0, 100, DEVICE_DISPLAY_DEFAULTS.brightness)
}

/** Idle minutes of the numeric input (0 = never, 24h cap). */
export function clampIdleMinutes(v: unknown): number {
  return clampInt(v, 0, 1440, DEVICE_DISPLAY_DEFAULTS.idleMinutes)
}

/** Normalizes whatever comes from the daemon (GET) into a valid DeviceDisplay. */
export function normalizeDeviceDisplay(raw: any): DeviceDisplay {
  const r = raw && typeof raw === 'object' ? raw : {}
  const action = String(r.idleAction ?? '').toLowerCase()
  return {
    brightness: clampHwBrightness(r.brightness),
    dimAfterSec: clampInt(r.dimAfterSec, 0, 86400, DEVICE_DISPLAY_DEFAULTS.dimAfterSec),
    idleMinutes: clampIdleMinutes(r.idleMinutes),
    idleAction: (DEVICE_IDLE_ACTIONS as string[]).includes(action)
      ? (action as DeviceIdleAction)
      : DEVICE_DISPLAY_DEFAULTS.idleAction,
  }
}

async function readJson(res: Response): Promise<any> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

/** GET /devices/streamdeck/display?device=... (throws if the daemon errors). */
export async function fetchDeviceDisplay(apiBase: string, device: string): Promise<DeviceDisplay> {
  const res = await fetch(
    `${apiBase}/devices/streamdeck/display?device=${encodeURIComponent(device)}`,
  )
  if (!res.ok) {
    const body = await readJson(res)
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
  return normalizeDeviceDisplay(await readJson(res))
}

/** POST /devices/streamdeck/display (throws if it validates badly -> the caller toasts). */
export async function saveDeviceDisplay(
  apiBase: string,
  device: string,
  patch: Partial<DeviceDisplay>,
): Promise<DeviceDisplay> {
  const res = await fetch(`${apiBase}/devices/streamdeck/display`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device, ...patch }),
  })
  if (!res.ok) {
    const body = await readJson(res)
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
  return normalizeDeviceDisplay(await readJson(res))
}

// ---- Idle veil (web/remote) ----

/**
 * Idle minutes this screen's veil follows. Synced by the
 * settings dialog on device-screen load/save; default 0
 * (disabled, same as the daemon).
 */
export const webIdleMinutes = ref<number>(DEVICE_DISPLAY_DEFAULTS.idleMinutes)

/** Maximum veil opacity once idle time is met. */
export const VEIL_MAX_OPACITY = 0.85

/**
 * Veil opacity by inactivity: 0 until halfway, linear ramp
 * to the maximum when met, maximum from there on. 0 minutes =
 * veil disabled (always 0).
 */
export function veilOpacityFor(elapsedMs: number, idleMinutes: number): number {
  if (!Number.isFinite(idleMinutes) || idleMinutes <= 0) return 0
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0
  const idleMs = idleMinutes * 60_000
  const start = idleMs / 2
  if (elapsedMs < start) return 0
  if (elapsedMs >= idleMs) return VEIL_MAX_OPACITY
  const f = (elapsedMs - start) / (idleMs - start)
  return Math.round(f * VEIL_MAX_OPACITY * 100) / 100
}

export interface WebIdleVeil {
  opacity: ReturnType<typeof ref<number>>
  resting: ReturnType<typeof ref<boolean>>
  poke: () => void
  tick: (now?: number) => void
  start: () => void
  stop: () => void
}

/**
 * Veil state without depending on the Vue lifecycle (the component
 * calls start/stop in onMounted/onUnmounted; tests call
 * poke/tick with a manual clock). `getIdleMinutes` is read on each tick to
 * follow setting changes without recreating anything.
 */
export function createWebIdleVeil(getIdleMinutes: () => number = () => webIdleMinutes.value): WebIdleVeil {
  const opacity = ref(0)
  const resting = ref(false)
  let lastActivity = Date.now()
  let timer: ReturnType<typeof setInterval> | null = null

  const poke = () => {
    lastActivity = Date.now()
    opacity.value = 0
    resting.value = false
  }
  const tick = (now: number = Date.now()) => {
    const o = veilOpacityFor(now - lastActivity, getIdleMinutes())
    opacity.value = o
    resting.value = o >= VEIL_MAX_OPACITY
  }
  const onActivity = () => poke()
  const start = () => {
    if (timer !== null || typeof window === 'undefined') return
    lastActivity = Date.now()
    window.addEventListener('pointerdown', onActivity, { passive: true })
    window.addEventListener('keydown', onActivity)
    window.addEventListener('wheel', onActivity, { passive: true })
    timer = setInterval(() => tick(), 1000)
  }
  const stop = () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', onActivity)
      window.removeEventListener('keydown', onActivity)
      window.removeEventListener('wheel', onActivity)
    }
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
  return { opacity, resting, poke, tick, start, stop }
}
