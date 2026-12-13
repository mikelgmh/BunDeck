import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ActionCard from '../components/bundeck/ActionCard.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
  }),
}))

const plugins: any[] = [[
  'notify',
  { manifest: { id: 'notify', name: 'Notificaciones' }, actions: [['show', { name: 'Mostrar', icon: 'Bell' }]] },
]]

const baseProps = {
  action: { id: 'a1', type: 'notify.show', parameters: {} },
  index: 0,
  plugins,
  availablePages: [],
}

describe('ActionCard: filas plegables + probar + on/off', () => {
  it('cabecera con nombre, plegado, on/off y probar', () => {
    const wrapper = mount(ActionCard, { props: baseProps })
    expect(wrapper.find('[data-cy="bd-action-collapse"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-action-enabled"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-action-test"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Mostrar')
    wrapper.unmount()
  })

  it('start-collapsed pliega el cuerpo y el toggle lo abre', async () => {
    const wrapper = mount(ActionCard, { props: { ...baseProps, startCollapsed: true } })
    const body = wrapper.find('[data-cy="bd-action-body"]')
    expect(body.attributes('style') ?? '').toContain('display: none')
    expect(wrapper.find('[data-cy="bd-action-collapse"]').attributes('aria-expanded')).toBe('false')
    await wrapper.find('[data-cy="bd-action-collapse"]').trigger('click')
    expect(wrapper.find('[data-cy="bd-action-body"]').attributes('style') ?? '').not.toContain('display: none')
    expect(wrapper.find('[data-cy="bd-action-collapse"]').attributes('aria-expanded')).toBe('true')
    wrapper.unmount()
  })

  it('probar emite test con el índice', async () => {
    const wrapper = mount(ActionCard, { props: { ...baseProps, index: 2 } })
    await wrapper.find('[data-cy="bd-action-test"]').trigger('click')
    expect(wrapper.emitted('test')).toEqual([[2]])
    wrapper.unmount()
  })

  it('el switch emite toggle-enabled y refleja enabled:false', async () => {
    const wrapper = mount(ActionCard, { props: baseProps })
    await wrapper.find('[data-cy="bd-action-enabled"] input').trigger('change')
    expect(wrapper.emitted('toggle-enabled')).toEqual([[0]])
    wrapper.unmount()
    const off = mount(ActionCard, {
      props: { ...baseProps, action: { id: 'a1', type: 'notify.show', parameters: {}, enabled: false } },
    })
    const input = off.find('[data-cy="bd-action-enabled"] input').element as HTMLInputElement
    expect(input.checked).toBe(false)
    expect(off.find('[data-cy="bd-action-body"]').classes()).toContain('is-off')
    off.unmount()
  })
})
