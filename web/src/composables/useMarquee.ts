/** Key-marquee speed (seconds per full lap). */

/** Lower bound of the speed control in Appearance. */
export const MARQUEE_MIN = 2
/** Upper bound of the speed control in Appearance. */
export const MARQUEE_MAX = 30
/**
 * Default key speed.
 * Faster than the kiosk marquee's 22 s (which keeps its own pace).
 */
export const DEFAULT_MARQUEE_SPEED = 8

/** Sanitizes a saved value (2-30 s); invalid falls back to the default. */
export function clampMarqueeSpeed(n: unknown, fallback: number = DEFAULT_MARQUEE_SPEED): number {
  const x = Math.round(Number(n))
  if (!Number.isFinite(x)) return fallback
  return Math.min(MARQUEE_MAX, Math.max(MARQUEE_MIN, x))
}

/** Effective speed (with default) from a key's `data`. */
export function marqueeSpeedFrom(raw: unknown, fallback: number = DEFAULT_MARQUEE_SPEED): number {
  const v = Number((raw as any)?.marqueeSpeed)
  if (!Number.isFinite(v)) return fallback
  return clampMarqueeSpeed(v, fallback)
}
