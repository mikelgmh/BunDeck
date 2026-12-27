import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import EncoderInspector from '../components/bundeck/EncoderInspector.vue'
import {
  encoderListFor, setEncoderList, parseEncoderPalettePath, encoderTestContext,
  normalizeEncoderData,
} from '../composables/useEncoders'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

vi.mock('../components/bundeck/ActionCard.vue', () => ({
  default: {
    name: 'ActionCard',
    props: ['action', 'index'],
    template: '<div class="stub-ac"><button data-cy="stub-remove" @click="$emit(\'remove\', index)" /><button data-cy="stub-test" @click="$emit(\'test\', index)" /></div>',
  },
}))

const cwA = { id: 'cw1', type: 'multimedia', parameters: { action: 'volumeup' } }
const shortA = { id: 's1', type: 'multimedia', parameters: { action: 'mute' } }

const baseData = {
  label: 'Volumen',
  triggers: {
    cw: [{ ...cwA }],
    ccw: [],
    push: { short: [{ ...shortA }], long: [], double: [], triple: [] },
    touch: [{ id: 't0', type: 'touch-x' }],
    longTouch: [],
    swipe: [],
  },
}

const baseProps = {
  encoderIndex: 0,
  plugins: [],
  availablePages: [],
  data: baseData,
} as any

function mountInspector(overrides: any = {}) {
  return mount(EncoderInspector, { props: { ...baseProps, ...overrides } })
}

describe('EncoderInspector (item 232): subtabs de gesto', () => {
  it('muestra Giro antihorario / Pulsar / Giro horario y la lista cw por defecto', async () => {
    const wrapper = mountInspector()
    expect(wrapper.find('[data-cy="bd-encoder-tab-ccw"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-encoder-tab-push"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-encoder-tab-cw"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-cy="bd-encoder-action-row"]')).toHaveLength(1)
    wrapper.unmount()
  })

  it('ccw sin acciones muestra el vacío; push despliega short/long/double/triple', async () => {
    const wrapper = mountInspector()
    await wrapper.find('[data-cy="bd-encoder-tab-ccw"]').trigger('click')
    expect(wrapper.findAll('[data-cy="bd-encoder-action-row"]')).toHaveLength(0)
    await wrapper.find('[data-cy="bd-encoder-tab-push"]').trigger('click')
    for (const k of ['short', 'long', 'double', 'triple']) {
      expect(wrapper.find(`[data-cy="bd-encoder-push-kind-${k}"]`).exists()).toBe(true)
    }
    // short es el subtipo por defecto: su acción está visible.
    expect(wrapper.findAll('[data-cy="bd-encoder-action-row"]')).toHaveLength(1)
    await wrapper.find('[data-cy="bd-encoder-push-kind-long"]').trigger('click')
    expect(wrapper.findAll('[data-cy="bd-encoder-action-row"]')).toHaveLength(0)
    wrapper.unmount()
  })

  it('quitar en cw emite update con la forma persistida de la Fase 4 (conserva push y touch)', async () => {
    const wrapper = mountInspector()
    await wrapper.find('[data-cy="stub-remove"]').trigger('click')
    const emitted = wrapper.emitted('update') as any[][]
    expect(emitted).toHaveLength(1)
    const data = emitted[0][0]
    expect(data.triggers.cw).toEqual([])
    expect(data.triggers.ccw).toEqual([])
    expect(data.triggers.push.short).toEqual([{ ...shortA }])
    // Huecos de tira (item 233) intactos al guardar.
    expect(data.triggers.touch).toEqual([{ id: 't0', type: 'touch-x' }])
    expect(data.label).toBe('Volumen')
    wrapper.unmount()
  })

  it('añadir emite open-palette con la ruta del gesto activo', async () => {
    const wrapper = mountInspector()
    await wrapper.find('[data-cy="bd-encoder-tab-push"]').trigger('click')
    await wrapper.find('[data-cy="bd-encoder-push-kind-double"]').trigger('click')
    await wrapper.find('[data-cy="bd-encoder-add-action"]').trigger('click')
    expect(wrapper.emitted('open-palette')).toEqual([['encoder:push:double']])
    wrapper.unmount()
  })

  it('Probar emite una vez el gesto activo; el resultado se pinta en la fila', async () => {
    const wrapper = mountInspector({
      testResult: { key: 'cw', ok: true, text: 'Ejecutado (3 ms)' },
    })
    expect(wrapper.find('[data-cy="bd-encoder-test-result"]').text()).toContain('Ejecutado')
    await wrapper.find('[data-cy="bd-encoder-test"]').trigger('click')
    expect(wrapper.emitted('test')).toEqual([['cw']])
    wrapper.unmount()
  })

  it('la etiqueta del dial se emite en el update', async () => {
    const wrapper = mountInspector()
    await wrapper.find('[data-cy="bd-encoder-label"]').setValue('Brillo')
    const emitted = wrapper.emitted('update') as any[][]
    expect(emitted[emitted.length - 1][0].label).toBe('Brillo')
    wrapper.unmount()
  })
})

describe('EncoderInspector tira táctil (item 233)', () => {
  const stripData = {
    label: 'Volumen',
    triggers: {
      cw: [{ ...cwA }],
      ccw: [],
      push: { short: [], long: [], double: [], triple: [] },
      touch: [{ id: 't1', type: 'touch-act' }],
      longTouch: [],
      swipe: [{ id: 's1', type: 'swipe-act' }],
    },
    feedback: { titleTemplate: 'Vol {{vol}}', valueVar: 'vol', format: 'percent' },
  }

  it('con hasTouchStrip hay subtab de tira con Tocar/Pulsación larga/Barrido y preview', async () => {
    const wrapper = mountInspector({ data: stripData, hasTouchStrip: true })
    expect(wrapper.find('[data-cy="bd-encoder-tab-strip"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-encoder-tab-strip"]').trigger('click')
    for (const k of ['touch', 'longTouch', 'swipe']) {
      expect(wrapper.find(`[data-cy="bd-encoder-strip-kind-${k}"]`).exists()).toBe(true)
    }
    // touch por defecto: su acción visible + preview del segmento.
    expect(wrapper.findAll('[data-cy="bd-encoder-action-row"]')).toHaveLength(1)
    expect(wrapper.find('[data-cy="bd-encoder-strip-preview"]').text()).toContain('Vol {{vol}}')
    expect(wrapper.find('[data-cy="bd-encoder-strip-preview"]').text()).toContain('{{vol}}')
    await wrapper.find('[data-cy="bd-encoder-strip-kind-swipe"]').trigger('click')
    expect(wrapper.findAll('[data-cy="bd-encoder-action-row"]')).toHaveLength(1)
    await wrapper.find('[data-cy="bd-encoder-strip-kind-longTouch"]').trigger('click')
    expect(wrapper.findAll('[data-cy="bd-encoder-action-row"]')).toHaveLength(0)
    wrapper.unmount()
  })

  it('sin hasTouchStrip no hay sección de tira (Fase 2 intacta)', () => {
    const wrapper = mountInspector({ data: stripData })
    expect(wrapper.find('[data-cy="bd-encoder-tab-strip"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="bd-encoder-strip-preview"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('quitar en touch emite update con triggers.touch y conserva cw/push/feedback', async () => {
    const wrapper = mountInspector({ data: stripData, hasTouchStrip: true })
    await wrapper.find('[data-cy="bd-encoder-tab-strip"]').trigger('click')
    await wrapper.find('[data-cy="stub-remove"]').trigger('click')
    const emitted = wrapper.emitted('update') as any[][]
    const data = emitted[emitted.length - 1][0]
    expect(data.triggers.touch).toEqual([])
    expect(data.triggers.swipe).toEqual([{ id: 's1', type: 'swipe-act' }])
    expect(data.triggers.cw).toEqual([{ ...cwA }])
    expect(data.feedback).toEqual({ titleTemplate: 'Vol {{vol}}', valueVar: 'vol', format: 'percent' })
    wrapper.unmount()
  })

  it('añadir en la tira emite open-palette encoder:touch / encoder:swipe', async () => {
    const wrapper = mountInspector({ data: stripData, hasTouchStrip: true })
    await wrapper.find('[data-cy="bd-encoder-tab-strip"]').trigger('click')
    await wrapper.find('[data-cy="bd-encoder-add-action"]').trigger('click')
    await wrapper.find('[data-cy="bd-encoder-strip-kind-swipe"]').trigger('click')
    await wrapper.find('[data-cy="bd-encoder-add-action"]').trigger('click')
    expect(wrapper.emitted('open-palette')).toEqual([['encoder:touch'], ['encoder:swipe']])
    wrapper.unmount()
  })

  it('feedback: valueVar/format emiten update con el payload esperado', async () => {
    const wrapper = mountInspector({ data: stripData, hasTouchStrip: true })
    await wrapper.find('[data-cy="bd-encoder-tab-strip"]').trigger('click')
    await wrapper.find('[data-cy="bd-encoder-strip-value-var"]').setValue('brillo')
    let emitted = wrapper.emitted('update') as any[][]
    expect(emitted[emitted.length - 1][0].feedback.valueVar).toBe('brillo')
    await wrapper.find('[data-cy="bd-encoder-strip-format"]').setValue('')
    emitted = wrapper.emitted('update') as any[][]
    expect(emitted[emitted.length - 1][0].feedback.format).toBe('')
    // Los triggers no se tocan al editar el feedback.
    expect(emitted[emitted.length - 1][0].triggers.touch).toEqual([{ id: 't1', type: 'touch-act' }])
    wrapper.unmount()
  })

  it('Probar en swipe emite el gesto con su clave', async () => {
    const wrapper = mountInspector({ data: stripData, hasTouchStrip: true })
    await wrapper.find('[data-cy="bd-encoder-tab-strip"]').trigger('click')
    await wrapper.find('[data-cy="bd-encoder-strip-kind-swipe"]').trigger('click')
    await wrapper.find('[data-cy="bd-encoder-test"]').trigger('click')
    expect(wrapper.emitted('test')).toEqual([['swipe']])
    wrapper.unmount()
  })
})

describe('useEncoders: helpers puros', () => {
  it('setEncoderList fija push:triple sin tocar cw ni touch', () => {
    const next = setEncoderList(baseData as any, 'push:triple', [{ id: 'x', type: 'a' }])
    expect(encoderListFor(next, 'push:triple')).toEqual([{ id: 'x', type: 'a' }])
    expect(encoderListFor(next, 'cw')).toEqual([{ ...cwA }])
    expect((next.triggers as any).touch).toEqual([{ id: 't0', type: 'touch-x' }])
  })

  it('normalizeEncoderData rellena push y tolera data corrupta', () => {
    const n = normalizeEncoderData({ triggers: { cw: [{ type: 'a' }] } })
    expect(n.triggers?.push).toEqual({ short: [], long: [], double: [], triple: [] })
    expect(normalizeEncoderData(null).triggers?.cw).toEqual([])
    expect(normalizeEncoderData('basura' as any).triggers?.push?.short).toEqual([])
  })

  it('parseEncoderPalettePath reconoce rutas de dial y rechaza las de tecla', () => {
    expect(parseEncoderPalettePath('encoder:cw')).toBe('cw')
    expect(parseEncoderPalettePath('encoder:push:long')).toBe('push:long')
    expect(parseEncoderPalettePath('press:triple')).toBeNull()
    expect(parseEncoderPalettePath('acts')).toBeNull()
  })

  it('helpers de tira: listas touch/longTouch/swipe, paleta y contexto Probar', () => {
    const next = setEncoderList(baseData as any, 'longTouch', [{ id: 'lt', type: 'x' }])
    expect(encoderListFor(next, 'longTouch')).toEqual([{ id: 'lt', type: 'x' }])
    expect(encoderListFor(next, 'cw')).toEqual([{ ...cwA }])
    expect(parseEncoderPalettePath('encoder:touch')).toBe('touch')
    expect(parseEncoderPalettePath('encoder:longTouch')).toBe('longTouch')
    expect(parseEncoderPalettePath('encoder:swipe')).toBe('swipe')
    expect(encoderTestContext('touch')).toMatchObject({ trigger: 'touch', position: { x: 100, y: 50 } })
    expect(encoderTestContext('longTouch')).toMatchObject({ trigger: 'longTouch' })
    expect(encoderTestContext('swipe')).toMatchObject({
      trigger: 'swipe', from: { x: 20, y: 50 }, to: { x: 180, y: 50 },
    })
    const normalized = normalizeEncoderData({ triggers: { touch: [{ type: 'a' }] } })
    expect(normalized.triggers?.touch).toEqual([{ type: 'a' }])
    expect(normalized.triggers?.swipe).toEqual([])
  })

  it('contexto de prueba: ticks ±1 en giro; pressed solo en push long', () => {
    expect(encoderTestContext('cw')).toMatchObject({ trigger: 'cw', ticks: 1, pressed: false })
    expect(encoderTestContext('ccw')).toMatchObject({ trigger: 'ccw', ticks: -1, pressed: false })
    expect(encoderTestContext('push:short')).toMatchObject({ trigger: 'push', pressType: 'short', ticks: 0, pressed: false })
    expect(encoderTestContext('push:long')).toMatchObject({ trigger: 'push', pressType: 'long', pressed: true })
    expect(encoderTestContext('push:triple')).toMatchObject({ pressType: 'triple', pressed: false })
  })
})
