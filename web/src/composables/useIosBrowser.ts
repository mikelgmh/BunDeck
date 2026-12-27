// iOS / Safari-on-iOS detection.
//
// On iOS every browser uses WebKit, but the Fullscreen API is only
// available in Safari (and not even there on iPhone: `requestFullscreen` does not
// exist). That is why we warn when the user enters from iOS with a
// non-Safari browser.

/** Third-party browser tokens on iOS (all WebKit-based). */
const NON_SAFARI_IOS_TOKENS = [
  'crios', // Chrome on iOS
  'fxios', // Firefox on iOS
  'edgios', // Edge on iOS
  'opios', // Opera on iOS
  'opt/', // Opera Touch on iOS
  'brave', // Brave on iOS (when it includes the token)
  'yabrowser', // Yandex on iOS
  'whale', // Naver Whale on iOS
  'line/', // LINE in-app
  'fbav', // Facebook in-app
  'fban/', // Facebook in-app (variante)
  'instagram', // Instagram in-app
  'twitter' // X/Twitter in-app
]

/**
 * Does the UA belong to an iOS/iPadOS device?
 * Includes the iPadOS 13+ case identifying as "Macintosh".
 */
export function isIosDevice(
  userAgent: string,
  platform = '',
  maxTouchPoints = 0
): boolean {
  const ua = userAgent.toLowerCase()
  if (/iphone|ipad|ipod/.test(ua)) return true
  // iPadOS 13+: desktop UA ("Macintosh") but with a touchscreen.
  if (/macintosh/.test(ua) && platform === 'MacIntel' && maxTouchPoints > 1) {
    return true
  }
  return false
}

/** Is the UA Safari (discards Chrome/Firefox/Edge/etc. on iOS)? */
export function isSafariBrowser(userAgent: string): boolean {
  const ua = userAgent.toLowerCase()
  if (!ua.includes('safari')) return false
  // Real Safari includes none of these tokens; third-party browsers
  // on iOS do (all add their token besides "Safari").
  if (NON_SAFARI_IOS_TOKENS.some((token) => ua.includes(token))) return false
  // Desktop Chrome/Firefox/Edge also include "Safari" in the UA.
  if (ua.includes('chrome') || ua.includes('chromium')) return false
  if (ua.includes('firefox')) return false
  if (ua.includes('edg/') || ua.includes('edg')) return false
  if (ua.includes('opr/') || ua.includes('opera')) return false
  // Genuine Safari sends the "Version/" token.
  return ua.includes('version/')
}

/**
 * Should the warning show? Pure version (testable) receiving the UA.
 */
export function shouldShowIosWarningForUserAgent(
  userAgent: string,
  platform = '',
  maxTouchPoints = 0
): boolean {
  return (
    isIosDevice(userAgent, platform, maxTouchPoints) &&
    !isSafariBrowser(userAgent)
  )
}

/** Should the warning show? Reads the current browser. */
export function shouldShowIosFullscreenWarning(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false
  }
  return shouldShowIosWarningForUserAgent(
    navigator.userAgent,
    navigator.platform,
    navigator.maxTouchPoints
  )
}

/** localStorage key to remember when the warning last showed. */
export const IOS_FULLSCREEN_WARNING_STORAGE_KEY =
  'bundeck:ios-fullscreen-warning-last-seen'

/** Local-day key (`YYYY-MM-DD`) to limit the warning to once a day. */
export function getIosWarningDayKey(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Should the warning show today? Returns `false` if already shown on the
 * current day (per `localStorage`). Marks nothing: use
 * `markIosFullscreenWarningShown()` after showing it.
 */
export function shouldShowIosFullscreenWarningToday(
  now: Date = new Date()
): boolean {
  if (!shouldShowIosFullscreenWarning()) return false
  try {
    if (typeof localStorage === 'undefined') return true
    return (
      localStorage.getItem(IOS_FULLSCREEN_WARNING_STORAGE_KEY) !==
      getIosWarningDayKey(now)
    )
  } catch {
    // localStorage unavailable (SSR, private mode...): do not block the warning.
    return true
  }
}

/** Remembers the warning already showed today (not to repeat until tomorrow). */
export function markIosFullscreenWarningShown(
  date: Date = new Date()
): void {
  try {
    localStorage?.setItem(
      IOS_FULLSCREEN_WARNING_STORAGE_KEY,
      getIosWarningDayKey(date)
    )
  } catch {
    // Dismiss: the warning will simply reappear.
  }
}
