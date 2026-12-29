import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import NavRail from '../components/bundeck/NavRail.vue'
import StageBoard from '../components/bundeck/StageBoard.vue'
import { resolveNav } from '../utils/navigation'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

vi.mock('../composables/useKeyShare', () => ({
  assetUrl: () => '',
  isAssetRef: () => false,
}))

const profiles = [
  { id: 'default', name: 'Principal' },
  { id: 'work', name: 'Trabajo' },
]
const pages = [
  { id: 'p1', name: 'Inicio' },
  { id: 'p2', name: 'Música' },
  { id: 'p3', name: 'Juegos', disabled: true },
]

function mountRail(nav = resolveNav({ bar: 'show', dots: true })) {
  return mount(NavRail, {
    props: {
      profiles,
      pages,
      selectedProfileId: 'default',
      selectedPageId: 'p2',
      nav,
      showFullscreen: true,
    },
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('NavRail B3 — modo visible', () => {
  it('monta páginas del perfil con la actual marcada y click emite select-page', async () => {
    const w = mountRail()
    const rail = w.find('[data-cy="bd-nav-rail-profile"]')
    expect(w.find('.bd-nav-rail').exists()).toBe(true)
    const current = w.find('[data-cy="bd-nav-rail-page-p2"]')
    expect(current.classes()).toContain('on')
    expect(current.attributes('aria-current')).toBe('page')
    await w.find('[data-cy="bd-nav-rail-page-p1"]').trigger('click')
    expect(w.emitted('select-page')).toEqual([['p1']])
    // Página bloqueada (disabled): el botón va deshabilitado, como en la tira.
    expect(w.find('[data-cy="bd-nav-rail-page-p3"]').attributes('disabled')).toBeDefined()
    void rail
  })

  it('el botón de perfil abre el selector y elegir emite select-profile', async () => {
    const w = mountRail()
    await w.find('[data-cy="bd-nav-rail-profile"]').trigger('click')
    expect(w.find('[data-cy="bd-nav-profiles"]').exists()).toBe(true)
    await w.find('[data-cy="bd-nav-profile-work"]').trigger('click')
    expect(w.emitted('select-profile')).toEqual([['work']])
  })

  it('con pinnedPages el botón de perfil ni se dibuja (gancho, sin pin implementado)', () => {
    const w = mount(NavRail, {
      props: {
        profiles, pages, selectedProfileId: 'default', selectedPageId: 'p2',
        nav: resolveNav({ bar: 'show' }), pinnedPages: true,
      },
    })
    expect(w.find('[data-cy="bd-nav-rail-profile"]').exists()).toBe(false)
  })
})

describe('NavRail B4 — modo sin manos', () => {
  it('swipe: cerrado inicial (inert), el agarre abre con tiro ≥14px y al toque', async () => {
    vi.useFakeTimers()
    const w = mountRail(resolveNav({ bar: 'swipe', side: 'left' }))
    const rail = w.find('.bd-nav-rail')
    expect(rail.classes()).toContain('covered')
    expect(rail.attributes('inert')).toBeDefined()
    expect(w.find('[data-cy="bd-nav-grip"]').exists()).toBe(true)
    // Tiro desde el borde izquierdo hacia dentro.
    const grip = w.find('[data-cy="bd-nav-grip"]')
    await grip.trigger('pointerdown', { clientX: 0, pointerId: 1 })
    await grip.trigger('pointermove', { clientX: 20, pointerId: 1 })
    await flushPromises()
    expect(w.find('.bd-nav-rail').classes()).not.toContain('covered')
    vi.useRealTimers()
  })

  it('swipe: auto-cierre a los 6 s y el temporizador se limpia al cerrar', async () => {
    vi.useFakeTimers()
    const w = mountRail(resolveNav({ bar: 'swipe' }))
    await w.find('[data-cy="bd-nav-grip"]').trigger('click')
    expect(w.find('.bd-nav-rail').classes()).not.toContain('covered')
    await vi.advanceTimersByTimeAsync(6000)
    expect(w.find('.bd-nav-rail').classes()).toContain('covered')
    vi.useRealTimers()
  })

  it('button: pestaña focable que abre la barra', async () => {
    const w = mountRail(resolveNav({ bar: 'button' }))
    const tab = w.find('[data-cy="bd-nav-tab"]')
    expect(tab.exists()).toBe(true)
    await tab.trigger('click')
    expect(w.find('.bd-nav-rail').classes()).not.toContain('covered')
  })

  it('dots: N puntos clicables que cambian de página; con >10 páginas, uno solo', async () => {
    const w = mountRail(resolveNav({ bar: 'show', dots: true }))
    expect(w.findAll('[data-cy^="bd-nav-dot-"]').length).toBe(3)
    await w.find('[data-cy="bd-nav-dot-p1"]').trigger('click')
    expect(w.emitted('select-page')).toEqual([['p1']])

    const many = Array.from({ length: 12 }, (_, i) => ({ id: `pg${i}`, name: `P${i}` }))
    const w2 = mount(NavRail, {
      props: {
        profiles: [], pages: many, selectedProfileId: null, selectedPageId: 'pg4',
        nav: resolveNav({ bar: 'show', dots: true }),
      },
    })
    expect(w2.findAll('[data-cy^="bd-nav-dot-"]').length).toBe(1)
  })
})

const gridPage = { id: 'g1', profile_id: 'p', name: 'Inicio', order_idx: 0, is_folder: 0, data: {} }
const gridPage2 = { id: 'g2', profile_id: 'p', name: 'Otra', order_idx: 1, is_folder: 0, data: {} }
const boardProps = {
  gridCols: 5,
  gridRows: 3,
  selectedButton: null,
  executingButtons: [],
  buttonConfig: {},
  getButton: () => undefined,
  allButtons: [],
  getButtonData: () => null,
  labelMode: 'a',
  currentPages: [gridPage, gridPage2],
  currentPage: gridPage,
  navTrail: [],
  profileName: 'Principal',
  busy: false,
} as any

describe('StageBoard + NavRail B3/B6', () => {
  it('en edición no se monta el rail; en uso sí (y la tira de páginas cede)', () => {
    const edit = mount(StageBoard, { props: { ...boardProps, mode: 'edit', profiles, selectedProfileId: 'default' } })
    expect(edit.find('.bd-nav-rail').exists()).toBe(false)
    expect(edit.find('.bd-pages').exists()).toBe(true)
    edit.unmount()

    const use = mount(StageBoard, { props: { ...boardProps, mode: 'use', profiles, selectedProfileId: 'default' } })
    expect(use.find('.bd-nav-rail').exists()).toBe(true)
    expect(use.find('.bd-pages').exists()).toBe(false)
    use.unmount()
  })

  it('kiosco con rail: grid presente y perfiles/páginas solo en el rail', () => {
    const w = mount(StageBoard, {
      props: { ...boardProps, mode: 'use', kiosk: true, profiles, selectedProfileId: 'default' },
    })
    expect(w.find('[data-cy="bd-kiosk-grid"]').exists()).toBe(true)
    expect(w.find('.bd-nav-rail').exists()).toBe(true)
    expect(w.find('[data-cy="bd-nav-rail-page-g1"]').exists()).toBe(true)
    w.unmount()
  })

  it('swipe lateral en uso cambia de página; gesto corto no; sobre slider no', async () => {
    const w = mount(StageBoard, { props: { ...boardProps, mode: 'use', profiles, selectedProfileId: 'default' } })
    const floor = w.find('.bd-floor').element as HTMLElement
    const down = (x: number, target: Element = floor) =>
      target.dispatchEvent(new MouseEvent('pointerdown', { clientX: x, clientY: 0, bubbles: true, button: 0 }))
    const up = (x: number) =>
      floor.dispatchEvent(new MouseEvent('pointerup', { clientX: x, clientY: 0, bubbles: true, button: 0 }))

    down(200); up(100) // swipe a la izquierda: siguiente página
    await flushPromises()
    expect(w.emitted('page-select')).toEqual([['g2']])

    down(200); up(180) // bajo umbral: nada
    await flushPromises()
    expect(w.emitted('page-select')).toEqual([['g2']])

    const slider = document.createElement('input')
    slider.type = 'range'
    floor.appendChild(slider)
    down(200, slider); up(100) // sobre un slider: el gesto es suyo
    await flushPromises()
    expect(w.emitted('page-select')).toEqual([['g2']])
    w.unmount()
  })

  it('en edición el swipe no interviene', async () => {
    const w = mount(StageBoard, { props: { ...boardProps, mode: 'edit', profiles, selectedProfileId: 'default' } })
    const floor = w.find('.bd-floor').element as HTMLElement
    floor.dispatchEvent(new MouseEvent('pointerdown', { clientX: 200, bubbles: true, button: 0 }))
    floor.dispatchEvent(new MouseEvent('pointerup', { clientX: 100, bubbles: true, button: 0 }))
    await flushPromises()
    expect(w.emitted('page-select')).toBeUndefined()
    w.unmount()
  })
})
