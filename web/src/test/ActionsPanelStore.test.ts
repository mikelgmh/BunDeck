import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import ActionsPanel from '../components/bundeck/ActionsPanel.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}))

// Mismo fixture de plugins que ActionsPanelDrawer.test.ts.
const plugins = [
  [
    'audio',
    {
      manifest: { name: 'Audio' },
      actions: [
        ['volume-app', { name: 'Volumen app', icon: 'Volume2' }],
        ['volume-control', { name: 'Control volumen', icon: 'SlidersHorizontal', surface: 'control', component: 'volume-range', size: { w: 2, h: 1 } }],
      ],
    },
  ],
  [
    'page',
    {
      manifest: { name: 'Páginas' },
      actions: [['go', { name: 'Volumen página', icon: 'FileText' }]],
    },
  ],
]

const CATALOG = {
  plugins: [
    {
      id: 'audio', name: 'Audio', version: '1.0.0', description: 'Volumen y sonido',
      author: 'BunDeck', category: 'system', source: 'builtin', permissions: [],
      actions: [{ id: 'volume-app', name: 'Volumen app', description: '', size: { w: 1, h: 1 } }],
      keywords: ['audio', 'volumen'], compatible: true, installed: true, enabled: true, installedVersion: '1.0.0',
    },
    {
      id: 'obs', name: 'OBS Studio', version: '2.0.1', description: 'Escenas en directo',
      author: 'BunDeck', category: 'integrations', source: 'builtin', permissions: ['network'],
      actions: [{ id: 'scene', name: 'Escena', description: '', size: { w: 1, h: 1 } }],
      keywords: ['obs'], compatible: true, installed: true, enabled: true, installedVersion: '2.0.1',
    },
  ],
}

function mountPanel() {
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => CATALOG }))
  vi.stubGlobal('fetch', fetchMock)
  return mount(ActionsPanel, {
    attachTo: document.body,
    props: {
      plugins,
      detailed: [
        { id: 'audio', enabled: true, manifest: { name: 'Audio' } },
        { id: 'page', enabled: true, manifest: { name: 'Páginas' } },
      ],
      apiBase: '/api/v1',
    },
  })
}

async function selectPlugin(wrapper: any, pid: string) {
  const nav = wrapper.find(`[data-cy="bd-plugin-nav-item"][data-pid="${pid}"]`)
  expect(nav.exists()).toBe(true)
  await nav.trigger('click')
}

describe('ActionsPanel: segmented Biblioteca|Tienda (T1.3)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('por defecto muestra Biblioteca (dos columnas) y sin panel de tienda', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-drawer-tab-library"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-drawer-tab-store"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-store-panel"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-cy="bd-plugin-nav-item"]').length).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('cambiar a Tienda conserva la query y filtra las tarjetas con el mismo buscador', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.find('#bd-q').setValue('volumen')
    vi.advanceTimersByTime(200)
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-cy="bd-drawer-tab-store"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-store-panel"]').exists()).toBe(true)
    const cards = wrapper.findAll('[data-cy="bd-store-card"]')
    expect(cards.map((c: any) => c.attributes('data-plugin-id'))).toEqual(['audio'])
    wrapper.unmount()
  })

  it('volver a Biblioteca restaura la lista con la selección de plugin previa intacta', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    await selectPlugin(wrapper, 'page')
    await wrapper.find('[data-cy="bd-drawer-tab-store"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-store-panel"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-drawer-tab-library"]').trigger('click')
    const nav = wrapper.find('[data-cy="bd-plugin-nav-item"][data-pid="page"]')
    expect(nav.attributes('aria-pressed')).toBe('true')
    const items = wrapper.findAll('[data-cy="bd-action-item"]')
    expect(items.map((i: any) => i.attributes('data-action-type'))).toEqual(['page.go'])
    wrapper.unmount()
  })

  it('añadir desde la Tienda sigue el camino de la fila de Biblioteca (action-pick) y el toggle sube toggle-plugin', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.find('[data-cy="bd-drawer-tab-store"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-cy="bd-store-add-audio"]').trigger('click')
    expect(wrapper.emitted('action-pick')).toEqual([['audio.volume-app']])
    await wrapper.find('[data-cy="bd-store-toggle-audio"]').trigger('click')
    expect(wrapper.emitted('toggle-plugin')).toEqual([['audio', false]])
    wrapper.unmount()
  })
})
