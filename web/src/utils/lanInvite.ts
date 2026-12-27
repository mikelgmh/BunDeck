/**
 * lanInvite - pure helpers for the LAN invitation (?invite=<code>).
 *
 * The local QR and the copyable link carry the SAME URL with the SAME
 * single-use code (a single system): the daemon redeems it for a session
 * (cookie `ld_lan` + in-memory token) on link open or via
 * POST /remote/lan-redeem.
 */

export const LAN_INVITE_PARAM = 'invite'
export const LAN_SESSION_KEY = 'bundeck_lan_session'
export const LAN_DENIED_CODE = 'LAN_INVITE_REQUIRED'

/**
 * Rank a LAN IPv4 by likely reachability from a phone on the same wifi.
 * Mirrors the daemon `rankLanIp` (daemon/src/remote/ui-policy.ts): plain
 * 192.168/10/172.16-31 home ranges first, anything else (VPN, virtual
 * adapters, tailnets) last. Sort only, never filter: a tailnet IP can still
 * be the right host for some setups.
 */
export function rankLanIp(ip: string): number {
  const clean = String(ip ?? '').trim()
  if (clean.startsWith('192.168.')) return 0
  if (clean.startsWith('10.')) return 1
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(clean)) return 2
  return 3
}

/** Sort LAN IPs by reachability (stable: keeps OS order within a rank). */
export function rankLanIps(ips: string[]): string[] {
  return [...(ips ?? [])].sort((a, b) => rankLanIp(a) - rankLanIp(b))
}
/**
 * Escape path to the relay when LAN redemption fails (`?relayFallback=<urlCode>`).
 * Set by the relay waiting room when redirecting to the LAN fast-path. It is only a
 * CODE (never a domain: the LAN cannot know the relay domain, so
 * a URL is never built with it): it shows + copies, with no
 * self-redirect back ever (anti-loop).
 */
export const RELAY_FALLBACK_PARAM = 'relayFallback'
/** Valid urlCode: alphanumeric + `_-`, 4-64 chars (e.g. `AbC123xYz`). */
const RELAY_FALLBACK_RE = /^[A-Za-z0-9_-]{4,64}$/

/** Relay escape code in the URL (`?relayFallback=<urlCode>`), or null. */
export function parseRelayFallbackFromUrl(search?: string | null): string | null {
  try {
    const q = String(search ?? (typeof window !== 'undefined' ? window.location.search : ''))
    if (!q) return null
    const params = new URLSearchParams(q.startsWith('?') ? q : `?${q}`)
    const v = (params.get(RELAY_FALLBACK_PARAM) ?? '').trim()
    return RELAY_FALLBACK_RE.test(v) ? v : null
  } catch {
    return null
  }
}

/** Invitation code in the URL (`?invite=<code>`). */
export function parseLanInviteFromUrl(search?: string | null): string | null {
  try {
    const q = String(search ?? (typeof window !== 'undefined' ? window.location.search : ''))
    if (!q) return null
    const params = new URLSearchParams(q.startsWith('?') ? q : `?${q}`)
    const v = (params.get('invite') ?? params.get('lanInvite') ?? '').trim()
    return v ? v : null
  } catch {
    return null
  }
}

/**
 * Guest URL: same base + `?invite=<code>` (+ `kiosk=1` so the
 * phone lands in use mode). It is what the QR encodes and what copies
 * with the Copy button: a single link, no second system.
 */
export function buildLanInviteUrl(base: string, code: string, kiosk = true): string {
  const c = String(code ?? '').trim()
  if (!c) return String(base ?? '')
  try {
    const u = new URL(String(base ?? ''), 'http://localhost')
    u.searchParams.set(LAN_INVITE_PARAM, c)
    if (kiosk) u.searchParams.set('kiosk', '1')
    const s = u.toString()
    // Relative base -> return relative.
    if (!/^[a-z]+:\/\//i.test(String(base ?? ''))) return u.pathname + u.search + u.hash
    return s
  } catch {
    const sep = String(base).includes('?') ? '&' : '?'
    return `${base}${sep}${LAN_INVITE_PARAM}=${encodeURIComponent(c)}`
  }
}

/** Removes `?invite=` from the URL (the code is single-use: do not resend it). */
export function stripLanInviteFromUrl(url: string): string {
  try {
    const u = new URL(String(url), 'http://localhost')
    u.searchParams.delete('invite')
    u.searchParams.delete('lanInvite')
    const s = u.toString()
    if (!/^[a-z]+:\/\//i.test(String(url ?? ''))) return u.pathname + u.search + u.hash
    return s
  } catch {
    return String(url)
  }
}

export function getStoredLanSession(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): string | null {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    const v = s?.getItem(LAN_SESSION_KEY)?.trim()
    return v ? v : null
  } catch {
    return null
  }
}

export function setStoredLanSession(
  token: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    if (String(token ?? '').trim()) s?.setItem(LAN_SESSION_KEY, String(token).trim())
  } catch {
    /* storage unavailable */
  }
}

export function clearStoredLanSession(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    s?.removeItem(LAN_SESSION_KEY)
  } catch {
    /* noop */
  }
}

export const LAN_PENDING_CODE = 'LAN_APPROVAL_PENDING'

/** Is this a missing-invitation error? (the one showing "Sin permiso"). */
export function isLanDeniedError(input: unknown, status?: number): boolean {
  const code = (input as { code?: unknown } | null)?.code
  if (code === LAN_DENIED_CODE) return true
  if (code === LAN_PENDING_CODE) return false
  const msg = String((input as { message?: unknown } | null)?.message ?? input ?? '')
  if (msg.includes(LAN_PENDING_CODE)) return false
  if (msg.includes(LAN_DENIED_CODE)) return true
  // Daemon JSON reply: { error, code } with 401/403.
  if ((status === 401 || status === 403) && /sin permiso|LAN_INVITE_REQUIRED/i.test(msg)) return true
  return false
}

/** Guest is waiting for the host to approve/deny the QR/link request. */
export function isLanApprovalPendingError(input: unknown, status?: number): boolean {
  const code = (input as { code?: unknown } | null)?.code
  if (code === LAN_PENDING_CODE) return true
  const msg = String((input as { message?: unknown } | null)?.message ?? input ?? '')
  if (msg.includes(LAN_PENDING_CODE)) return true
  if ((status === 401 || status === 403) && /waiting for host approval/i.test(msg)) return true
  return false
}
