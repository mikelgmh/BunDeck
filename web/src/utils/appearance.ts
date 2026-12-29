/**
 * appearance — palettes built-in, derivación de variante contraria y
 * resolución de modo claro/oscuro (Fase 3, 3.1/3.5). Todo puro y testeable
 * (Date y sistema inyectados); el estado/sync vive en useBunDeckUi.
 *
 * Semántica previa (ver useBunDeckUi): palettes
 * auto/grafito/papel/medianoche/bosque/arena; `auto` resolvía a papel
 * (claro) o grafito (oscuro) según el sistema (en remotos, el del host).
 * Cada palette built-in tiene hoy UN lado: papel/arena ya son claros
 * (color-scheme: light en CSS) y grafito/medianoche/bosque oscuros.
 * La variante contraria se DERIVA ajustando luminancias HSL de sus tokens
 * conservando tono/saturación (identidad/acento) y pasando SIEMPRE por
 * ensureContrast: texto/fondo y texto/superficie ≥7:1, atenuado y acento
 * sobre fondo ≥4.5:1. Las superficies de teclas/paneles (p1/p2/k1/k2/kt)
 * quedan intactas en ambas variantes, igual que hoy papel/arena mantienen
 * sus teclas oscuras sobre fondo claro.
 */
import { ensureContrast, getLightness, mixColors, shiftLightness } from './contrast'

export type BdColorMode = 'auto' | 'dark' | 'light' | 'hours' | 'system'
export type PaletteVariant = 'dark' | 'light'

export interface AppearanceTokens {
  bg: string
  sf: string
  ln: string
  ink: string
  mu: string
  ac: string
}

export interface BuiltinPalette {
  variant: PaletteVariant
  tokens: AppearanceTokens
}

/** Tokens copiados EXACTOS de web/src/styles/bundeck.css (base + bloques). */
export const BUILTIN_PALETTES: Record<'grafito' | 'papel' | 'medianoche' | 'bosque' | 'arena', BuiltinPalette> = {
  grafito: {
    variant: 'dark',
    tokens: { bg: '#121315', sf: '#1a1c1f', ln: '#2a2d31', ink: '#e8e9eb', mu: '#8c9096', ac: '#e0a84a' },
  },
  papel: {
    variant: 'light',
    tokens: { bg: '#f3f3f1', sf: '#fbfbfa', ln: '#dededa', ink: '#1b1c1e', mu: '#6b6e73', ac: '#2d5be3' },
  },
  medianoche: {
    variant: 'dark',
    tokens: { bg: '#0d131f', sf: '#141c2c', ln: '#24304a', ink: '#e5eaf4', mu: '#8794ae', ac: '#5ea2ff' },
  },
  bosque: {
    variant: 'dark',
    tokens: { bg: '#0f140f', sf: '#161d16', ln: '#27332a', ink: '#e4eae1', mu: '#899886', ac: '#a3d16b' },
  },
  arena: {
    variant: 'light',
    tokens: { bg: '#f0ebe2', sf: '#f8f5ee', ln: '#dbd4c6', ink: '#25221d', mu: '#797263', ac: '#5b7b38' },
  },
}

export function nativeVariantOfPalette(
  palette: string,
  customVariant?: PaletteVariant | null,
): PaletteVariant {
  if (palette === 'custom') return customVariant ?? 'dark'
  return BUILTIN_PALETTES[palette as keyof typeof BUILTIN_PALETTES]?.variant ?? 'dark'
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function isValidTimeHHMM(v: unknown): v is string {
  return typeof v === 'string' && TIME_RE.test(v)
}

function timeToMinutes(v: string, fallback: number): number {
  const m = TIME_RE.exec(v)
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback
}

/**
 * ¿Es de día (claro) a la hora `now` dentro de [from, to)?
 * - from < to: normal. - from > to: cruza medianoche.
 * - from === to: NUNCA claro (ventana vacía; documentado en la UI).
 * Hora inválida: cae a la ventana por defecto 08:00–20:00.
 */
export function isLightAtHour(now: Date, from: string, to: string): boolean {
  const f = timeToMinutes(from, 8 * 60)
  const t = timeToMinutes(to, 20 * 60)
  if (f === t) return false
  const cur = now.getHours() * 60 + now.getMinutes()
  return f < t ? cur >= f && cur < t : cur >= f || cur < t
}

export interface ResolveVariantInput {
  mode: BdColorMode
  from: string
  to: string
  now: Date
  systemLight: boolean
  /** Variante nativa de la paleta resuelta (para mode=auto). */
  nativeVariant: PaletteVariant
}

/**
 * Resolución de variante por modo:
 * - auto: comportamiento histórico exacto (la variante nativa de la
 *   paleta resuelta; `auto` de paleta ya resolvió papel/grafito fuera).
 * - dark/light: fijos. - system: prefers-color-scheme LOCAL del cliente.
 * - hours: ventana horaria local [from,to) con cruce de medianoche.
 */
export function resolveColorVariant(input: ResolveVariantInput): PaletteVariant {
  switch (input.mode) {
    case 'dark':
      return 'dark'
    case 'light':
      return 'light'
    case 'system':
      return input.systemLight ? 'light' : 'dark'
    case 'hours':
      return isLightAtHour(input.now, input.from, input.to) ? 'light' : 'dark'
    case 'auto':
    default:
      return input.nativeVariant
  }
}

/**
 * Deriva la variante contraria de unos tokens: luminancias objetivo por
 * rol conservando tono/saturación, y corrección de contraste obligatoria
 * (texto ≥7 contra fondo y superficie; atenuado/acento ≥4.5 contra fondo).
 */
export function deriveVariantTokens(
  tokens: AppearanceTokens,
  fromVariant: PaletteVariant,
  toVariant: PaletteVariant,
): AppearanceTokens {
  if (fromVariant === toVariant) return { ...tokens }
  const light = toVariant === 'light'
  const bg = shiftLightness(tokens.bg, light ? 0.93 : 0.1)
  const sf = shiftLightness(tokens.sf, light ? 0.97 : 0.15)
  const ln = shiftLightness(tokens.ln, light ? 0.86 : 0.24)
  let ink = shiftLightness(tokens.ink, light ? 0.1 : 0.92)
  for (let i = 0; i < 3; i++) {
    ink = ensureContrast(ink, bg, 7)
    ink = ensureContrast(ink, sf, 7)
  }
  let mu = shiftLightness(tokens.mu, light ? 0.45 : 0.65)
  mu = ensureContrast(mu, bg, 4.5)
  const ac = ensureContrast(tokens.ac, bg, 4.5)
  return { bg, sf, ln, ink, mu, ac }
}

export interface CustomPaletteDraft {
  accent: string
  bg: string
  tile: string
  text: string
  radius: number
}

export interface CustomPalette extends CustomPaletteDraft {
  /** Variante para la que se guardaron los valores (su "lado natal"). */
  variant: PaletteVariant
}

/**
 * Corrección al guardar la custom (3.2): pares reales corregidos —
 * texto/fondo ≥7, texto/tile(=superficie) ≥7, acento/fondo ≥4.5. El par
 * fondo/tile NO se fuerza a 4.5 (son superficies adyacentes que deben
 * distinguirse por el borde, no por contraste de texto).
 */
export function correctCustomPalette(draft: CustomPaletteDraft): CustomPaletteDraft {
  let text = ensureContrast(draft.text, draft.bg, 7)
  text = ensureContrast(text, draft.tile, 7)
  return {
    accent: ensureContrast(draft.accent, draft.bg, 4.5),
    bg: draft.bg,
    tile: draft.tile,
    text,
    radius: draft.radius,
  }
}

/** Tokens de apariencia desde una custom ALMACENADA (ya corregida al guardar). */
export function customPaletteToTokens(custom: CustomPalette): AppearanceTokens {
  const ln = shiftLightness(
    custom.tile,
    Math.min(0.95, Math.max(0.05, getLightness(custom.tile) + (custom.variant === 'light' ? -0.1 : 0.1))),
  )
  const mu = ensureContrast(mixColors(custom.text, custom.bg, 0.35), custom.bg, 4.5)
  return { bg: custom.bg, sf: custom.tile, ln, ink: custom.text, mu, ac: custom.accent }
}

/** Tokens CSS vars (inline) para una variante derivada/custom. */
export function tokensToCssVars(tokens: AppearanceTokens, variant: PaletteVariant): Record<string, string> {
  return {
    '--bd-bg': tokens.bg,
    '--bd-sf': tokens.sf,
    '--bd-ln': tokens.ln,
    '--bd-ink': tokens.ink,
    '--bd-mu': tokens.mu,
    '--bd-ac': tokens.ac,
    colorScheme: variant,
  }
}
