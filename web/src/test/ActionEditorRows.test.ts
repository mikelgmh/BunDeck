import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import ActionEditor from '../components/ActionEditor.vue'
import ButtonEditor from '../components/ButtonEditor.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

const notifyAdata = {
  name: 'Mostrar notificación',
  icon: 'Bell',
  schema: {
    type: 'object',
    properties: {
      title: { type: 'string', title: 'Título', ui: { component: 'input', type: 'text' } },
    },
  },
}
const plugins: any[] = [[
  'notify',
  { manifest: { id: 'notify', name: 'Notificaciones' }, actions: [['show', notifyAdata]] },
]]

describe('ActionEditor legacy: plegable + debounce + probar', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const props = {
    action: { id: 'a1', type: 'notify.show', parameters: { title: '' } },
    index: 0,
    plugins,
    availablePages: [],
  }

  it('plegado por defecto, con icono+nombre y acciones por fila', () => {
    const wrapper = mount(ActionEditor, { props })
    expect(wrapper.find('[data-cy="bd-action-row"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-action-collapse"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-action-enabled"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-action-test"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-action-body"]').attributes('style') ?? '').toContain('display: none')
    expect(wrapper.text()).toContain('Mostrar notificación')
    wrapper.unmount()
  })

  it('el toggle abre el cuerpo', async () => {
    const wrapper = mount(ActionEditor, { props })
    await wrapper.find('[data-cy="bd-action-collapse"]').trigger('click')
    expect(wrapper.emitted('toggle')).toHaveLength(1)
    wrapper.unmount()
  })

  it('probar y on/off emiten por fila', async () => {
    const wrapper = mount(ActionEditor, { props })
    await wrapper.find('[data-cy="bd-action-test"]').trigger('click')
    await wrapper.find('[data-cy="bd-action-enabled"]').trigger('click')
    expect(wrapper.emitted('test')).toHaveLength(1)
    expect(wrapper.emitted('toggle-enabled')).toHaveLength(1)
    wrapper.unmount()
  })

  it('update-parameter con debounce: sin emit por tecla', async () => {
    const wrapper = mount(ActionEditor, { props: { ...props, collapsed: false } })
    const input = wrapper.find('input#sf-title')
    expect(input.exists()).toBe(true)
    await input.setValue('Hola')
    expect(wrapper.emitted('update-parameter')).toBeFalsy()
    vi.advanceTimersByTime(300)
    const emitted = wrapper.emitted('update-parameter') ?? []
    expect(emitted.length).toBeGreaterThanOrEqual(1)
    expect(emitted[0]).toEqual(['title', 'Hola'])
    wrapper.unmount()
  })
})

describe('ButtonEditor legacy: filas plegadas + reemisión', () => {
  const buttonConfig: any = {
    label: '', textTop: '', textBottom: '', fontSize: 14,
    actions: [
      { id: 'a1', type: 'notify.show', parameters: {} },
      { id: 'a2', type: 'notify.show', parameters: {} },
    ],
  }

  it('todas las filas plegadas por defecto', () => {
    const wrapper = mount(ButtonEditor, {
      props: { buttonConfig, availablePages: [], plugins },
    })
    const rows = wrapper.findAll('[data-cy="bd-action-row"]')
    expect(rows).toHaveLength(2)
    const bodies = wrapper.findAll('[data-cy="bd-action-body"]')
    expect(bodies).toHaveLength(2)
    for (const b of bodies) {
      expect(b.attributes('style') ?? '').toContain('display: none')
    }
    wrapper.unmount()
  })

  it('probar y on/off reemiten el índice', async () => {
    const wrapper = mount(ButtonEditor, {
      props: { buttonConfig, availablePages: [], plugins },
    })
    await wrapper.findAll('[data-cy="bd-action-test"]')[1].trigger('click')
    await wrapper.findAll('[data-cy="bd-action-enabled"]')[0].trigger('click')
    expect(wrapper.emitted('test-action')).toEqual([[1]])
    expect(wrapper.emitted('update-action-enabled')).toEqual([[0, false]])
    wrapper.unmount()
  })
})
