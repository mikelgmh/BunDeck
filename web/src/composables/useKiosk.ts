/**
 * useKiosk - BunDeck KIOSK / PRESENTATION mode.
 *
 * Source of truth: the URL.
 * - Entry: `?kiosk=1` (also `?kiosk=true|yes|on`, `?mode=kiosk` or `#kiosk`).
 *   Connection QR codes and links (local QrDialog, RemotePane/tunnel `/ui/...`)
 *   propagate the parameter so the scan lands in kiosk right away.
 * - Exit: bottom-bar Exit button `data-cy="bd-kiosk-exit"`
 *   (+ confirmation), triple-tap on the top-right corner or the
 *   Escape key. On exit the URL parameter is cleared with
 *   `history.replaceState` (no reload).
 *
 * While kiosk lasts, `edit` mode stays blocked: `guardModeChange`
 * vetoes switching to `'edit'` and `BunDeckApp` renders no header/drawers/toolbars.
 */

export type KioskExitReason = 'button' | 'corner' | 'escape'

/** Truthy values accepted for `?kiosk=`. */
const TRUTHY = new Set(['1', 'true', 'yes', 'on'])

/**
 * Does the URL ask to enter kiosk?
 * Accepts `URLSearchParams`-like in `search` (`?kiosk=1`, `?mode=kiosk`, ...)
 * and the fragment in `hash` (`#kiosk`, `#...kiosk=1`, `#mode=kiosk`).
 * Never throws (jsdom/SSR with no location).
 */
export function parseKioskMode(search?: string | null, hash?: string | null): boolean {
  try {
    const q = String(search ?? '')
    if (q) {
      const params = new URLSearchParams(q.startsWith('?') ? q : `?${q}`)
      const k = params.get('kiosk')
      if (k !== null && TRUTHY.has(k.trim().toLowerCase())) return true
      if ((params.get('mode') ?? '').trim().toLowerCase() === 'kiosk') return true
    }
    const h = String(hash ?? '').replace(/^#/, '')
    if (h) {
      if (/(^|[&#;])kiosk([=&#;]|$)/i.test(`&${h}`)) return true
      try {
        const hp = new URLSearchParams(h)
        const hk = hp.get('kiosk')
        if (hk !== null && TRUTHY.has(hk.trim().toLowerCase())) return true
        if ((hp.get('mode') ?? '').trim().toLowerCase() === 'kiosk') return true
      } catch {
        /* unparseable hash as query: already covered by the regex */
      }
    }
    return false
  } catch {
    return false
  }
}

/** Reads `window.location` (injectable for tests). */
export function parseKioskFromLocation(
  loc?: { search?: string | null; hash?: string | null } | null,
): boolean {
  try {
    const l =
      loc ??
      (typeof window !== 'undefined'
        ? { search: window.location.search, hash: window.location.hash }
        : null)
    if (!l) return false
    return parseKioskMode(l.search ?? '', l.hash ?? '')
  } catch {
    return false
  }
}

/**
 * Returns the URL with `kiosk=1` added (query, preserving hash).
 * Idempotent: if it already asks for kiosk, returns it as-is.
 */
export function withKioskParam(rawUrl: string): string {
  try {
    const u = new URL(String(rawUrl ?? ''), 'http://localhost')
    if (parseKioskMode(u.search, u.hash)) return String(rawUrl)
    u.searchParams.set('kiosk', '1')
    // Absolute URL -> full string; relative -> path+query+hash only.
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(String(rawUrl))) return u.toString()
    return `${u.pathname}${u.search}${u.hash}`
  } catch {
    return String(rawUrl ?? '')
  }
}

/** Removes `kiosk`/`mode=kiosk` from the URL (for kiosk exit). */
export function withoutKioskParam(rawUrl: string): string {
  try {
    const absolute = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(String(rawUrl))
    const u = new URL(String(rawUrl ?? ''), 'http://localhost')
    u.searchParams.delete('kiosk')
    if ((u.searchParams.get('mode') ?? '').toLowerCase() === 'kiosk') {
      u.searchParams.delete('mode')
    }
    let h = u.hash
    if (h) {
      try {
        const hp = new URLSearchParams(h.replace(/^#/, ''))
        hp.delete('kiosk')
        if ((hp.get('mode') ?? '').toLowerCase() === 'kiosk') hp.delete('mode')
        const rest = hp.toString()
        h = rest ? `#${rest}` : ''
      } catch {
        h = h.replace(/(^|[&#;])kiosk([=&#;]|$)/gi, '$1').replace(/[#&;]+$/, '')
      }
    }
    if (absolute) return `${u.origin === 'http://localhost' && !absolute ? '' : u.origin}${u.pathname}${u.search}${h}`
    return `${u.pathname}${u.search}${h}`
  } catch {
    return String(rawUrl ?? '')
  }
}

/**
 * Are these taps a triple-tap? `times` = timestamps (ms) of the last taps.
 * Default window 600 ms.
 */
export function isTripleTap(times: number[], now: number, windowMs = 600): boolean {
  if (!Array.isArray(times) || times.length < 3) return false
  const recent = times.filter((t) => Number.isFinite(t) && now - t >= 0 && now - t <= windowMs)
  return recent.length >= 3
}

/**
 * Tries fullscreen. Never throws or rejects: returns `true` if
 * achieved, `false` if the browser blocked it (kiosk keeps working).
 */
export async function requestFullscreen(): Promise<boolean> {
  try {
    if (typeof document === 'undefined') return false
    if (document.fullscreenElement) return true
    const el = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void
    }
    if (typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen()
      return true
    }
    if (typeof el.webkitRequestFullscreen === 'function') {
      await el.webkitRequestFullscreen()
      return false
    }
    return false
  } catch {
    return false
  }
}

/** Vetoes `edit` mode while kiosk lasts. */
export function guardModeChange(kiosk: boolean, next: 'edit' | 'use'): 'edit' | 'use' {
  if (kiosk && next === 'edit') return 'use'
  return next
}

/**
 * Should the bar marquee animate? Only with REAL text overflow
 * (`textWidth` = width of the text `span`, `boxWidth` = visible width).
 * The `span` is measured, NOT the group: its `padding-right` separator between
 * copies would inflate `scrollWidth` and trigger the marquee even with room to
 * spare. +1px anti-subpixel tolerance.
 */
export function marqueeOverflows(textWidth: number, boxWidth: number): boolean {
  if (!Number.isFinite(textWidth) || !Number.isFinite(boxWidth)) return false
  return textWidth > boxWidth + 1
}
