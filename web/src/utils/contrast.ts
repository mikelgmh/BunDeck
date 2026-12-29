/**
 * contrast — luminancia WCAG y ajuste de contraste (Fase 3, tarea 3.5).
 *
 * Sin dependencias. Formatos aceptados: hex `#rgb`/`#rrggbb`(+`#rrggbbaa`
 * ignorando alfa) y `rgb(r,g,b)`/`rgba(...)`. Toda salida es hex `#rrggbb`.
 * ensureContrast es determinista: busca por bisección sobre la luminancia
 * HSL del primer plano (conservando tono/saturación) el valor más cercano
 * al original que alcanza el ratio objetivo contra el fondo; si el par ya
 * conforma devuelve el color normalizado intacto, y los extremos
 * blanco/negro puros son siempre alcanzables (ratio máximo 21:1).
 */

export interface Rgb {
  r: number
  g: number
  b: number
}

export function parseColor(input: unknown): Rgb | null {
  if (typeof input !== 'string') return null
  const s = input.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s)
  if (hex) {
    let h = hex[1]
    if (h.length === 3) h = h.split('').map((c) => c + c).join('')
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
    }
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i.exec(s)
  if (rgb) {
    return {
      r: Math.min(255, Number(rgb[1])),
      g: Math.min(255, Number(rgb[2])),
      b: Math.min(255, Number(rgb[3])),
    }
  }
  return null
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const part = (n: number) => Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, '0')
  return `#${part(r)}${part(g)}${part(b)}`
}

/** Normaliza un color aceptado a #rrggbb; null si no se reconoce. */
export function normalizeColor(input: unknown): string | null {
  const rgb = parseColor(input)
  return rgb ? rgbToHex(rgb) : null
}

function linearize(channel: number): number {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** Luminancia relativa WCAG (0..1). */
export function relativeLuminance(color: string | Rgb): number {
  const rgb = typeof color === 'string' ? parseColor(color) : color
  if (!rgb) return 0
  return 0.2126 * linearize(rgb.r) + 0.7152 * linearize(rgb.g) + 0.0722 * linearize(rgb.b)
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

export interface Hsl {
  h: number
  s: number
  l: number
}

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
  else if (max === gn) h = ((bn - rn) / d + 2) * 60
  else h = ((rn - gn) / d + 4) * 60
  return { h, s, l }
}

export function hslToRgb({ h, s, l }: Hsl): Rgb {
  const hue = ((h % 360) + 360) % 360
  const sat = Math.min(1, Math.max(0, s))
  const lig = Math.min(1, Math.max(0, l))
  const c = (1 - Math.abs(2 * lig - 1)) * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = lig - c / 2
  let rn = 0
  let gn = 0
  let bn = 0
  if (hue < 60) { rn = c; gn = x }
  else if (hue < 120) { rn = x; gn = c }
  else if (hue < 180) { gn = c; bn = x }
  else if (hue < 240) { gn = x; bn = c }
  else if (hue < 300) { rn = x; bn = c }
  else { rn = c; bn = x }
  return { r: (rn + m) * 255, g: (gn + m) * 255, b: (bn + m) * 255 }
}

/** Mueve la luminancia HSL al objetivo conservando tono y saturación. */
export function shiftLightness(color: string, targetL: number): string {
  const rgb = parseColor(color)
  if (!rgb) return color
  const hsl = rgbToHsl(rgb)
  return rgbToHex(hslToRgb({ ...hsl, l: Math.min(1, Math.max(0, targetL)) }))
}

export function getLightness(color: string): number {
  const rgb = parseColor(color)
  return rgb ? rgbToHsl(rgb).l : 0
}

/**
 * Ajusta `fg` hasta alcanzar `target` de contraste contra `bg` moviendo su
 * luminancia en la dirección que más contraste puede dar (hacia negro si
 * contrastar con blanco-negro rinde más, hacia blanco en caso contrario),
 * con búsqueda binaria acotada (24 pasos). Determinista.
 */
export function ensureContrast(fg: string, bg: string, target: number): string {
  const fgRgb = parseColor(fg)
  const norm = fgRgb ? rgbToHex(fgRgb) : null
  if (!norm || !parseColor(bg)) return fg
  if (contrastRatio(norm, bg) >= target) return norm

  const bgNorm = rgbToHex(parseColor(bg)!)
  const lighten = contrastRatio('#ffffff', bgNorm) >= contrastRatio('#000000', bgNorm)
  const hsl = rgbToHsl(fgRgb!)
  const extreme = lighten ? 1 : 0
  if (contrastRatio(rgbToHex(hslToRgb({ ...hsl, l: extreme })), bgNorm) < target) {
    return rgbToHex(hslToRgb({ ...hsl, l: extreme }))
  }
  let lo = hsl.l
  let hi = extreme
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    const candidate = rgbToHex(hslToRgb({ ...hsl, l: mid }))
    if (contrastRatio(candidate, bgNorm) >= target) hi = mid
    else lo = mid
  }
  return rgbToHex(hslToRgb({ ...hsl, l: hi }))
}

/** Mezcla lineal entre dos colores (t=0 ⇒ a, t=1 ⇒ b). */
export function mixColors(a: string, b: string, t: number): string {
  const ca = parseColor(a)
  const cb = parseColor(b)
  if (!ca || !cb) return a
  const k = Math.min(1, Math.max(0, t))
  return rgbToHex({
    r: ca.r + (cb.r - ca.r) * k,
    g: ca.g + (cb.g - ca.g) * k,
    b: ca.b + (cb.b - ca.b) * k,
  })
}
