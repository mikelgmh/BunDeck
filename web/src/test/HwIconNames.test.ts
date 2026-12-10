import { describe, it, expect } from 'vitest'
import { isHwSafeLucideName } from '../composables/useDynamicIcon'

describe('isHwSafeLucideName (Lucide aptos para HW)', () => {
  it('acepta canónicos que el daemon dibuja', () => {
    for (const n of ['Activity', 'Zap', 'Lightbulb', 'LightbulbOff', 'House', 'Mic', 'Plug']) {
      expect(isHwSafeLucideName(n)).toBe(true)
    }
  })

  it('rechaza alias `Lucide*` duplicados (el canónico está al lado y sí pinta)', () => {
    for (const n of ['LucideActivity', 'LucideZap', 'LucideHouse']) {
      expect(isHwSafeLucideName(n)).toBe(false)
    }
  })

  it('rechaza formatos que no son de la pestaña Iconos', () => {
    for (const n of ['mdi:home-assistant', 'si:youtube', 'play', '', null, undefined, 42]) {
      expect(isHwSafeLucideName(n as any)).toBe(false)
    }
  })
})
