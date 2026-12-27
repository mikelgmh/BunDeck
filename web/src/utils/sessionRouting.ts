/**
 * sessionRouting - pure helpers for per-device/client sessions.
 *
 * Each browser/hardware/relay has a stable `deviceId` with its own view
 * (profileId/pageId). Navigations (`page.navigate`/`profile.navigate`)
 * can be targeted (`targetDeviceId`/`target`/`deviceId`) or global
 * broadcasts (no target, compat with the previous daemon).
 */

/** Generates a stable deviceId (persisted in localStorage). */
export function getOrCreateDeviceId(storage?: Pick<Storage, 'getItem' | 'setItem'> | null): string {
  const KEY = 'bundeck_device_id'
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    const existing = s?.getItem(KEY)
    if (existing && existing.length > 0) return existing
    const fresh =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    try { s?.setItem(KEY, fresh) } catch { /* storage unavailable */ }
    return fresh
  } catch {
    return `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  }
}

/**
 * Current-browser family (Chrome, Edge, Firefox, Safari, Brave...)
 * to identify each context in device lists.
 * Receives `navigator` as a parameter to test it with no DOM.
 */
export function browserFamilyName(nav?: any | null): string {
  try {
    const n = nav ?? (typeof navigator !== 'undefined' ? navigator : null)
    const ua = String(n?.userAgent ?? '')
    const brands: Array<{ brand?: string }> = n?.userAgentData?.brands ?? []
    const b = brands.map((x) => String(x?.brand ?? '').toLowerCase()).join(' ')
    return browserFamilyFromUa(ua, b, !!(n as any)?.brave)
  } catch { /* no navigator: generic name */ }
  return 'Navegador'
}

/** Pure browser-detection core over an already-extracted UA. */
function browserFamilyFromUa(ua: string, brandsLower: string, braveFlag: boolean): string {
  try {
    if (braveFlag || brandsLower.includes('brave')) return 'Brave'
    if (/edg/i.test(ua) || brandsLower.includes('edge') || /(^|\s)edg($|\s)/.test(brandsLower)) return 'Edge'
    if (/opr\/|opera|opt\//i.test(ua) || brandsLower.includes('opera')) return 'Opera'
    if (/firefox|fxios/i.test(ua)) return 'Firefox'
    if (/chrome|chromium|crios/i.test(ua) || brandsLower.includes('chromium') || brandsLower.includes('chrome')) return 'Chrome'
    if (/safari/i.test(ua)) return 'Safari'
  } catch { /* noop */ }
  return 'Navegador'
}

export interface ParsedDevice {
  /** Readable model: iPad | iPhone | Android | Windows | macOS | Linux | '' */
  model: string
  /** Browser family (same as browserFamilyName). */
  browser: string
}

/**
 * Device model + browser from a raw UA.
 * Serves to suggest the name on approval ("iPad Safari"): the host dialog
 * only has the UA the relay saw, with no navigator object.
 */
export function parseDeviceUserAgent(ua: unknown): ParsedDevice {
  const s = String(ua ?? '')
  let model = ''
  if (/ipad/i.test(s)) model = 'iPad'
  else if (/iphone/i.test(s)) model = 'iPhone'
  // iPadOS 13+: the UA fakes desktop ("Macintosh") but with Mobile.
  else if (/macintosh/i.test(s) && /mobile/i.test(s)) model = 'iPad'
  else if (/android/i.test(s)) model = 'Android'
  else if (/windows nt/i.test(s)) model = 'Windows'
  else if (/mac os x|macintosh/i.test(s)) model = 'macOS'
  else if (/linux/i.test(s)) model = 'Linux'
  return { model, browser: browserFamilyFromUa(s, '', false) }
}

/**
 * Default name for a device ("iPad Safari", "Windows Edge").
 * With no UA it uses the own browser (with Brave detection included); with a foreign
 * UA (e.g. the one the relay saw) only text inference is possible, so
 * a Brave on iOS will read as Chrome.
 */
export function deviceDefaultName(ua?: string): string {
  const nav = typeof navigator !== 'undefined' ? navigator : null
  const raw = typeof ua === 'string' ? ua : String((nav as any)?.userAgent ?? '')
  if (!raw.trim()) return 'Navegador'
  const brands: Array<{ brand?: string }> = (nav as any)?.userAgentData?.brands ?? []
  const b = ua === undefined ? brands.map((x) => String(x?.brand ?? '').toLowerCase()).join(' ') : ''
  // Brave is only detected on the own browser (navigator.brave / brands);
  // with a foreign UA there is no way to tell it from Chrome.
  const brave = ua === undefined && (!!(nav as any)?.brave || b.includes('brave'))
  const { model } = parseDeviceUserAgent(raw)
  const browser = browserFamilyFromUa(raw, b, brave)
  const name = [model, browser === 'Navegador' ? '' : browser].filter(Boolean).join(' ')
  return name || 'Navegador'
}

/**
 * Should this device apply a navigation received over WS?
 * - No target (or 'all') -> legacy broadcast: applies to everyone (compat).
 * - With target -> only if it matches the own deviceId (or clientId).
 */
export function isNavigationForMe(
  payload: any,
  ownDeviceId: string,
  ownClientId?: string | null,
): boolean {
  const p = payload ?? {}
  const t = p.targetDeviceId ?? p.target ?? p.deviceId ?? p.device_id ?? null
  const targets = Array.isArray(p.targets) ? p.targets : null
  if (targets) {
    if (targets.length === 0) return true // no targets: broadcast (compat)
    return (
      targets.includes('all') ||
      targets.includes('*') ||
      targets.includes(ownDeviceId) ||
      (ownClientId ? targets.includes(ownClientId) : false)
    )
  }
  if (t === null || t === undefined || t === '') return true // compat: legacy broadcast
  if (t === 'all' || t === '*') return true
  if (t === ownDeviceId) return true
  if (ownClientId && (t === ownClientId || t === `client:${ownClientId}`)) return true
  return false
}

/** Extracts the navigation target from a payload (for tests and debugging). */
export function describeNavTarget(payload: any): string {
  const p = payload ?? {}
  const t = p.targetDeviceId ?? p.target ?? p.deviceId ?? p.device_id ?? null
  if (t) return String(t)
  if (Array.isArray(p.targets) && p.targets.length > 0) return p.targets.join(',')
  if (p.broadcast === true) return 'all'
  return 'all' // no target: broadcast (compat)
}

/**
 * Is this a GLOBAL (broadcast) navigation rather than a targeted one?
 * Only the broadcast must touch the global `current.*` settings the
 * physical HW reads and unassigned startups use. Screen distribution
 * (concrete target) never moves the host: the daemon already guarantees that
 * on its side and the frontend must not undo it with a direct POST to /settings.
 */
export function isBroadcastNav(payload: any): boolean {
  const p = payload ?? {}
  if ((p as any).broadcast === true) return true
  const targets = Array.isArray((p as any).targets) ? (p as any).targets : null
  if (targets) {
    if (targets.length === 0) return true
    return targets.includes('all') || targets.includes('*')
  }
  const t = (p as any).targetDeviceId ?? (p as any).target ?? (p as any).deviceId ?? (p as any).device_id ?? null
  if (t === null || t === undefined || t === '') return true
  if (t === 'all' || t === '*') return true
  return false
}
