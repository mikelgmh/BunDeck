import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import StageBoard from '../components/bundeck/StageBoard.vue'
import {
  checkPageCompatibility,
  pageLockedBy,
  resolveKeypadSize,
} from '../composables/useDevices'
import { keypadPageKeys } from '../composables/useKeypads'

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

const gridPage = { id: 'g1', profile_id: 'p', name: 'Inicio', order_idx: 0, is_folder: 0, data: {} }
const keypad = {
  id: 'k1', name: 'Numpad', kind: 'keypad', model: null, cols: 4, rows: 5,
  hw_path: null, online: true, source: 'hardware', layout_model: 'generic-17',
  layout_map: { '89': 12 },
}
const lockedPage = {
  id: 'lk', profile_id: 'p', name: 'Numpad', order_idx: 1, is_folder: 0,
  grid_cols: 4, grid_rows: 5, data: { layoutMode: 'gridstack', lockedByDevice: 'k1' },
}

const baseProps = {
  gridCols: 4,
  gridRows: 5,
  selectedButton: null,
  executingButtons: [],
  buttonConfig: {},
  getButton: () => undefined,
  allButtons: [],
  getButtonData: () => null,
  mode: 'edit',
  labelMode: 'a',
  currentPages: [gridPage, lockedPage],
  currentPage: gridPage,
  navTrail: [],
  profileName: 'Principal',
  busy: false,
} as any

describe('StageBoard: add screen para dispositivos sin pantalla', () => {
  it('sin asignación muestra botón add en vez de select', async () => {
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, devices: [keypad], assignments: {} },
    })
    await wrapper.find('[data-cy=bd-devices-btn]').trigger('click')
    expect(wrapper.find('[data-cy=bd-devices-pop]').exists()).toBe(true)
    expect(wrapper.find('[data-cy=bd-device-row-k1]').exists()).toBe(true)
    // Sin pantalla: botón "add screen", sin select "no screen".
    expect(wrapper.find('[data-cy=bd-device-add-k1]').exists()).toBe(true)
    expect(wrapper.find('[data-cy=bd-device-page-k1]').exists()).toBe(false)
    await wrapper.find('[data-cy=bd-device-add-k1]').trigger('click')
    expect(wrapper.emitted('device-add-screen')).toEqual([['k1']])
    wrapper.unmount()
  })

  it('con pantalla asignada conserva el selector', async () => {
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, devices: [keypad], assignments: { k1: 'g1' } },
    })
    await wrapper.find('[data-cy=bd-devices-btn]').trigger('click')
    expect(wrapper.find('[data-cy=bd-device-page-k1]').exists()).toBe(true)
    expect(wrapper.find('[data-cy=bd-device-add-k1]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('panel libre bloqueado: aviso visible y sin drag/resize', async () => {
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        layoutMode: 'gridstack',
        currentPage: lockedPage,
        devices: [keypad],
        assignments: { k1: 'lk' },
      },
    })
    // Aviso de disposición limitada por los ajustes del hardware.
    const note = wrapper.find('[data-cy=bd-locked-note]')
    expect(note.exists()).toBe(true)
    // Sin drag/resize: segmentado de layout, steppers y añadir tecla bloqueados.
    expect((wrapper.find('[data-cy=bd-layout-classic]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('[data-cy=bd-layout-gridstack]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('[data-cy=bd-grid-rows] [data-d=r-1]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('[data-cy=bd-grid-rows] [data-d=r1]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('[data-cy=bd-grid-cols] [data-d=c-1]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('[data-cy=bd-grid-cols] [data-d=c1]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('[data-cy=bd-gs-add-tool]').element as HTMLButtonElement).disabled).toBe(true)
    wrapper.unmount()
  })

  it('página normal en libre: sin aviso de bloqueo y controles vivos', () => {
    const freePage = {
      id: 'fr', profile_id: 'p', name: 'Libre', order_idx: 2, is_folder: 0,
      grid_cols: 4, grid_rows: 5, data: { layoutMode: 'gridstack' },
    }
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        layoutMode: 'gridstack',
        currentPages: [gridPage, freePage],
        currentPage: freePage,
        devices: [keypad],
        assignments: {},
      },
    })
    expect(wrapper.find('[data-cy=bd-locked-note]').exists()).toBe(false)
    expect((wrapper.find('[data-cy=bd-layout-classic]').element as HTMLButtonElement).disabled).toBe(false)
    wrapper.unmount()
  })
})

describe('compatibilidad de páginas bloqueadas (useDevices)', () => {
  const view = (page: any) => ({
    id: page.id, name: page.name, is_folder: 0, parent_id: null,
    grid_cols: page.grid_cols ?? null, grid_rows: page.grid_rows ?? null, data: page.data,
  })
  it('pageLockedBy lee el device también serializado', () => {
    expect(pageLockedBy({ lockedByDevice: 'k1' })).toBe('k1')
    expect(pageLockedBy(JSON.stringify({ layoutMode: 'gridstack', lockedByDevice: 'k1' }))).toBe('k1')
    expect(pageLockedBy({})).toBeNull()
    expect(pageLockedBy(null)).toBeNull()
  })
  it('keypad acepta la libre bloqueada a él con su tamaño', () => {
    expect(checkPageCompatibility(view(lockedPage), keypad as any).ok).toBe(true)
  })
  it('keypad rechaza la libre bloqueada a otro device', () => {
    const other = { ...keypad, id: 'k2' }
    expect(checkPageCompatibility(view(lockedPage), other as any).ok).toBe(false)
  })
  it('deck rechaza cualquier libre aunque esté bloqueada', () => {
    const deck = { id: 'd1', name: 'Deck', kind: 'deck', model: 'mk2', cols: 4, rows: 5, hw_path: null, online: true }
    expect(checkPageCompatibility(view(lockedPage), deck as any).ok).toBe(false)
  })
  it('keypad rechaza la bloqueada si cambia el tamaño', () => {
    const resized = { ...lockedPage, grid_cols: 8, grid_rows: 4 }
    expect(checkPageCompatibility(view(resized), keypad as any).ok).toBe(false)
  })
  it('libre sin bloqueo sigue incompatible con keypad', () => {
    const free = { ...lockedPage, id: 'fr', data: { layoutMode: 'gridstack' } }
    expect(checkPageCompatibility(view(free), keypad as any).ok).toBe(false)
  })
})

describe('resolveKeypadSize (useDevices)', () => {
  it('cols/rows mandan sobre el modelo', () => {
    expect(resolveKeypadSize({ cols: 3, rows: 6 } as any)).toEqual({ cols: 3, rows: 6 })
  })
  it('modelo conocido sin override', () => {
    expect(resolveKeypadSize({ cols: null, rows: null, layout_model: 'macropad-6' } as any)).toEqual({ cols: 3, rows: 2 })
  })
  it('sin nada cae a 4×5', () => {
    expect(resolveKeypadSize({} as any)).toEqual({ cols: 4, rows: 5 })
  })
})

/** Mapa del wizard para un Razer 4×5 con anchas (claves `0x..`, anclas
 *  dispersas: huecos en 11/17/19 para +/Enter altos y Numpad0 ancho). */
const WIZARD_17: Record<string, number> = {
  '0x53': 0, '0x54': 1, '0x55': 2, '0x56': 3,
  '0x5F': 4, '0x60': 5, '0x61': 6, '0x57': 7,
  '0x5C': 8, '0x5D': 9, '0x5E': 10,
  '0x59': 12, '0x5A': 13, '0x5B': 14, '0x58': 15,
  '0x62': 16, '0x63': 18,
}
/** Mismo mapa normalizado por el daemon al guardar (claves decimales). */
const DAEMON_17: Record<string, number> = Object.fromEntries(
  Object.entries(WIZARD_17).map(([k, v]) => [String(parseInt(k, 16)), v]),
)

describe('keypadPageKeys: clon 1:1 del layout para add screen', () => {
  it('4×5 con anchas (formato wizard): 17 teclas con su posición y tamaño', () => {
    const keys = keypadPageKeys(WIZARD_17, 4, 5, 'generic-17')
    expect(keys).toHaveLength(17)
    const byPos = new Map(keys.map((k) => [k.position, k]))
    // Anclas dispersas idénticas a las grabadas.
    expect([...byPos.keys()].sort((a, b) => a - b)).toEqual(
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16, 18],
    )
    // Anchas conservadas: + alto, Enter alto, Numpad0 ancho.
    expect(byPos.get(7)).toMatchObject({ x: 3, y: 1, w: 1, h: 2 })
    expect(byPos.get(15)).toMatchObject({ x: 3, y: 3, w: 1, h: 2 })
    expect(byPos.get(16)).toMatchObject({ x: 0, y: 4, w: 2, h: 1 })
    // El resto 1×1 en su celda.
    expect(byPos.get(0)).toMatchObject({ x: 0, y: 0, w: 1, h: 1 })
    expect(byPos.get(18)).toMatchObject({ x: 2, y: 4, w: 1, h: 1 })
  })

  it('acepta el mapa normalizado por el daemon y serializado en JSON', () => {
    const fromDaemon = keypadPageKeys(DAEMON_17, 4, 5, 'generic-17')
    expect(fromDaemon).toHaveLength(17)
    expect(fromDaemon.find((k) => k.position === 7)).toMatchObject({ x: 3, y: 1, w: 1, h: 2 })
    expect(fromDaemon.find((k) => k.position === 16)).toMatchObject({ x: 0, y: 4, w: 2, h: 1 })
    const fromJson = keypadPageKeys(JSON.stringify(WIZARD_17), 4, 5, 'generic-17')
    expect(fromJson).toEqual(fromDaemon)
  })

  it('sin mapa devuelve vacío (el llamador aplica rejilla completa)', () => {
    expect(keypadPageKeys({}, 4, 5, 'generic-17')).toEqual([])
    expect(keypadPageKeys(null, 4, 5, 'generic-17')).toEqual([])
    expect(keypadPageKeys('{}', 4, 5, null)).toEqual([])
    expect(keypadPageKeys('no-json', 4, 5, null)).toEqual([])
  })

  it('mapa denso a medida: 1×1 por ancla sin perder teclas', () => {
    const dense = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`0x${(0x59 + i).toString(16).toUpperCase()}`, i]))
    const keys = keypadPageKeys(dense, 3, 3, null)
    expect(keys).toHaveLength(9)
    expect(keys[0]).toMatchObject({ position: 0, x: 0, y: 0, w: 1, h: 1 })
    expect(keys[8]).toMatchObject({ position: 8, x: 2, y: 2, w: 1, h: 1 })
  })

  it('filtra anclas fuera del grid y duplicadas', () => {
    const keys = keypadPageKeys({ '0x53': 0, '0x54': 0, '0x55': 99, '0x56': -1 }, 4, 5, 'generic-17')
    expect(keys.map((k) => k.position)).toEqual([0])
  })

  it('mapa denso 0..16 con los 17 usages: denso 1×1 (no rompe pulsaciones)', () => {
    // El daemon resuelve pulsaciones por ancla grabada: remapear a disperso
    // dejaría teclas muertas, así que se respeta lo grabado.
    const dense17 = Object.fromEntries(
      ['83', '84', '85', '86', '95', '96', '97', '87', '92', '93', '94', '89', '90', '91', '88', '98', '99']
        .map((u, i) => [u, i]),
    )
    const keys = keypadPageKeys(dense17, 4, 5, 'generic-17')
    expect(keys).toHaveLength(17)
    expect(keys.every((k) => k.w === 1 && k.h === 1)).toBe(true)
    expect(keys.map((k) => k.position)).toEqual(Array.from({ length: 17 }, (_, i) => i))
  })
})

describe('StageBoard: panel libre bloqueado pinta el layout clonado', () => {
  it('17 botones con geometría ancha: 17 widgets con sus gs-x/gs-y/gs-w/gs-h', async () => {
    const keys = keypadPageKeys(WIZARD_17, 4, 5, 'generic-17')
    const allButtons = keys.map((k, i) => ({
      id: `b${i}`, page_id: 'lk', position: k.position,
      x: k.x, y: k.y, w: k.w, h: k.h, widget_type: 'action_button', data: {},
    }))
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        layoutMode: 'gridstack',
        currentPage: lockedPage,
        allButtons,
        devices: [keypad],
        assignments: { k1: 'lk' },
      },
    })
    const items = wrapper.findAll('.grid-stack-item')
    expect(items).toHaveLength(17)
    const attrs = items.map((el) => ({
      x: el.attributes('gs-x'), y: el.attributes('gs-y'),
      w: el.attributes('gs-w'), h: el.attributes('gs-h'),
    }))
    // + alto, Enter alto, Numpad0 ancho: misma posición y tamaño que el wizard.
    expect(attrs).toContainEqual({ x: '3', y: '1', w: '1', h: '2' })
    expect(attrs).toContainEqual({ x: '3', y: '3', w: '1', h: '2' })
    expect(attrs).toContainEqual({ x: '0', y: '4', w: '2', h: '1' })
    wrapper.unmount()
  })
})
