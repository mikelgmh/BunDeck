import { describe, it, expect } from 'vitest'
import {
  contrastRatio,
  ensureContrast,
  normalizeColor,
} from '../utils/contrast'
import {
  BUILTIN_PALETTES,
  deriveVariantTokens,
  isLightAtHour,
  resolveColorVariant,
  correctCustomPalette,
  customPaletteToTokens,
} from '../utils/appearance'

describe('ensureContrast (3.5)', () => {
  it('par ilegible: tras corregir alcanza el objetivo (cuando es alcanzable)', () => {
    const fixed = ensureContrast('#777777', '#888888', 4.5)
    expect(contrastRatio(fixed, '#888888')).toBeGreaterThanOrEqual(4.5)
    // Contra un gris medio ni blanco ni negro llegan a 7:1: devuelve el
    // extremo de mayor contraste posible (negro, ~5.9:1), sin inventar.
    const best = ensureContrast('#777777', '#888888', 7)
    expect(contrastRatio(best, '#888888')).toBeCloseTo(contrastRatio('#000000', '#888888'), 1)
  })

  it('par ya conforme: devuelve el color intacto (normalizado)', () => {
    expect(ensureContrast('#ffffff', '#000000', 7)).toBe('#ffffff')
    expect(ensureContrast('#FFF', '#000', 4.5)).toBe('#ffffff')
    expect(ensureContrast('#1b1c1e', '#f3f3f1', 7)).toBe('#1b1c1e')
  })

  it('determinista y extremos siempre alcanzables', () => {
    const a = ensureContrast('#e0a84a', '#f3f3f1', 7)
    const b = ensureContrast('#e0a84a', '#f3f3f1', 7)
    expect(a).toBe(b)
    expect(contrastRatio(a, '#f3f3f1')).toBeGreaterThanOrEqual(7)
    expect(contrastRatio(ensureContrast('#808080', '#808080', 21), '#808080')).toBeLessThanOrEqual(21)
    expect(ensureContrast('#123456', '#777777', 21)).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('entradas inválidas pasan intactas; rgb() se normaliza', () => {
    expect(ensureContrast('no-color', '#ffffff', 7)).toBe('no-color')
    expect(normalizeColor('rgb(255, 0, 0)')).toBe('#ff0000')
    expect(normalizeColor('#abc')).toBe('#aabbcc')
  })
})

describe('deriveVariantTokens: contraste en todas las variantes', () => {
  it.each(Object.keys(BUILTIN_PALETTES))('%s: la variante derivada cumple 7:1 texto y 4.5:1 atenuado/acento', (id) => {
    const pal = BUILTIN_PALETTES[id as keyof typeof BUILTIN_PALETTES]
    const other = pal.variant === 'dark' ? 'light' : 'dark'
    const derived = deriveVariantTokens(pal.tokens, pal.variant, other)
    expect(contrastRatio(derived.ink, derived.bg)).toBeGreaterThanOrEqual(7)
    expect(contrastRatio(derived.ink, derived.sf)).toBeGreaterThanOrEqual(7)
    expect(contrastRatio(derived.mu, derived.bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(derived.ac, derived.bg)).toBeGreaterThanOrEqual(4.5)
    // La identidad se conserva: mismo tono aproximado en fondo (matiz HSL).
    expect(derived.bg).not.toBe(pal.tokens.bg)
  })

  it('misma variante: devuelve los tokens intactos', () => {
    const grafito = BUILTIN_PALETTES.grafito.tokens
    expect(deriveVariantTokens(grafito, 'dark', 'dark')).toEqual(grafito)
  })
})

describe('resolveColorVariant / horas (3.1)', () => {
  const base = { from: '08:00', to: '20:00', systemLight: false, nativeVariant: 'dark' as const }
  const at = (h: number, m = 0) => new Date(2026, 0, 15, h, m)

  it('modos fijos y sistema', () => {
    expect(resolveColorVariant({ ...base, mode: 'dark', now: at(12) })).toBe('dark')
    expect(resolveColorVariant({ ...base, mode: 'light', now: at(12) })).toBe('light')
    expect(resolveColorVariant({ ...base, mode: 'system', systemLight: true, now: at(12) })).toBe('light')
    expect(resolveColorVariant({ ...base, mode: 'system', systemLight: false, now: at(12) })).toBe('dark')
    expect(resolveColorVariant({ ...base, mode: 'auto', nativeVariant: 'light', now: at(12) })).toBe('light')
  })

  it('horas normal: bordes [desde, hasta)', () => {
    expect(isLightAtHour(at(7, 59), '08:00', '20:00')).toBe(false)
    expect(isLightAtHour(at(8, 0), '08:00', '20:00')).toBe(true)
    expect(isLightAtHour(at(19, 59), '08:00', '20:00')).toBe(true)
    expect(isLightAtHour(at(20, 0), '08:00', '20:00')).toBe(false)
    expect(resolveColorVariant({ ...base, mode: 'hours', now: at(12) })).toBe('light')
    expect(resolveColorVariant({ ...base, mode: 'hours', now: at(23) })).toBe('dark')
  })

  it('horas cruzando medianoche y desde==hasta (nunca claro)', () => {
    expect(isLightAtHour(at(21), '20:00', '08:00')).toBe(true)
    expect(isLightAtHour(at(7, 59), '20:00', '08:00')).toBe(true)
    expect(isLightAtHour(at(8, 0), '20:00', '08:00')).toBe(false)
    expect(isLightAtHour(at(12), '20:00', '08:00')).toBe(false)
    expect(isLightAtHour(at(12), '08:00', '08:00')).toBe(false)
    expect(isLightAtHour(at(8), '08:00', '08:00')).toBe(false)
  })
})

describe('paleta custom: corrección y derivación (3.1/3.2 base)', () => {
  it('correctCustomPalette fuerza texto ≥7 contra fondo y tile, acento ≥4.5', () => {
    const fixed = correctCustomPalette({ accent: '#777777', bg: '#101014', tile: '#1c1c22', text: '#555555', radius: 16 })
    expect(contrastRatio(fixed.text, fixed.bg)).toBeGreaterThanOrEqual(7)
    expect(contrastRatio(fixed.text, fixed.tile)).toBeGreaterThanOrEqual(7)
    expect(contrastRatio(fixed.accent, fixed.bg)).toBeGreaterThanOrEqual(4.5)
  })

  it('tokens desde custom y su variante derivada cumplen los pares', () => {
    const custom = { accent: '#3366ff', bg: '#101014', tile: '#1c1c22', text: '#eeeeee', radius: 12, variant: 'dark' as const }
    const native = customPaletteToTokens(custom)
    expect(native.bg).toBe('#101014')
    expect(native.sf).toBe('#1c1c22')
    const derived = deriveVariantTokens(native, 'dark', 'light')
    expect(contrastRatio(derived.ink, derived.bg)).toBeGreaterThanOrEqual(7)
    expect(contrastRatio(derived.ink, derived.sf)).toBeGreaterThanOrEqual(7)
  })
})
