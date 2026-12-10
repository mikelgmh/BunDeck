import { describe, it, expect } from 'vitest'
import { MDI_ICON_LIST, isMdiIconName, mdiIcon, ensureFullMdiCatalog } from '../composables/useMdiIcons'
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
    // Nombre bien formado pero inexistente (ni siquiera en MDI completo):
    // pendiente que se autocorrige si aparece, vacío si no (nunca null,
    // para no parpadear mientras carga el chunk diferido).
    expect(mdiIcon('mdi:noexiste')).toBeTruthy()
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
    // Desconocido: pendiente autocorregible (vacío al pintar, no null).
    expect(dynamicIcon('mdi:noexiste')).toBeTruthy()
  })
})

describe('catálogo MDI completo (chunk diferido)', () => {
  it('carga miles de iconos con led-strip y domótica', async () => {
    const all = await ensureFullMdiCatalog()
    expect(all.length).toBeGreaterThan(7000)
    const names = all.map((m) => m.name)
    for (const expected of [
      'mdi:led-strip',
      'mdi:led-strip-variant',
      'mdi:wall-sconce',
      'mdi:track-light',
      'mdi:spotlight',
      'mdi:floor-lamp-dual',
      'mdi:desk-lamp',
      'mdi:chandelier',
      'mdi:lamps',
      'mdi:garage-open',
      'mdi:home-lightbulb',
    ]) {
      expect(names).toContain(expected)
    }
  })

  it('los curados conservan su título en español dentro del completo', async () => {
    const all = await ensureFullMdiCatalog()
    const byName = new Map(all.map((m) => [m.name, m]))
    expect(byName.get('mdi:lamp')?.title).toBe('Lámpara')
    expect(byName.get('mdi:led-strip')?.title).toBe('Tira LED')
    expect(new Set(all.map((m) => m.name)).size).toBe(all.length)
  })

  it('todo el catálogo tiene nombre, título y ruta válidos', async () => {
    const all = await ensureFullMdiCatalog()
    for (const m of all) {
      expect(m.name).toMatch(/^mdi:[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(m.title.length).toBeGreaterThan(0)
      expect(m.path).toMatch(/^[Mm]/)
      // MDI trae glifos mínimos legítimos de 10 caracteres.
      expect(m.path.length).toBeGreaterThanOrEqual(10)
    }
  })

  it('resuelve iconos fuera del curado tras cargar', async () => {
    await ensureFullMdiCatalog()
    expect(isMdiIconName('mdi:led-strip')).toBe(true)
    expect(isMdiIconName('mdi:noexiste')).toBe(false)
    expect(mdiIcon('mdi:led-strip')).toBeTruthy()
    expect(mdiIcon('mdi:wall-sconce-round')).toBeTruthy()
    clearDynamicIconCache()
    expect(dynamicIcon('mdi:led-strip')).toBeTruthy()
  })

  it('los curados siguen resolviendo al instante', () => {
    expect(mdiIcon('mdi:home-assistant')).toBeTruthy()
    expect(isMdiIconName('mdi:home-assistant')).toBe(true)
  })

  it('el pendiente pinta el glifo al llegar el chunk diferido', async () => {
    vi.resetModules()
    const fresh = await import('../composables/useMdiIcons')
    const { mount, flushPromises } = await import('@vue/test-utils')
    const comp = fresh.mdiIcon('mdi:led-strip')
    expect(comp).toBeTruthy()
    const wrapper = mount(comp as any)
    await flushPromises()
    await fresh.ensureFullMdiCatalog()
    await flushPromises()
    const d = wrapper.find('path').attributes('d') ?? ''
    expect(d.length).toBeGreaterThan(10)
    expect(fresh.isMdiIconName('mdi:led-strip')).toBe(true)
    wrapper.unmount()
  })
})
