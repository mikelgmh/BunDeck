import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { GridStack } from 'gridstack'
import StageBoard from '../components/bundeck/StageBoard.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {}
  })
}))

vi.mock('gridstack', () => ({
  GridStack: {
    init: vi.fn(() => ({
      on: vi.fn(),
      destroy: vi.fn(),
      setStatic: vi.fn(),
      makeWidget: vi.fn(),
      compact: vi.fn(),
      column: vi.fn(),
      updateOptions: vi.fn(),
      getCellFromPixel: vi.fn(() => ({ x: 3, y: 2 })),
    })),
  },
}))

const buttons = [
  { id: 'a', page_id: 'p', position: 0, x: 0, y: 0, w: 2, h: 1, data: { label: 'A', actions: [] } },
  { id: 'b', page_id: 'p', position: 1, x: 2, y: 0, w: 1, h: 1, data: { label: 'B', actions: [] } }
] as any

const baseProps = {
  gridCols: 5,
  gridRows: 3,
  keySize: 76,
  selectedButton: null,
  executingButtons: [],
  buttonConfig: {},
  getButton: (pos: number) => buttons.find((b: any) => b.position === pos),
  allButtons: buttons,
  getButtonData: (pos: number) => buttons.find((b: any) => b.position === pos)?.data ?? null,
  displayData: () => null,
  mode: 'edit',
  labelMode: 'a',
  currentPages: [],
  currentPage: { id: 'p', name: 'P', data: {} },
  navTrail: [],
  profileName: '',
  busy: false
} as any

describe('StageBoard GridStack por página', () => {
  it('modo classic usa swapy y oculta gridstack', () => {
    const wrapper = mount(StageBoard, { props: { ...baseProps, layoutMode: 'classic' } })
    expect(wrapper.find('[data-cy=bd-gs-plate]').exists()).toBe(false)
    expect(wrapper.find('[data-cy=bd-layout-gridstack]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('resuelve la apariencia una sola vez por posición y reutiliza el resultado en el render', async () => {
    const displayData = vi.fn((position: number) => ({ label: `Key ${position}` }))
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, displayData, layoutMode: 'classic' }
    })

    expect(displayData).toHaveBeenCalledTimes(buttons.length)
    await wrapper.setProps({ selectedButton: 0 })
    expect(displayData).toHaveBeenCalledTimes(buttons.length)
    wrapper.unmount()
  })

  it('modo gridstack pinta las mismas teclas con span (1×1 por defecto)', async () => {
    const wrapper = mount(StageBoard, { props: { ...baseProps, layoutMode: 'gridstack' } })
    const plate = wrapper.find('[data-cy=bd-gs-plate]')
    expect(plate.exists()).toBe(true)
    const keys = wrapper.findAll('[data-cy=bd-gs-plate] [data-cy=bd-key]')
    expect(keys.length).toBe(2)
    // The first one spans 2 columns: same button, same interface.
    const first = plate.find('.grid-stack-item')
    expect(first.attributes('gs-w')).toBe('2')
    // No "+" grid per cell: no overlap with widgets.
    expect(wrapper.findAll('[data-cy=bd-gs-empty-key]').length).toBe(0)
    wrapper.unmount()
  })

  it('muestra un solo botón Añadir en la barra, también cuando la página está vacía', async () => {
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        allButtons: [],
        getButton: () => undefined,
        getButtonData: () => null,
        layoutMode: 'gridstack'
      }
    })
    expect(wrapper.find('[data-cy=bd-gs-empty-state]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('bd.gsEmpty')
    // Single white button in the central bar; no duplicate message nor button.
    expect(wrapper.find('[data-cy=bd-gs-add-tool]').exists()).toBe(true)
    expect(wrapper.find('[data-cy=bd-gs-empty-add]').exists()).toBe(false)
    await wrapper.find('[data-cy=bd-gs-add-tool]').trigger('click')
    expect(wrapper.emitted('gs-add')).toHaveLength(1)
    wrapper.unmount()
  })

  it('soltar una acción en el espacio vacío emite la celda y el tipo de acción', async () => {
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        allButtons: [],
        getButton: () => undefined,
        getButtonData: () => null,
        layoutMode: 'gridstack'
      }
    })
    await vi.waitFor(() => expect(GridStack.init).toHaveBeenCalled())
    await nextTick()
    const getData = vi.fn(() => JSON.stringify({ type: 'utility.delay', name: 'Delay' }))
    await wrapper.find('[data-cy=bd-gs-plate]').trigger('drop', {
      clientX: 180,
      clientY: 140,
      dataTransfer: { getData, types: ['application/json'] }
    })
    expect(wrapper.emitted('action-drop-empty')).toEqual([[3, 2, 'utility.delay']])
    wrapper.unmount()
  })

  it('no muestra el botón Añadir en modo uso', () => {
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, allButtons: [], layoutMode: 'gridstack', mode: 'use' }
    })
    expect(wrapper.find('[data-cy=bd-gs-add-tool]').exists()).toBe(false)
    expect(wrapper.find('[data-cy=bd-gs-empty-state]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('deshabilita Añadir tecla mientras hay una operación de página en curso', async () => {
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, allButtons: [], layoutMode: 'gridstack', busy: false }
    })
    const btn = () => wrapper.find('[data-cy=bd-gs-add-tool]')
    expect(btn().exists()).toBe(true)
    expect(btn().attributes('disabled')).toBeUndefined()
    // With no pageBusy the click reaches the parent (no silent-skip).
    await btn().trigger('click')
    expect(wrapper.emitted('gs-add')).toHaveLength(1)
    // With pageBusy the button disables: the user sees why it does not act.
    await wrapper.setProps({ busy: true })
    expect(btn().attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('conserva una celda cuadrada y placa desplazable como el HTML de referencia', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/bundeck.css'), 'utf8')
    const component = readFileSync(resolve(process.cwd(), 'src/components/bundeck/StageBoard.vue'), 'utf8')
    expect(css).toMatch(/\.bd-gs-viewport\s*\{[^}]*overflow-x:\s*auto/s)
    expect(css).toContain('width: calc(var(--bd-c, 5) * var(--bd-gs-unit, calc(var(--bd-ks) + 12px)) + 48px)')
    expect(css).toContain('background-size: var(--bd-gs-unit, calc(var(--bd-ks) + 12px))')
    expect(css).not.toContain('background-size: 104px')
    // Unit = key + 12; a 6px margin per side leaves a 1×1 key the same size.
    expect(component).toMatch(/const GS_GUTTER = 12/)
    expect(component).toMatch(/const GS_MARGIN = 6/)
    expect(component).toMatch(/cellHeight:\s*gsCellSize\.value/)
  })

  it('mantiene visibles widgets cuya geometría excede el ancho actual', () => {
    const oversized = {
      id: 'c',
      page_id: 'p',
      position: 2,
      x: 7,
      y: 1,
      w: 2,
      h: 1,
      data: { label: 'C', actions: [] }
    }
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, allButtons: [...buttons, oversized], layoutMode: 'gridstack' }
    })
    const item = wrapper.find('[gs-id="c"]')
    expect(item.exists()).toBe(true)
    expect(item.attributes('gs-x')).toBe('3')
    expect(item.attributes('gs-w')).toBe('2')
    wrapper.unmount()
  })

  it('toggle emite layout-mode-change', async () => {
    const wrapper = mount(StageBoard, { props: { ...baseProps, layoutMode: 'classic' } })
    await wrapper.find('[data-cy=bd-layout-gridstack]').trigger('click')
    expect(wrapper.emitted('layout-mode-change')).toEqual([['gridstack']])
    wrapper.unmount()
  })

  it('no muestra ningún aviso de hardware en modo libre', () => {
    const plain = mount(StageBoard, { props: { ...baseProps, layoutMode: 'gridstack' } })
    expect(plain.find('[data-cy=bd-gs-hw-warn]').exists()).toBe(false)
    plain.unmount()
  })

  it('inicializa libre en 5×3 con celdas cuadradas y sin juntar widgets', async () => {
    const mockedInit = vi.mocked(GridStack.init)
    mockedInit.mockClear()
    const wrapper = mount(StageBoard, { props: { ...baseProps, layoutMode: 'gridstack' } })
    await nextTick()
    await vi.waitFor(() => {
      expect(mockedInit).toHaveBeenCalled()
    })
    const opts = mockedInit.mock.calls[0]?.[0] as any
    expect(opts.float).toBe(true)
    expect(opts.column).toBe(5)
    expect(opts.minRow).toBe(3)
    expect(opts.cellHeight).toBe(88)
    expect(opts.margin).toBe(6)
    // 88px unit - 6px margin per side = 76px, equal to the key size.
    expect(opts.cellHeight - opts.margin * 2).toBe(76)
    // No compaction with gravity: widgets stay where they are.
    const instance = mockedInit.mock.results[0]?.value as any
    expect(instance?.compact ?? null).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('toda la tecla es el agarre: sin asa dedicada ni icono grip', async () => {
    // In edit mode the widget moves grabbed from any point of the
    // button (handle '.bd-key', like fixed mode): no more icon
    // lucide-grip-vertical on hover.
    const mockedInit = vi.mocked(GridStack.init)
    mockedInit.mockClear()
    const wrapper = mount(StageBoard, { props: { ...baseProps, layoutMode: 'gridstack' } })
    await vi.waitFor(() => {
      expect(mockedInit).toHaveBeenCalled()
    })
    const opts = mockedInit.mock.calls[0]?.[0] as any
    expect(opts.draggable?.handle).toBe('.bd-key')
    expect(wrapper.find('[data-cy=bd-gs-drag-handle]').exists()).toBe(false)
    expect(wrapper.find('.bd-gs-drag-handle').exists()).toBe(false)
    const component = readFileSync(resolve(process.cwd(), 'src/components/bundeck/StageBoard.vue'), 'utf8')
    expect(component).not.toContain('bd-gs-drag-handle')
    expect(component).not.toContain('GripVertical')
    wrapper.unmount()
  })

  it('el tirador SE es un cuadrado redondeado con icono lucide', () => {
    // GridStack's ugly default handle is dressed with the lucide icon
    // `move-diagonal-2` inside a square; its bottom-right corner
    // follows the button's border-radius so as not to clash.
    const css = readFileSync(resolve(process.cwd(), 'src/styles/bundeck.css'), 'utf8')
    const se = css.match(/\.bundeck\s+\.grid-stack-item\s*>\s*\.ui-resizable-se\s*\{[^}]*\}/s)?.[0] ?? ''
    expect(se).not.toBe('')
    expect(se).toContain('border-radius: 8px 8px var(--bd-rk) 8px')
    // lucide icon `move-diagonal-2` (exact lucide-vue-next paths)
    // as the square's background.
    expect(se).toContain('M19 13v6h-6')
    expect(se).toContain('m5 5 14 14')
    expect(se).toContain('transform: none')
  })

  it('conserva widgets en esquinas opuestas sin juntarlos', () => {
    const corners = [
      { id: 'nw', page_id: 'p', position: 0, x: 0, y: 0, w: 1, h: 1, data: { label: 'NW', actions: [] } },
      { id: 'se', page_id: 'p', position: 14, x: 4, y: 2, w: 1, h: 1, data: { label: 'SE', actions: [] } }
    ] as any
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        allButtons: corners,
        getButton: (pos: number) => corners.find((b: any) => b.position === pos),
        getButtonData: (pos: number) => corners.find((b: any) => b.position === pos)?.data ?? null,
        layoutMode: 'gridstack'
      }
    })
    const nw = wrapper.find('[gs-id="nw"]')
    const se = wrapper.find('[gs-id="se"]')
    expect(nw.exists()).toBe(true)
    expect(se.exists()).toBe(true)
    expect(nw.attributes('gs-x')).toBe('0')
    expect(nw.attributes('gs-y')).toBe('0')
    expect(se.attributes('gs-x')).toBe('4')
    expect(se.attributes('gs-y')).toBe('2')
    wrapper.unmount()
  })

  it('la retícula de puntitos tiene fase estable (no se desplaza al crecer la placa)', () => {
    // Regression: with `background-position: center` the dots' phase
    // depended on the total height (offset = (H-88)/2 mod 88), so when
    // moving/resizing widgets the dots "jumped" half a cell and the
    // grid looked misaligned against the keys. With a fixed origin the
    // lattice always matches GridStack's step (88px unit).
    const css = readFileSync(resolve(process.cwd(), 'src/styles/bundeck.css'), 'utf8')
    const bdGs = css.match(/\.bundeck\s+\.bd-gs\s*\{[^}]*\}/s)?.[0] ?? ''
    expect(bdGs).toContain('background-position: left top')
    expect(bdGs).not.toContain('background-position: center')
  })

  it('en kiosco la unidad libre es cuadrada (fit): puntitos unit×unit sin scroll interno', () => {
    // Before, the kiosk board was fluid (100%) with a fixed cellHeight: cells
    // were not square and the dots distributed the width with
    // `calc(100%/cols)`. Now updateKioskGsFit fits unit=min(width,height)
    // and propagates it to gs.cellHeight: square cells, unit×unit dots and
    // no internal scroll (the scroll is absorbed by .bd-floor).
    const css = readFileSync(resolve(process.cwd(), 'src/styles/bundeck.css'), 'utf8')
    expect(css).toContain('.bundeck.bd-kiosk .bd-gs')
    const kioskGs = css.match(/\.bundeck\.bd-kiosk\s+\.bd-gs\s*\{[^}]*\}/s)?.[0] ?? ''
    expect(kioskGs).toContain('background-size: var(--bd-gs-unit, calc(var(--bd-ks) + 12px)) var(--bd-gs-unit, calc(var(--bd-ks) + 12px))')
    expect(kioskGs).not.toContain('calc(100% / var(--bd-c')
    const kioskViewport = css.match(/\.bundeck\.bd-kiosk\s+\.bd-gs-viewport\s*\{[^}]*\}/s)?.[0] ?? ''
    expect(kioskViewport).toContain('overflow: visible')
    const kioskWrap = css.match(/\.bundeck\.bd-kiosk\s+\.bd-gs-wrap\s*\{[^}]*\}/s)?.[0] ?? ''
    expect(kioskWrap).toContain('var(--bd-gs-unit')
  })

  it('persiste geometría solo al soltar el gesto, nunca al montar (sin "change")', async () => {
    // Regression: persisting GridStack's 'change' event rewrote the
    // stored geometry on every visit (init/makeWidget/column emit
    // 'change' when adopting and resolving inherited collisions: widgets
    // teleported by the clamp, "resolved" overlaps, ghost nodes
    // `<id>_1` with 500 PUTs). Only dragstop/resizestop persist.
    const mockedInit = vi.mocked(GridStack.init)
    mockedInit.mockClear()
    const wrapper = mount(StageBoard, { props: { ...baseProps, layoutMode: 'gridstack' } })
    await vi.waitFor(() => {
      expect(mockedInit).toHaveBeenCalled()
    })
    const instance = mockedInit.mock.results[0]?.value as any
    const wired = (instance.on.mock.calls as any[]).map((c) => c[0])
    expect(wired).toContain('dragstop')
    expect(wired).toContain('resizestop')
    expect(wired).not.toContain('change')
    // And on drop it emits layout-change with the gesture's final geometry.
    const dragstop = (instance.on.mock.calls as any[]).find((c) => c[0] === 'dragstop')?.[1]
    const el = document.createElement('div')
    el.setAttribute('gs-id', 'a')
    ;(el as any).gridstackNode = { id: 'a', x: 3, y: 1, w: 2, h: 2 }
    dragstop(null, el)
    await vi.waitFor(() => {
      expect(wrapper.emitted('layout-change')).toBeTruthy()
    })
    expect(wrapper.emitted('layout-change')?.[0]).toEqual([[{ id: 'a', x: 3, y: 1, w: 2, h: 2 }]])
    wrapper.unmount()
  })
})
