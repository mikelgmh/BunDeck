// Conflict with the official Elgato Stream Deck app.
//
// The official app holds the HID exclusively and BunDeck cannot open the
// device. The daemon detects it by process name (allowlist) and exposes it
// in `GET /api/v1/devices/streamdeck/status` -> `conflict`.
// This composable polls that state: shows the blocking dialog while
// an official process lives (closed by the button or by hand) and hides it
// as soon as it disappears.

export interface ConflictProcessInfo {
  name: string
  pid: number | null
}

export interface StreamDeckConflict {
  detected: boolean
  processes: ConflictProcessInfo[]
  hidBusyHint: boolean
  reason: string
}

export interface StreamDeckStatusWithConflict {
  isConnected?: boolean
  conflict?: Partial<StreamDeckConflict> | null
}

/** Should the blocking dialog show? Only when the daemon sees the
 *  official process alive (the HID hint alone is not enough: with no device there is also an
 *  empty list). Pure, testable version. */
export function shouldShowConflictDialog(
  status: StreamDeckStatusWithConflict | null | undefined
): boolean {
  const c = status?.conflict
  if (!c) return false
  if (c.detected === true) return true
  return Array.isArray(c.processes) && c.processes.length > 0
}

/** Non-blocking HID-busy warning: no official process but the HID enumerates
 *  nothing (USB not ready yet / official app just closed). Pure and
 *  testable. Excludes the process case (the dialog covers that). */
export function shouldShowHidBusyNotice(
  status: StreamDeckStatusWithConflict | null | undefined
): boolean {
  const c = status?.conflict
  if (!c) return false
  if (c.detected === true) return false
  if (Array.isArray(c.processes) && c.processes.length > 0) return false
  if ((c as { reason?: unknown }).reason === 'hid-busy') return true
  return (c as { hidBusyHint?: unknown }).hidBusyHint === true
}

/** Conflict-state classification for the UI (pure and testable):
 *  'process' -> blocking dialog; 'hid-busy' -> non-blocking warning with
 *  retry; 'both' -> process + HID hint; 'none' -> no conflict. */
export type ConflictKind = 'none' | 'process' | 'hid-busy' | 'both'
export function conflictKind(
  status: StreamDeckStatusWithConflict | null | undefined
): ConflictKind {
  if (shouldShowConflictDialog(status)) {
    const c = status?.conflict as { hidBusyHint?: unknown; reason?: unknown } | undefined
    if (c?.hidBusyHint === true || c?.reason === 'both') return 'both'
    return 'process'
  }
  if (shouldShowHidBusyNotice(status)) return 'hid-busy'
  return 'none'
}

async function resolveApiBase(): Promise<string> {
  if (typeof window === 'undefined') return 'http://localhost:3001/api/v1'
  try {
    const { getTunnelToken, tunnelApiBase } = await import('./useTunnel')
    const token = getTunnelToken()
    if (token) return tunnelApiBase(token)
  } catch {
    /* no tunnel: direct base */
  }
  const hostname = window.location.hostname || 'localhost'
  const protocol = window.location.protocol || 'http:'
  // API port: comes from /config (3001 by default).
  let apiPort = 3001
  try {
    const configUrl =
      window.location.port !== '3001'
        ? `${protocol}//${hostname}:3001/config`
        : '/config'
    const res = await fetch(configUrl)
    if (res.ok) {
      const data = await res.json().catch(() => ({}))
      const p = Number((data as any)?.apiPort)
      if (Number.isFinite(p) && p > 0) apiPort = p
    }
  } catch {
    /* default port */
  }
  return `${protocol}//${hostname}:${apiPort}/api/v1`
}

let cachedApiBase: string | null = null

export async function fetchStreamDeckStatus(): Promise<StreamDeckStatusWithConflict> {
  if (!cachedApiBase) cachedApiBase = await resolveApiBase()
  const res = await fetch(`${cachedApiBase}/devices/streamdeck/status`, {
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error(`status ${res.status}`)
  return (await res.json()) as StreamDeckStatusWithConflict
}

export async function requestCloseOfficialApp(): Promise<{
  closed: ConflictProcessInfo[]
  remaining: ConflictProcessInfo[]
  detected: boolean
}> {
  if (!cachedApiBase) cachedApiBase = await resolveApiBase()
  const res = await fetch(`${cachedApiBase}/devices/streamdeck/close-official`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(30000),
  })
  if (!res.ok) throw new Error(`close-official ${res.status}`)
  return (await res.json()) as {
    closed: ConflictProcessInfo[]
    remaining: ConflictProcessInfo[]
    detected: boolean
  }
}

/** HID-open retry after closing the official app or at startup:
 *  `POST /api/v1/devices/streamdeck/connect`. The daemon restores the HW session
 *  (current-profile assignment). Does not throw on a business-error reply:
 *  propagates the message for the UI toast. */
export async function requestReconnectDevice(devicePath?: string): Promise<{
  success: boolean
  connectedDevice?: string | null
}> {
  if (!cachedApiBase) cachedApiBase = await resolveApiBase()
  const body = devicePath ? { devicePath } : {}
  const res = await fetch(`${cachedApiBase}/devices/streamdeck/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  if (!res.ok) throw new Error(`connect ${res.status}`)
  return (await res.json()) as { success: boolean; connectedDevice?: string | null }
}
