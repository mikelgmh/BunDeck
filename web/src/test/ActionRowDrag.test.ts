import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import KeyInspector from '../components/bundeck/KeyInspector.vue'

const { createSwapyMock } = vi.hoisted(() => ({ createSwapyMock: vi.fn() }))

vi.mock('swapy', () => ({
  createSwapy: createSwapyMock,
}))

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

vi.mock('../components/SchemaForm.vue', () => ({
  default: { name: 'SchemaForm', template: '<div class="schema-stub" />' },
}))

let swapHandlers: { start?: () => void; end?: (event: any) => void } = {}

beforeEach(() => {
  swapHandlers = {}
  createSwapyMock.mockReset()
  createSwapyMock.mockImplementation(() => ({
    onSwapStart: vi.fn((cb: () => void) => {
      swapHandlers.start = cb
    }),
    onSwapEnd: vi.fn((cb: (event: any) => void) => {
      swapHandlers.end = cb
    }),
    enable: vi.fn(),
    destroy: vi.fn(),
  }))
})

const actions = [
  { id: 'a1', type: 'shell', parameters: {} },
  { id: 'a2', type: 'shell', parameters: {} },
  { id: 'a3', type: 'shell', parameters: {} },
]

const baseProps = {
  mode: 'edit',
  row: 0,
  col: 0,
  plugins: [],
  availablePages: [],
  buttonConfig: {
    label: 'T',
    actions: actions.map((a) => ({ ...a })),
  },
  selectedPosition: 3,
  hasButton: true,
} as any

describe('KeyInspector: filas sin flechas, asa única y tarjeta completa arrastrable', () => {
  it('sin flechas subir/bajar: el asa es el único mecanismo de reorden', async () => {
    const wrapper = mount(KeyInspector, { props: baseProps })
    await flushPromises()
    const rows = wrapper.findAll('[data-cy="bd-action-row"]')
    expect(rows.length).toBe(3)
    for (const row of rows) {
      expect(row.find('[title="Subir"]').exists()).toBe(false)
      expect(row.find('[title="Bajar"]').exists()).toBe(false)
      expect(row.find('[aria-label="Subir"]').exists()).toBe(false)
      expect(row.find('[aria-label="Bajar"]').exists()).toBe(false)
    }
    wrapper.unmount()
  })

  it('asa al inicio de cada fila con data-cy estable', async () => {
    const wrapper = mount(KeyInspector, { props: baseProps })
    await flushPromises()
    const rows = wrapper.findAll('[data-cy="bd-action-row"]')
    expect(rows.length).toBe(3)
    rows.forEach((row, i) => {
      const buttons = row.findAll('button')
      expect(buttons.length).toBeGreaterThan(0)
      const grip = buttons[0]
      expect(grip.attributes('data-swapy-handle')).not.toBeUndefined()
      expect(grip.attributes('data-cy')).toBe(`bd-action-drag-a${i + 1}`)
      expect(grip.attributes('aria-label')).toContain('bd.dragToReorder')
    })
    wrapper.unmount()
  })

  it('toda la tarjeta es el item: la fila lleva el item y el li el slot', async () => {
    const wrapper = mount(KeyInspector, { props: baseProps })
    await flushPromises()
    const rows = wrapper.findAll('[data-cy="bd-action-row"]')
    expect(rows.length).toBe(3)
    rows.forEach((row, i) => {
      // La tarjeta (con su borde/fondo .bd-ac) viaja entera con el arrastre.
      expect(row.classes()).toContain('bd-ac')
      expect(row.attributes('data-swapy-item')).toBe(`item-a${i + 1}`)
      const slot = row.element.parentElement
      expect(slot?.tagName).toBe('LI')
      expect(slot?.getAttribute('data-swapy-slot')).toBe(`slot-a${i + 1}`)
    })
    wrapper.unmount()
  })

  it('el orden soltado es el orden persistido (reorder-actions)', async () => {
    const wrapper = mount(KeyInspector, { props: baseProps })
    await flushPromises()
    expect(typeof swapHandlers.end).toBe('function')
    swapHandlers.start?.()
    // Suelta a3 en primer lugar: los slots mantienen su sitio, los items se mueven.
    swapHandlers.end?.({
      slotItemMap: {
        asObject: { 'slot-a1': 'item-a3', 'slot-a2': 'item-a1', 'slot-a3': 'item-a2' },
      },
    })
    const emitted = wrapper.emitted('reorder-actions') as any[][]
    expect(emitted).toBeTruthy()
    expect(emitted[0][0].map((a: any) => a.id)).toEqual(['a3', 'a1', 'a2'])
    wrapper.unmount()
  })

  it('sin cambio de orden no se emite reorder-actions', async () => {
    const wrapper = mount(KeyInspector, { props: baseProps })
    await flushPromises()
    swapHandlers.start?.()
    swapHandlers.end?.({
      slotItemMap: {
        asObject: { 'slot-a1': 'item-a1', 'slot-a2': 'item-a2', 'slot-a3': 'item-a3' },
      },
    })
    expect(wrapper.emitted('reorder-actions')).toBeUndefined()
    wrapper.unmount()
  })
})
