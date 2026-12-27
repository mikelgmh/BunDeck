/**
 * kioskConnLog - connection-attempt history for the kiosk dialog.
 *
 * Pure helpers: the bar LED opens a read-only dialog with
 * these entries (LAN first: it happened before P2P). `detail` stores the
 * interpolation parameters as JSON (`{"ip","ms","n","phase"}`) or the
 * reason as plain text (fallback); `connLogParams` converts it to an object
 * for `t(key, params)`.
 */

/** Fixed key the relay waiting room writes in `sessionStorage`. */
export const LAN_PROBE_KEY = 'bundeck:lanProbe'

export type ConnKind =
  | 'lan-ok'
  | 'lan-miss'
  | 'rtc-start'
  | 'rtc-signaling'
  | 'rtc-answer'
  | 'rtc-dc'
  | 'rtc-ok'
  | 'rtc-timeout'
  | 'rtc-fallback'

export interface ConnEntry {
  ts: number
  kind: ConnKind
  detail?: string
}

/** Visual tone of each entry (timeline dot/symbol). */
export function connLogTone(kind: string): 'ok' | 'warn' | 'info' {
  switch (kind) {
    case 'lan-ok':
    case 'rtc-ok':
      return 'ok'
    case 'lan-miss':
    case 'rtc-timeout':
    case 'rtc-fallback':
      return 'warn'
    case 'rtc-start':
    case 'rtc-signaling':
    case 'rtc-answer':
    case 'rtc-dc':
    default:
      return 'info'
  }
}

/** Text symbol of the tone (same language as the connection modal). */
export function connLogSymbol(kind: string): string {
  const tone = connLogTone(kind)
  if (tone === 'ok') return '✓'
  if (tone === 'warn') return '!'
  return '●'
}

/** i18n key of each entry's text (the component applies `t()`). */
export function connLogKey(kind: string): string {
  switch (kind) {
    case 'lan-ok':
      return 'bd.kioskLogLanOk'
    case 'lan-miss':
      return 'bd.kioskLogLanMiss'
    case 'rtc-start':
      return 'bd.kioskLogRtcStart'
    case 'rtc-signaling':
      return 'bd.kioskLogRtcSignaling'
    case 'rtc-answer':
      return 'bd.kioskLogRtcAnswer'
    case 'rtc-dc':
      return 'bd.kioskLogRtcDc'
    case 'rtc-ok':
      return 'bd.kioskLogRtcOk'
    case 'rtc-timeout':
      return 'bd.kioskLogRtcTimeout'
    case 'rtc-fallback':
    default:
      return 'bd.kioskLogRtcFallback'
  }
}

/** Interpolation parameters from `detail` (JSON or plain text). */
export function connLogParams(e: ConnEntry): Record<string, string | number> {
  const d = e.detail
  if (d === undefined || d === '') return {}
  try {
    const o = JSON.parse(d) as unknown
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      return o as Record<string, string | number>
    }
  } catch {
    /* not JSON: fall back to the plain detail */
  }
  return { detail: d }
}

interface LanProbe {
  tried?: boolean
  ok?: boolean
  ip?: string
  ips?: string[]
  ms?: number
  ts?: number
}

/**
 * Reads the LAN probe (`bundeck:lanProbe`) and turns it into 0-1 entries:
 * `lan-ok` (ip/ms) or `lan-miss` (n/ms). Never throws; with no storage or
 * broken JSON it returns an empty list.
 */
export function readLanProbe(
  storage?: Pick<Storage, 'getItem'> | null,
): ConnEntry[] {
  try {
    const s = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null)
    const raw = s?.getItem(LAN_PROBE_KEY)
    if (!raw) return []
    const p = JSON.parse(raw) as LanProbe
    if (!p || typeof p !== 'object' || p.tried !== true) return []
    const ms = Number(p.ms)
    const msSafe = Number.isFinite(ms) ? ms : 0
    const ts = Number.isFinite(Number(p.ts)) ? Number(p.ts) : Date.now()
    if (p.ok === true && typeof p.ip === 'string' && p.ip) {
      return [{ ts, kind: 'lan-ok', detail: JSON.stringify({ ip: p.ip, ms: msSafe }) }]
    }
    const n = Array.isArray(p.ips) ? p.ips.length : 0
    const list = Array.isArray(p.ips) ? p.ips.filter((s) => typeof s === 'string' && s) : []
    // Tried IPs do show (they are the host's own RFC1918, with no
    // secrets): the datum the dialog was missing ("which IP did it try?").
    const ips = list.length > 0 ? list.join(', ') : `${n} IP`
    return [{ ts, kind: 'lan-miss', detail: JSON.stringify({ n, ms: msSafe, ips }) }]
  } catch {
    return []
  }
}
