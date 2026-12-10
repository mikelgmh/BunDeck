import { describe, it, expect } from 'vitest'
import { MDI_ICON_LIST, isMdiIconName, mdiIcon } from '../composables/useMdiIcons'
import { dynamicIcon, clearDynamicIconCache } from '../composables/useDynamicIcon'

// Iconos Material Design Icons (pestaña «Material» del selector): `mdi:<kebab>`.
describe('useMdiIcons (Material)', () => {
  it('el catálogo trae los iconos clave con su slug', () => {
    const names = MDI_ICON_LIST.map((m) => m.name)
    for (const expected of [
      'mdi:home-assistant',
      'mdi:lightbulb',
      'mdi:thermostat',
      'mdi:television',
      'mdi:robot-vacuum',
    ]) {
      expect(names).toContain(expected)
    }
    expect(MDI_ICON_LIST.length).toBeGreaterThan(100)
  })

  it('cada icono tiene título y ruta SVG válida', () => {
    for (const m of MDI_ICON_LIST) {
      expect(m.name).toMatch(/^mdi:[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(m.title.length).toBeGreaterThan(0)
      expect(m.path).toMatch(/^[Mm]/)
      // MDI incluye glifos mínimos legítimos (`minus`, `stop`: 17
      // caracteres). Basta con exigir una ruta no trivial.
      expect(m.path.length).toBeGreaterThan(10)
    }
  })

  it('los nombres son únicos', () => {
    const names = MDI_ICON_LIST.map((m) => m.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('isMdiIconName valida el formato y el catálogo', () => {
    expect(isMdiIconName('mdi:home-assistant')).toBe(true)
    expect(isMdiIconName('mdi:noexiste')).toBe(false)
    expect(isMdiIconName('mdi:Home')).toBe(false)
    expect(isMdiIconName('HomeAssistant')).toBe(false)
    expect(isMdiIconName('si:youtube')).toBe(false)
    expect(isMdiIconName('')).toBe(false)
    expect(isMdiIconName(null)).toBe(false)
  })

  it('mdiIcon devuelve componente para Material y null para el resto', () => {
    expect(mdiIcon('mdi:home-assistant')).toBeTruthy()
    expect(mdiIcon('mdi:home-assistant')).toBe(mdiIcon('mdi:home-assistant'))
    expect(mdiIcon('mdi:noexiste')).toBe(null)
    expect(mdiIcon('si:youtube')).toBe(null)
    expect(mdiIcon('Play')).toBe(null)
  })
})

describe('dynamicIcon con Material', () => {
  it('resuelve `mdi:<kebab>` además de Lucide y Simple Icons', () => {
    clearDynamicIconCache()
    expect(dynamicIcon('mdi:home-assistant')).toBeTruthy()
    expect(dynamicIcon('si:youtube')).toBeTruthy()
    expect(dynamicIcon('Play')).toBeTruthy()
    expect(dynamicIcon('mdi:noexiste')).toBe(null)
  })
})
