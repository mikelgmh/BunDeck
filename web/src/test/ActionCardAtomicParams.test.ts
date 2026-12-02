import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ActionCard from '../components/bundeck/ActionCard.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
  }),
}))

const notifyAdata = {
  name: 'Mostrar notificación',
  description: 'Muestra un mensaje del sistema operativo',
  icon: 'Bell',
  schema: {
    type: 'object',
    required: ['message'],
    properties: {
      title: {
        type: 'string',
        title: 'Título',
        ui: { component: 'input', type: 'text', placeholder: 'BunDeck' },
      },
      message: {
        type: 'string',
        title: 'Mensaje',
        ui: { component: 'input', type: 'text', placeholder: 'Hola mundo' },
      },
    },
  },
}

const plugins: any[] = [[
  'notify',
  { manifest: { id: 'notify', name: 'Notificaciones' }, actions: [['show', notifyAdata]] },
]]

describe('ActionCard actualización atómica de parámetros', () => {
  it('SchemaForm emite UN solo update-params con el objeto completo (sin abanico por clave)', async () => {
    const wrapper = mount(ActionCard, {
      props: {
        action: { type: 'notify.show', parameters: { title: '', message: 'hola' } },
        index: 0,
        plugins,
        availablePages: [],
      },
    })
    const input = wrapper.find('input#sf-title')
    expect(input.exists()).toBe(true)
    await input.setValue('Mi título')
    // Un único evento atómico con el objeto completo…
    const atomic = wrapper.emitted('update-params') ?? []
    expect(atomic).toHaveLength(1)
    expect(atomic[0]).toEqual([0, { title: 'Mi título', message: 'hola' }])
    // …y ningún abanico de update-param que se pise entre sí en el mismo tick.
    expect(wrapper.emitted('update-param') ?? []).toEqual([])
    wrapper.unmount()
  })
})
