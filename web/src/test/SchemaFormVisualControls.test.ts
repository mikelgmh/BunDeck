import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import SchemaForm from '../components/SchemaForm.vue'

const actionSchema: any = {
  type: 'object',
  properties: {
    entityId: {
      type: 'string',
      title: 'Entidad',
      ui: { component: 'input', type: 'text', placeholder: 'light.salon' }
    },
    action: {
      type: 'string',
      title: 'Accion',
      default: 'toggle',
      ui: {
        component: 'chips',
        options: [
          { value: 'toggle', label: 'Alternar' },
          { value: 'on', label: 'Encender' },
          { value: 'press', label: 'Pulsar (botón)' },
          { value: 'read', label: 'Leer estado' }
        ]
      }
    },
    brightness: {
      type: 'integer', title: 'Brillo', minimum: 0, maximum: 255, default: 180,
      ui: { component: 'fill-slider', unit: '%', optional: true },
      visibleWhen: { field: 'entityId', domains: ['light'], actions: ['on', 'toggle'] }
    },
    colorTemp: {
      type: 'integer', title: 'Temperatura de color', minimum: 1000, maximum: 10000, default: 3000,
      ui: { component: 'gradient-slider', unit: ' K', gradient: 'linear-gradient(90deg,#f00,#00f)', optional: true },
      visibleWhen: { field: 'entityId', domains: ['light'], actions: ['on', 'toggle'] }
    },
    color: {
      type: 'string', title: 'Color',
      ui: { component: 'hsl-color', optional: true },
      visibleWhen: { field: 'entityId', domains: ['light'], actions: ['on', 'toggle'] }
    },
    transition: {
      type: 'number', title: 'Transición', minimum: 0, maximum: 300, default: 1,
      ui: { component: 'stepper', unit: ' s', step: 1, optional: true },
      visibleWhen: { field: 'entityId', domains: ['light'], actions: ['on', 'off', 'toggle'] }
    },
    temperature: {
      type: 'number', title: 'Temperatura', minimum: 5, maximum: 35, default: 21,
      ui: { component: 'dial', unit: '°C', step: 0.5 },
      visibleWhen: { field: 'entityId', domains: ['climate'], actions: ['set-climate'] }
    }
  },
  required: ['entityId']
}

const tuyaSchema: any = {
  type: 'object',
  properties: {
    deviceId: {
      type: 'string',
      title: 'ID de dispositivo',
      ui: { component: 'input', type: 'text', placeholder: 'Ej. vdevo123...' }
    },
    action: {
      type: 'string',
      title: 'Accion',
      default: 'toggle',
      ui: {
        component: 'chips',
        options: [
          { value: 'toggle', label: 'Alternar' },
          { value: 'on', label: 'Encender' },
          { value: 'brightness', label: 'Brillo' },
          { value: 'color', label: 'Color' },
          { value: 'temperature', label: 'Temperatura' },
          { value: 'read', label: 'Leer estado' }
        ]
      }
    },
    brightness: {
      type: 'integer', title: 'Brillo', minimum: 0, maximum: 100,
      ui: { component: 'fill-slider', unit: '%' },
      visibleWhen: { field: 'action', values: ['brightness', 'white'] }
    },
    colorHex: {
      type: 'string', title: 'Color',
      ui: { component: 'hsl-color' },
      visibleWhen: { field: 'action', values: ['color'] }
    },
    temperature: {
      type: 'integer', title: 'Temperatura de blanco', minimum: 0, maximum: 1000,
      ui: { component: 'gradient-slider', gradient: 'linear-gradient(90deg,#ffb45e,#fff3e0,#ffffff,#d8e6ff,#a9c4ff)' },
      visibleWhen: { field: 'action', values: ['temperature', 'white'] }
    }
  },
  required: ['deviceId']
}

const haProps = (modelValue: Record<string, any>) => ({
  schema: actionSchema,
  modelValue,
  pluginId: 'homeassistant',
  actionId: 'entity',
  dynamicOptions: { field: 'entityId', sourceAction: 'entity-list', cacheMs: 30000, forwardParams: [] }
})

const tuyaProps = (modelValue: Record<string, any>) => ({
  schema: tuyaSchema,
  modelValue,
  pluginId: 'tuya',
  actionId: 'device',
  dynamicOptions: { field: 'deviceId', sourceAction: 'device-list', cacheMs: 30000, forwardParams: [] }
})

describe('SchemaForm controles visuales HA', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('acción como chips filtrados por dominio (botón: pulsar/leer)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: haProps({ entityId: 'button.timbre', action: 'toggle' }) })
    await flushPromises()
    const labels = w.findAll('.bd-chip').map((c) => c.text())
    expect(labels).toContain('Pulsar (botón)')
    expect(labels).toContain('Leer estado')
    expect(labels).toContain('Alternar') // valor actual se conserva
    expect(labels).not.toContain('Encender')
    expect(w.text()).toContain('is not compatible with button.timbre')
    // Elegir Pulsar emite el cambio.
    await w.findAll('.bd-chip').find((c) => c.text() === 'Pulsar (botón)')!.trigger('click')
    expect(w.emitted('update:modelValue')?.at(-1)?.[0]).toMatchObject({ action: 'press' })
    w.unmount()
  })

  it('brillo opcional: apagado muestra Sin cambios / encender fija defecto', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: haProps({ entityId: 'light.salon', action: 'on' }) })
    await flushPromises()
    const card = w.find('.bd-vcard')
    expect(card.exists()).toBe(true)
    expect(card.classes()).toContain('is-off')
    expect(card.text()).toContain('No change')
    // Activar: emite el valor por defecto.
    await card.find('.bd-toggle').trigger('click')
    expect(w.emitted('update:modelValue')?.at(-1)?.[0]).toMatchObject({ brightness: 180 })
    w.unmount()
  })

  it('brillo activo muestra % y el slider actualiza', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: haProps({ entityId: 'light.salon', action: 'on', brightness: 100 }) })
    await flushPromises()
    const card = w.find('.bd-vcard')
    expect(card.classes()).not.toContain('is-off')
    expect(card.text()).toContain('39%')
    await card.find('.bd-fill input').setValue('200')
    expect(w.emitted('update:modelValue')?.at(-1)?.[0]).toMatchObject({ brightness: 200 })
    // Apagar retira el valor (se propaga como undefined para que los
    // padres que fusionan objetos también lo apaguen).
    await card.find('.bd-toggle').trigger('click')
    const last = w.emitted('update:modelValue')?.at(-1)?.[0]
    expect(last).toMatchObject({ entityId: 'light.salon', action: 'on' })
    expect(last.brightness).toBeUndefined()
    w.unmount()
  })

  it('temperatura de color: pista de gradiente con pomo dentro de la pista', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: haProps({ entityId: 'light.salon', action: 'on', colorTemp: 3000 }) })
    await flushPromises()
    const tracks = w.findAll('.bd-track')
    expect(tracks.length).toBeGreaterThan(0)
    expect(w.text()).toContain('3000 K')
    // Fracción 0-1 para que el pomo viaje entre los bordes (no sobresale).
    expect(tracks[0].attributes('style')).toContain('--q: 0.2222')
    w.unmount()
  })

  it('color: muestras y pistas de tono/saturación emiten hex', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: haProps({ entityId: 'light.salon', action: 'on', color: '#ff0000' }) })
    await flushPromises()
    const tracks = w.findAll('.bd-track')
    // Tono h=0 y saturación s=100 como fracción 0-1 (pomo dentro de la pista).
    // tracks[0] es la temperatura (apagada pero renderizada).
    expect(tracks[1].attributes('style')).toContain('--q: 0')
    expect(tracks[2].attributes('style')).toContain('--q: 1')
    expect(w.findAll('.bd-sw').length).toBeGreaterThan(0)
    await w.findAll('.bd-sw')[0].trigger('click')
    const emitted = w.emitted('update:modelValue')?.at(-1)?.[0]
    expect(String(emitted.color)).toMatch(/^#[0-9a-f]{6}$/)
    w.unmount()
  })

  it('transición con stepper ±1', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: haProps({ entityId: 'light.salon', action: 'on', transition: 2 }) })
    await flushPromises()
    const steps = w.findAll('.bd-step')
    expect(steps.length).toBe(2)
    await steps[1].trigger('click')
    expect(w.emitted('update:modelValue')?.at(-1)?.[0]).toMatchObject({ transition: 3 })
    w.unmount()
  })

  it('dial de clima: steppers y teclado ajustan de 0,5 en 0,5', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: haProps({ entityId: 'climate.salon', action: 'set-climate', temperature: 21 }) })
    await flushPromises()
    const svg = w.find('.bd-dial svg')
    expect(svg.exists()).toBe(true)
    expect(svg.attributes('aria-valuenow')).toBe('21')
    const steps = w.findAll('.bd-dial .bd-step')
    await steps[1].trigger('click')
    expect(w.emitted('update:modelValue')?.at(-1)?.[0]).toMatchObject({ temperature: 21.5 })
    await svg.trigger('keydown', { key: 'ArrowUp' })
    expect(w.emitted('update:modelValue')?.at(-1)?.[0]).toMatchObject({ temperature: 21.5 })
    w.unmount()
  })

  it('sin entidad no se muestran ni chips ni tarjetas ni vista previa', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: haProps({ entityId: '', action: '' }) })
    await flushPromises()
    expect(w.find('input#sf-entityId').exists()).toBe(true)
    expect(w.find('.bd-chips').exists()).toBe(false)
    expect(w.find('.bd-vcard').exists()).toBe(false)
    expect(w.find('.bd-preview').exists()).toBe(false)
    w.unmount()
  })

  it('color y temperatura son excluyentes en ambos sentidos', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    // Mover la temperatura con color activo retira el color.
    const w = mount(SchemaForm, { props: haProps({ entityId: 'light.salon', action: 'on', color: '#ff0000' }) })
    await flushPromises()
    const tempCard = w.findAll('.bd-vcard').find((c) => c.text().includes('Temperatura de color'))!
    expect(tempCard.exists()).toBe(true)
    await tempCard.find('.bd-toggle').trigger('click')
    const enabled = w.emitted('update:modelValue')?.at(-1)?.[0]
    expect(enabled.colorTemp).toBe(3000)
    expect(enabled.color).toBeUndefined()
    w.unmount()
    // Activar color con temperatura activa retira la temperatura.
    const w2 = mount(SchemaForm, { props: haProps({ entityId: 'light.salon', action: 'on', colorTemp: 4000 }) })
    await flushPromises()
    const colorCard = w2.findAll('.bd-vcard').find((c) => c.find('.bd-vcard-h strong').text() === 'Color')!
    expect(colorCard.exists()).toBe(true)
    await colorCard.find('.bd-toggle').trigger('click')
    const picked = w2.emitted('update:modelValue')?.at(-1)?.[0]
    expect(String(picked.color)).toMatch(/^#[0-9a-f]{6}$/)
    expect(picked.colorTemp).toBeUndefined()
    w2.unmount()
  })

  it('vista previa del payload sin secretos', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: haProps({ entityId: 'light.salon', action: 'on', brightness: 180, token: 'secreto' }) })
    await flushPromises()
    const pre = w.find('.bd-preview')
    expect(pre.exists()).toBe(true)
    expect(pre.text()).toContain('"brightness": 180')
    expect(pre.text()).not.toContain('secreto')
    w.unmount()
  })
})

describe('SchemaForm controles visuales Tuya/Tapo', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('sin dispositivo no se muestran ni chips ni tarjetas ni vista previa', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: tuyaProps({ deviceId: '', action: '' }) })
    await flushPromises()
    expect(w.find('.bd-chips').exists()).toBe(false)
    expect(w.find('.bd-vcard').exists()).toBe(false)
    expect(w.find('.bd-preview').exists()).toBe(false)
    w.unmount()
  })

  it('con dispositivo: chips de acción y slider de brillo con relleno', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: tuyaProps({ deviceId: 'vdevo123', action: 'brightness', brightness: 80 }) })
    await flushPromises()
    expect(w.findAll('.bd-chip').map((c) => c.text())).toContain('Brillo')
    const card = w.find('.bd-vcard')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('80%')
    await card.find('.bd-fill input').setValue('60')
    expect(w.emitted('update:modelValue')?.at(-1)?.[0]).toMatchObject({ brightness: 60 })
    const pre = w.find('.bd-preview')
    expect(pre.exists()).toBe(true)
    expect(pre.text()).toContain('"deviceId": "vdevo123"')
    w.unmount()
  })

  it('acción color muestra el control HSL unificado y oculta brillo', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: tuyaProps({ deviceId: 'vdevo123', action: 'color', colorHex: '#ff8800' }) })
    await flushPromises()
    expect(w.findAll('.bd-sw').length).toBeGreaterThan(0)
    // Brillo solo vale con brightness/white: oculto con color.
    expect(w.findAll('.bd-vcard').filter((c) => c.find('.bd-vcard-h strong').text() === 'Brillo')).toHaveLength(0)
    w.unmount()
  })

  it('temperatura de blanco con pista de gradiente', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
    const w = mount(SchemaForm, { props: tuyaProps({ deviceId: 'vdevo123', action: 'temperature', temperature: 500 }) })
    await flushPromises()
    expect(w.find('.bd-track').exists()).toBe(true)
    expect(w.text()).toContain('500')
    w.unmount()
  })
})
