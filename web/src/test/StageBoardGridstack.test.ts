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
    // La primera ocupa 2 columnas: mismo botón, misma interfaz.
    const first = plate.find('.grid-stack-item')
    expect(first.attributes('gs-w')).toBe('2')
    // Sin rejilla de "+" por celda: no hay solape con widgets.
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
    // Botón blanco único en la barra central; no hay mensaje ni botón duplicado.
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
    // Sin pageBusy el clic llega al padre (nada de silent-skip).
    await btn().trigger('click')
    expect(wrapper.emitted('gs-add')).toHaveLength(1)
    // Con pageBusy el botón se deshabilita: el usuario ve por qué no actúa.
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
    // Unidad = tecla + 12; margen 6 por lado deja una tecla 1×1 del mismo tamaño.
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

  it('toggle ofrece Celdas (emite cells) y Libre lleva el distintivo Avanzado', async () => {
    const wrapper = mount(StageBoard, { props: { ...baseProps, layoutMode: 'classic' } })
    const cellsBtn = wrapper.find('[data-cy=bd-layout-cells]')
    expect(cellsBtn.exists()).toBe(true)
    await cellsBtn.trigger('click')
    expect(wrapper.emitted('layout-mode-change')).toEqual([['cells']])
    const freeBtn = wrapper.find('[data-cy=bd-layout-gridstack]')
    expect(freeBtn.find('.bd-segbadge').exists()).toBe(true)
    wrapper.unmount()
  })

  it('con layoutMode cells el selector marca Celdas y la placa usa GridStack con filas fijas', async () => {
    const wrapper = mount(StageBoard, { props: { ...baseProps, layoutMode: 'cells' } })
    expect(wrapper.find('[data-cy=bd-layout-cells]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-cy=bd-layout-gridstack]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('[data-cy=bd-gs-plate]').exists()).toBe(true)
    const mockedInit = vi.mocked(GridStack.init)
    await vi.waitFor(() => expect(mockedInit).toHaveBeenCalled())
    // maxRow = filas declaradas (3 en baseProps), sin extenderse al crecer.
    const opts = mockedInit.mock.calls[mockedInit.mock.calls.length - 1]?.[0] as any
    expect(opts.maxRow).toBe(3)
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
    // 88px de unidad - margen 6px por cada lado = 76px, igual al key size.
    expect(opts.cellHeight - opts.margin * 2).toBe(76)
    // Sin compactación con gravedad: los widgets se quedan donde están.
    const instance = mockedInit.mock.results[0]?.value as any
    expect(instance?.compact ?? null).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('toda la tecla es el agarre: sin asa dedicada ni icono grip', async () => {
    // En edición el widget se mueve agarrando desde cualquier punto del
    // botón (handle '.bd-key', como el modo fijo): ya no hay icono
    // lucide-grip-vertical al hover.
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
    // El handle feo por defecto de GridStack se viste con el icono lucide
    // `move-diagonal-2` dentro de un cuadrado; su esquina inferior derecha
    // sigue el border-radius del botón para no desentonar.
    const css = readFileSync(resolve(process.cwd(), 'src/styles/bundeck.css'), 'utf8')
    const se = css.match(/\.bundeck\s+\.grid-stack-item\s*>\s*\.ui-resizable-se\s*\{[^}]*\}/s)?.[0] ?? ''
    expect(se).not.toBe('')
    expect(se).toContain('border-radius: 8px 8px var(--bd-rk) 8px')
    // Icono lucide `move-diagonal-2` (paths exactos de lucide-vue-next)
    // como fondo del cuadrado.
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
    // Regresión: con `background-position: center` la fase de los puntitos
    // dependía de la altura total (offset = (H-88)/2 mod 88), así que al
    // mover/redimensionar widgets los puntitos "saltaban" media celda y el
    // grid parecía descuadrado respecto a las teclas. Con origen fijo la
    // retícula coincide siempre con el paso de GridStack (unidad 88px).
    const css = readFileSync(resolve(process.cwd(), 'src/styles/bundeck.css'), 'utf8')
    const bdGs = css.match(/\.bundeck\s+\.bd-gs\s*\{[^}]*\}/s)?.[0] ?? ''
    expect(bdGs).toContain('background-position: left top')
    expect(bdGs).not.toContain('background-position: center')
  })

  it('en kiosco la unidad libre es cuadrada (fit): puntitos unit×unit sin scroll interno', () => {
    // Antes la placa de kiosco era fluida (100%) con cellHeight fijo: las
    // celdas no eran cuadradas y los puntitos repartían el ancho con
    // `calc(100%/cols)`. Ahora updateKioskGsFit encaja unit=min(ancho,alto)
    // y la propaga a gs.cellHeight: celdas cuadradas, puntitos unit×unit y
    // sin scroll interno (el scroll lo absorbe .bd-floor).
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
    // Regresión: persistir el evento 'change' de GridStack reescribía la
    // geometría guardada en cada visita (init/makeWidget/column emiten
    // 'change' al adoptar y resolver colisiones heredadas: widgets
    // teletransportados por el clamp, solapes "resueltos", nodos fantasma
    // `<id>_1` con PUTs 500). Solo dragstop/resizestop persisten.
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
    // Y al soltar emite layout-change con la geometría final del gesto.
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

// --- Layouts por dispositivo en uso (Fase 2, tarea 3) ---
describe('StageBoard: layouts por dispositivo en modo uso', () => {
  const origVisualViewport = (window as any).visualViewport
  const restoreViewport = () => {
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true })
    Object.defineProperty(document.documentElement, 'clientWidth', { value: 1024, configurable: true })
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 768, configurable: true })
    Object.defineProperty(window, 'visualViewport', { value: origVisualViewport, configurable: true })
  }
  const stubViewport = (w: number, h: number) => {
    Object.defineProperty(window, 'innerWidth', { value: w, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: h, configurable: true })
    Object.defineProperty(document.documentElement, 'clientWidth', { value: w, configurable: true })
    Object.defineProperty(document.documentElement, 'clientHeight', { value: h, configurable: true })
    // jsdom trae un visualViewport fijo (1024) que manda sobre clientWidth.
    Object.defineProperty(window, 'visualViewport', {
      value: { width: w, height: h, addEventListener: () => {}, removeEventListener: () => {} },
      configurable: true,
    })
  }

  const pageWith = (layouts: unknown) => ({
    ...baseProps,
    currentPage: { id: 'p', name: 'P', data: { layoutMode: 'gridstack', layouts } },
    layoutMode: 'gridstack',
    mode: 'use',
  })

  it('con layout WxH del viewport simulado, el widget se pinta en la celda del layout', () => {
    restoreViewport()
    const wrapper = mount(StageBoard, {
      props: pageWith({ '1024x768': { cols: 2, rows: 2, at: { a: [1, 1, 1, 1] } } }),
    })
    const itemA = wrapper.find('[data-gs-id="a"]')
    expect(itemA.exists()).toBe(true)
    expect(itemA.attributes('gs-x')).toBe('1')
    expect(itemA.attributes('gs-y')).toBe('1')
    // b no está en at[]: recolocado por la resolución, sigue presente.
    expect(wrapper.find('[data-gs-id="b"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('widget sin sitio en el layout (leftOut) no se renderiza en uso', () => {
    restoreViewport()
    const wrapper = mount(StageBoard, {
      props: pageWith({ '1024x768': { cols: 1, rows: 1, at: { a: [0, 0, 1, 1] } } }),
    })
    expect(wrapper.findAll('[data-cy=bd-gs-plate] .grid-stack-item')).toHaveLength(1)
    expect(wrapper.find('[data-gs-id="b"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('sin layouts: uso pinta la base exactamente como hoy (sin auto-stack)', () => {
    stubViewport(390, 844)
    try {
      const wrapper = mount(StageBoard, { props: pageWith(undefined) })
      const itemA = wrapper.find('[data-gs-id="a"]')
      expect(itemA.attributes('gs-w')).toBe('2')
      expect(itemA.attributes('gs-x')).toBe('0')
      expect(wrapper.find('[data-cy="bd-gs-viewport"]').classes()).not.toContain('bd-gs-view-scroll')
      wrapper.unmount()
    } finally {
      restoreViewport()
    }
  })

  it('con layout scroll+view de teléfono, el viewport recorta con scroll', async () => {
    stubViewport(390, 844)
    try {
      const wrapper = mount(StageBoard, {
        props: {
          ...pageWith({
            phone: { cols: 4, rows: 8, scroll: true, view: 2, at: { a: [0, 0, 2, 1], b: [2, 0, 2, 1] } },
          }),
          screenName: 'Phone',
        },
      })
      await nextTick()
      const vp = wrapper.find('[data-cy="bd-gs-viewport"]')
      expect(vp.exists()).toBe(true)
      expect(vp.classes()).toContain('bd-gs-view-scroll')
      expect(vp.attributes('style') ?? '').toContain('max-height')
      wrapper.unmount()
    } finally {
      restoreViewport()
    }
  })

  it('en edición los layouts no se aplican (manda la base)', () => {
    restoreViewport()
    const wrapper = mount(StageBoard, {
      props: {
        ...pageWith({ '1024x768': { cols: 2, rows: 2, at: { a: [1, 1, 1, 1] } } }),
        mode: 'edit',
      },
    })
    const itemA = wrapper.find('[data-gs-id="a"]')
    expect(itemA.attributes('gs-x')).toBe('0')
    expect(itemA.attributes('gs-w')).toBe('2')
    wrapper.unmount()
  })

  it('los layouts por dispositivo también aplican en una página CELDAS (uso)', () => {
    restoreViewport()
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        layoutMode: 'cells',
        mode: 'use',
        currentPage: {
          id: 'p', name: 'P',
          data: { layoutMode: 'cells', layouts: { '1024x768': { cols: 2, rows: 2, at: { a: [1, 1, 1, 1] } } } },
        },
      },
    })
    const itemA = wrapper.find('[data-gs-id="a"]')
    expect(itemA.attributes('gs-x')).toBe('1')
    expect(itemA.attributes('gs-y')).toBe('1')
    wrapper.unmount()
  })

  it('steppers en celdas: límites 1..24/1..64 (no los de deck)', () => {
    const wide = mount(StageBoard, { props: { ...baseProps, layoutMode: 'cells', gridCols: 9, gridRows: 3 } })
    // 9 columnas superan el máximo clásico (8) pero no el de celdas (24).
    expect((wide.find('[data-d="c1"]').element as HTMLButtonElement).disabled).toBe(false)
    wide.unmount()
    const maxed = mount(StageBoard, { props: { ...baseProps, layoutMode: 'cells', gridCols: 24, gridRows: 64 } })
    expect((maxed.find('[data-d="c1"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((maxed.find('[data-d="r1"]').element as HTMLButtonElement).disabled).toBe(true)
    maxed.unmount()
  })
})

describe('StageBoard: edición de layout por dispositivo (tarea 5)', () => {
  const editPage = {
    id: 'p',
    name: 'P',
    data: {
      layoutMode: 'gridstack',
      layouts: {
        phone: { cols: 4, rows: 8, scroll: true, at: { a: [1, 2, 2, 1] } },
      },
    },
  }
  const editProps = {
    ...baseProps,
    currentPage: editPage,
    currentPages: [editPage],
    layoutMode: 'gridstack',
    mode: 'edit',
    editingLayoutKey: 'phone',
  } as any

  it('el lienzo muestra las placements DEL LAYOUT (con recolocados) y el banner con Salir', async () => {
    const wrapper = mount(StageBoard, { props: editProps })
    const itemA = wrapper.find('[data-gs-id="a"]')
    expect(itemA.attributes('gs-x')).toBe('1')
    expect(itemA.attributes('gs-y')).toBe('2')
    expect(itemA.attributes('gs-w')).toBe('2')
    // b no está en at[]: se recoloca para verlo/moverlo en el editor.
    expect(wrapper.find('[data-gs-id="b"]').exists()).toBe(true)
    const banner = wrapper.find('[data-cy="bd-layout-editing"]')
    expect(banner.exists()).toBe(true)
    await wrapper.find('[data-cy="bd-layout-exit"]').trigger('click')
    expect(wrapper.emitted('layout-edit-exit')).toBeTruthy()
    wrapper.unmount()
  })

  it('menú de página: opciones de layout solo para la página libre actual', async () => {
    const wrapper = mount(StageBoard, { props: { ...editProps, editingLayoutKey: null } })
    await wrapper.find('[data-cy="bd-page-menu-p"]').trigger('click')
    expect(wrapper.find('[data-cy="bd-layout-edit-phone"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-layout-edit-screen"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-layout-delete-phone"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-layout-edit-phone"]').trigger('click')
    expect(wrapper.emitted('layout-edit-start')![0]).toEqual(['phone'])
    wrapper.unmount()
  })

  it('mover en edición emite layout-change igual que la base (el padre decide el destino)', async () => {
    const mockedInit = vi.mocked(GridStack.init)
    mockedInit.mockClear()
    const wrapper = mount(StageBoard, { props: editProps })
    await vi.waitFor(() => expect(mockedInit).toHaveBeenCalled())
    const instance = mockedInit.mock.results[0]?.value as any
    const dragstop = (instance.on.mock.calls as any[]).find((c) => c[0] === 'dragstop')?.[1]
    const el = document.createElement('div')
    el.setAttribute('gs-id', 'a')
    ;(el as any).gridstackNode = { id: 'a', x: 0, y: 5, w: 2, h: 1 }
    dragstop(null, el)
    await vi.waitFor(() => {
      expect(wrapper.emitted('layout-change')).toBeTruthy()
    })
    expect(wrapper.emitted('layout-change')?.[0]).toEqual([[{ id: 'a', x: 0, y: 5, w: 2, h: 1 }]])
    wrapper.unmount()
  })
})
