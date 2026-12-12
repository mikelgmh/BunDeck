/** Velocidad del marquee de las teclas (segundos por vuelta completa). */

/** Límite inferior del control de velocidad en Apariencia. */
export const MARQUEE_MIN = 2
/** Límite superior del control de velocidad en Apariencia. */
export const MARQUEE_MAX = 30
/**
 * Velocidad predeterminada de las teclas.
 * Más rápida que los 22 s del marquee del kiosco (que mantiene su ritmo).
 */
export const DEFAULT_MARQUEE_SPEED = 8

/** Sanea un valor guardado (2–30 s); lo inválido cae al defecto. */
export function clampMarqueeSpeed(n: unknown, fallback: number = DEFAULT_MARQUEE_SPEED): number {
  const x = Math.round(Number(n))
  if (!Number.isFinite(x)) return fallback
  return Math.min(MARQUEE_MAX, Math.max(MARQUEE_MIN, x))
}

/** Velocidad efectiva (con defecto) a partir del `data` de una tecla. */
export function marqueeSpeedFrom(raw: unknown, fallback: number = DEFAULT_MARQUEE_SPEED): number {
  const v = Number((raw as any)?.marqueeSpeed)
  if (!Number.isFinite(v)) return fallback
  return clampMarqueeSpeed(v, fallback)
}
