import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import ActionsPanel from '../components/bundeck/ActionsPanel.vue'
import PluginCatalog from '../components/bundeck/PluginCatalog.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (!params) return key
      return `${key} ${JSON.stringify(params)}`
    },
  }),
}))

const bulk = (n: number) => [
  ['bulk', { manifest: { name: 'Bulk' }, actions: Array.from({ length: n }, (_, i) => [`a${i}`, { name: `Acción ${i}`, icon: 'Zap' }]) }],
]

describe('ActionsPanel: ventana progresiva past 50', () => {
  it('muestra 50 y “mostrar todo” con el resto', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins: bulk(60) } })
    // 3 locales + 60 = 63; ventana de 50.
    expect(wrapper.findAll('[data-cy="bd-action-item"]')).toHaveLength(50)
    const more = wrapper.find('[data-cy="bd-actions-show-all"]')
    expect(more.exists()).toBe(true)
    expect(more.text()).toContain('13')
    await more.trigger('click')
    expect(wrapper.findAll('[data-cy="bd-action-item"]')).toHaveLength(63)
    expect(wrapper.find('[data-cy="bd-actions-show-all"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('con pocas acciones no hay botón', () => {
    const wrapper = mount(ActionsPanel, { props: { plugins: bulk(2) } })
    expect(wrapper.findAll('[data-cy="bd-action-item"]')).toHaveLength(5)
    expect(wrapper.find('[data-cy="bd-actions-show-all"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('PluginCatalog: esqueleto durante la carga', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})) as any)
  })

  it('pinta filas esqueleto con status accesible', async () => {
    const wrapper = mount(PluginCatalog, { props: { apiBase: 'http://x:3001/api/v1' } })
    await flushPromises()
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
    const sk = wrapper.find('[data-cy="bd-catalog-skeleton"]')
    expect(sk.exists()).toBe(true)
    expect(sk.findAll('.bd-cat-item').length).toBeGreaterThanOrEqual(6)
    expect(sk.attributes('aria-hidden')).toBe('true')
    wrapper.unmount()
    vi.unstubAllGlobals()
  })
})
