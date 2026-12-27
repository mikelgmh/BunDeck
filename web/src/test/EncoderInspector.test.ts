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

  it('contexto de prueba: ticks ±1 en giro; pressed solo en push long', () => {
    expect(encoderTestContext('cw')).toMatchObject({ trigger: 'cw', ticks: 1, pressed: false })
    expect(encoderTestContext('ccw')).toMatchObject({ trigger: 'ccw', ticks: -1, pressed: false })
    expect(encoderTestContext('push:short')).toMatchObject({ trigger: 'push', pressType: 'short', ticks: 0, pressed: false })
    expect(encoderTestContext('push:long')).toMatchObject({ trigger: 'push', pressType: 'long', pressed: true })
    expect(encoderTestContext('push:triple')).toMatchObject({ pressType: 'triple', pressed: false })
  })
})
