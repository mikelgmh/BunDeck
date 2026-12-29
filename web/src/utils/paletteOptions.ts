/**
 * paletteOptions — muestras de color de las paletas para rejillas de
 * selección (Ajustes y paso look-lite del wizard, W1). Los datos viven aquí
 * una sola vez (extraídos de la lista que tenía SettingsDialog): built-ins
 * desde `BUILTIN_PALETTES` (utils/appearance) y la custom si existe.
 * Las etiquetas i18n las pone cada componente.
 */
import { BUILTIN_PALETTES, type CustomPalette } from './appearance'

export type PaletteOptionId = 'auto' | 'grafito' | 'papel' | 'medianoche' | 'bosque' | 'arena' | 'custom'

export interface PaletteOption {
  id: PaletteOptionId
  /** Cuatro muestras: fondo, superficie, línea/texto, acento (orden de la UI previa). */
  colors: string[]
}

const BUILTIN_ORDER: Array<Exclude<PaletteOptionId, 'auto' | 'custom'>> = [
  'grafito', 'papel', 'medianoche', 'bosque', 'arena',
]

export function paletteSwatchOptions(custom: CustomPalette | null): PaletteOption[] {
  const options: PaletteOption[] = [
    // `auto` no tiene tokens propios: sus muestras históricas en Ajustes.
    { id: 'auto', colors: ['#121315', '#f3f3f1', '#e0a84a', '#2d5be3'] },
    ...BUILTIN_ORDER.map((id) => {
      const t = BUILTIN_PALETTES[id].tokens
      return { id, colors: [t.bg, t.sf, t.ln, t.ac] }
    }),
  ]
  if (custom) {
    options.push({
      id: 'custom',
      colors: [custom.bg, custom.tile, custom.text, custom.accent],
    })
  }
  return options
}
