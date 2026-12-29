/** Shared color helpers for the custom color picker (hex <-> HSV).
 *
 *  Pure functions on purpose: the popover, the swatch row and the tests all
 *  share the exact same conversion, so picking `#123abc` in one selector
 *  always paints the same color in another.
 */

export interface Hsv {
  h: number
  s: number
  v: number
}

const HEX_RE = /^#[0-9a-f]{6}$/i

/** `true` for `#rrggbb` (any case, with leading `#`). */
export function isHexColor(v: unknown): boolean {
  return typeof v === 'string' && HEX_RE.test(v.trim())
}

/** Normalize to lowercase `#rrggbb`, or `null` when it is not a hex color.
 *  Accepts a missing leading `#` (`ff8800` -> `#ff8800`). */
export function normalizeHex(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim().replace(/^#?/, '#').toLowerCase()
  return HEX_RE.test(t) ? t : null
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n))
}

/** `#rrggbb` -> HSV (`h` in 0..360, `s`/`v` in 0..1). Assumes valid hex. */
export function hexToHsv(hex: string): Hsv {
  const r = parseInt(hex.slice(1, 3), 16) / 255
  const g = parseInt(hex.slice(3, 5), 16) / 255
  const b = parseInt(hex.slice(5, 7), 16) / 255
  const mx = Math.max(r, g, b)
  const mn = Math.min(r, g, b)
  const d = mx - mn
  let h = 0
  if (d > 0) {
    if (mx === r) h = (((g - b) / d + 6) % 6) * 60
    else if (mx === g) h = ((b - r) / d + 2) * 60
    else h = ((r - g) / d + 4) * 60
  }
  return { h, s: mx === 0 ? 0 : d / mx, v: mx }
}

/** HSV (`h` in 0..360, `s`/`v` in 0..1) -> lowercase `#rrggbb`. */
export function hsvToHex({ h, s, v }: Hsv): string {
  const hh = ((h % 360) + 360) % 360
  const ss = clamp01(s)
  const vv = clamp01(v)
  const f = (n: number): string => {
    const k = (n + hh / 60) % 6
    const c = vv - vv * ss * Math.max(0, Math.min(k, 4 - k, 1))
    return Math.round(255 * c)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${f(5)}${f(3)}${f(1)}`
}
