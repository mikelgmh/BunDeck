import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import StageBoard from '../components/bundeck/StageBoard.vue'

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

const gridPage = { id: 'g1', profile_id: 'p', name: 'Inicio', order_idx: 0, is_folder: 0, data: {}, grid_cols: 4, grid_rows: 2 }

const baseProps = {
  gridCols: 4,
  gridRows: 2,
  selectedButton: null,
  executingButtons: [],
  buttonConfig: {},
  getButton: () => undefined,
  allButtons: [],
  getButtonData: () => null,
  mode: 'edit',
  labelMode: 'a',
  currentPages: [gridPage],
  currentPage: gridPage,
  navTrail: [],
  profileName: 'Principal',
  busy: false,
} as any

describe('StageBoard diales (item 232): placa extendida solo con encoders', () => {
  it('modelo con diales: tira visual + 4 diales; clic emite encoder-click con el índice', async () => {
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        layoutMode: 'classic',
        encoderCount: 4,
        hasTouchStrip: true,
        selectedEncoder: null,
        encoderLabels: { 0: 'Volumen' },
      },
    })
    expect(wrapper.find('[data-cy="bd-dials"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-touch-strip"]').exists()).toBe(true)
    for (let i = 0; i < 4; i++) {
      expect(wrapper.find(`[data-cy="bd-dial-${i}"]`).exists()).toBe(true)
    }
    // Dial card is the knurled wheel (owner example); the encoder
    // name lives on the aria-label (and on the strip segment).
    expect(wrapper.find('[data-cy="bd-dial-0"]').find('.bd-wheel').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-dial-0"]').attributes('aria-label')).toContain('Volumen')
    await wrapper.find('[data-cy="bd-dial-2"]').trigger('click')
    expect(wrapper.emitted('encoder-click')).toEqual([[2]])
    wrapper.unmount()
  })

  it('deck de solo botones (encoderCount 0): la placa queda intacta, sin fila de diales', () => {
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, layoutMode: 'classic' },
    })
    expect(wrapper.find('[data-cy="bd-dials"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="bd-touch-strip"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('en modo uso el dial se ve pero el clic no selecciona (sin emisión)', async () => {
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        layoutMode: 'classic',
        mode: 'use',
        encoderCount: 4,
        hasTouchStrip: true,
      },
    })
    expect(wrapper.find('[data-cy="bd-dials"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-dial-1"]').trigger('click')
    expect(wrapper.emitted('encoder-click')).toBeUndefined()
    wrapper.unmount()
  })

  it('tira: un segmento por encoder; clic en segmento selecciona ESE encoder (item 233)', async () => {
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        layoutMode: 'classic',
        encoderCount: 4,
        hasTouchStrip: true,
        selectedEncoder: null,
        encoderLabels: { 2: 'Brillo' },
      },
    })
    expect(wrapper.find('[data-cy="bd-touch-strip"]').exists()).toBe(true)
    for (let i = 0; i < 4; i++) {
      expect(wrapper.find(`[data-cy="bd-strip-segment-${i}"]`).exists()).toBe(true)
    }
    expect(wrapper.find('[data-cy="bd-strip-segment-2"]').text()).toContain('Brillo')
    // Same selection as the dial: the same encoder-click event.
    await wrapper.find('[data-cy="bd-strip-segment-2"]').trigger('click')
    expect(wrapper.emitted('encoder-click')).toEqual([[2]])
    wrapper.unmount()
  })

  it('tira: segmento seleccionado lleva aria-pressed; sin tira no hay segmentos', () => {
    const withStrip = mount(StageBoard, {
      props: {
        ...baseProps, layoutMode: 'classic', encoderCount: 4,
        hasTouchStrip: true, selectedEncoder: 1,
      },
    })
    expect(withStrip.find('[data-cy="bd-strip-segment-1"]').attributes('aria-pressed')).toBe('true')
    expect(withStrip.find('[data-cy="bd-strip-segment-0"]').attributes('aria-pressed')).toBe('false')
    withStrip.unmount()

    const noStrip = mount(StageBoard, {
      props: {
        ...baseProps, layoutMode: 'classic', encoderCount: 2, hasTouchStrip: false,
      },
    })
    expect(noStrip.find('[data-cy="bd-touch-strip"]').exists()).toBe(false)
    expect(noStrip.find('[data-cy="bd-strip-segment-0"]').exists()).toBe(false)
    // The dials continue (Studio): the Phase 2 board intact.
    expect(noStrip.find('[data-cy="bd-dial-0"]').exists()).toBe(true)
    noStrip.unmount()
  })

  it('dial CSS: card width follows the key size so the wheel cannot collapse to 0 (item 248)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/bundeck.css'), 'utf8')
    const dialRule = css.match(/\.bundeck \.bd-dial \{([^}]+)\}/)?.[1] ?? ''
    expect(dialRule).toContain('width: var(--bd-ks')
    const wheelRule = css.match(/\.bundeck \.bd-wheel \{([^}]+)\}/)?.[1] ?? ''
    expect(wheelRule).toContain('width: 100%')
    expect(wheelRule).toContain('repeating-linear-gradient')
    // Item 249: column count is model-driven, never auto-fit (which
    // collapsed to 10px tracks in the shrink-to-fit container and
    // stacked the cards on top of each other with 4 encoders).
    const rowRule = css.match(/\.bundeck \.bd-dials-row \{([^}]+)\}/)?.[1] ?? ''
    expect(rowRule).toContain('repeat(var(--bd-enc')
    expect(rowRule).not.toContain('auto-fit')
  })

  it('dials row carries the encoder count as --bd-enc (1 row x N columns)', () => {
    for (const n of [4, 2]) {
      const wrapper = mount(StageBoard, {
        props: { ...baseProps, layoutMode: 'classic', encoderCount: n, hasTouchStrip: false },
      })
      const row = wrapper.find('.bd-dials-row')
      expect(row.exists()).toBe(true)
      expect((row.element as HTMLElement).style.getPropertyValue('--bd-enc')).toBe(String(n))
      expect(wrapper.findAll('.bd-dial')).toHaveLength(n)
      wrapper.unmount()
    }
  })

  it('arrastre horizontal: la rueda sigue al puntero y emite ticks; el clic corto selecciona (item 250)', async () => {
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, layoutMode: 'classic', encoderCount: 4, hasTouchStrip: false },
    })
    const dial = wrapper.find('[data-cy="bd-dial-1"]')
    const el = dial.element as HTMLElement
    const fire = (type: string, clientX: number) =>
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerId: 7 }))
    // Sub-threshold wiggle: no rotation, click still selects.
    fire('pointerdown', 200)
    fire('pointermove', 203)
    fire('pointerup', 203)
    await dial.trigger('click')
    expect(wrapper.emitted('encoder-rotate')).toBeUndefined()
    expect(wrapper.emitted('encoder-click')).toEqual([[1]])
    // Real drag right 48px: offset follows 1:1 during the move,
    // 48px = 3 ticks emitted, trailing click does not select.
    fire('pointerdown', 100)
    fire('pointermove', 148)
    await (wrapper.vm as any).$nextTick()
    const wheelStyle = dial.find('.bd-wheel').attributes('style') ?? ''
    expect(wheelStyle).toContain('48px')
    fire('pointerup', 148)
    await dial.trigger('click')
    expect(wrapper.emitted('encoder-rotate')).toEqual([[1, 3]])
    expect(wrapper.emitted('encoder-click')).toEqual([[1]], 'drag click must not re-select')
    // Drag left: negative ticks.
    fire('pointerdown', 200)
    fire('pointermove', 152)
    fire('pointerup', 152)
    expect(wrapper.emitted('encoder-rotate')).toEqual([[1, 3], [1, -3]])
    wrapper.unmount()
  })

  it('dial seleccionado lleva aria-pressed', () => {
    const wrapper = mount(StageBoard, {
      props: {
        ...baseProps,
        layoutMode: 'classic',
        encoderCount: 2,
        selectedEncoder: 1,
      },
    })
    expect(wrapper.find('[data-cy="bd-dial-1"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-cy="bd-dial-0"]').attributes('aria-pressed')).toBe('false')
    wrapper.unmount()
  })
})
