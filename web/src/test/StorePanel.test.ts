import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import StorePanel from '../components/bundeck/StorePanel.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}))

const CATALOG = {
  plugins: [
    {
      id: 'obs', name: 'OBS Studio', version: '2.0.1', description: 'Controla escenas',
      author: 'BunDeck', category: 'integrations', source: 'builtin',
      permissions: ['network'], actions: [{ id: 'scene', name: 'Escena', description: '', size: { w: 1, h: 1 } }],
      keywords: ['obs'], compatible: true, installed: true, enabled: true, installedVersion: '2.0.1',
    },
    {
      id: 'shell', name: 'Shell', version: '1.0.0', description: 'Comandos',
      author: 'BunDeck', category: 'system', source: 'builtin',
      permissions: ['shell'], actions: [{ id: 'exec', name: 'Ejecutar', description: '', size: { w: 1, h: 1 } }],
      keywords: ['shell'], compatible: true, installed: true, enabled: false, installedVersion: '1.0.0',
    },
    {
      id: 'audio-mixer', name: 'Audio Mixer', version: '1.4.0', description: 'Volumen',
      author: 'BunDeck', category: 'system', source: 'external',
      permissions: ['system'], actions: [{ id: 'volume-control', name: 'Volumen', description: '', size: { w: 2, h: 1 } }],
      keywords: ['audio'], compatible: true, installed: true, enabled: true, installedVersion: '1.3.0',
    },
    {
      id: 'future', name: 'Future', version: '9.9.9', description: 'Requiere app nueva',
      author: 'Alguien', category: 'utility', source: 'external',
      permissions: [], actions: [{ id: 'x', name: 'X', description: '', size: { w: 1, h: 1 } }],
      keywords: ['future'], compatible: false, installed: false, enabled: false, installedVersion: null,
    },
  ],
}

const MAIN_ACTIONS: Record<string, any> = {
  obs: { type: 'obs.scene', name: 'Escena', iconName: 'Video', surface: 'plain', kind: 'action', size: { w: 1, h: 1 } },
  shell: { type: 'shell.exec', name: 'Ejecutar', iconName: 'Terminal', surface: 'plain', kind: 'action', size: { w: 1, h: 1 } },
  'audio-mixer': { type: 'audio-mixer.volume-control', name: 'Volumen', iconName: 'Volume2', surface: 'control', kind: 'action', size: { w: 2, h: 1 } },
}

const DETAILED = [
  { id: 'obs', enabled: true, manifest: { settingsSchema: { type: 'object', properties: {} } } },
]

function mountPanel(props: Record<string, any> = {}) {
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => CATALOG }))
  vi.stubGlobal('fetch', fetchMock)
  const wrapper = mount(StorePanel, {
    attachTo: document.body,
    props: { apiBase: '/api/v1', query: '', detailed: DETAILED, mainActions: MAIN_ACTIONS, ...props },
  })
  return { wrapper, fetchMock }
}

describe('StorePanel: tarjetas del catálogo mergeado (T1.4)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('monta las tarjetas con chips de fuente/compatible/privilegiado y preview plain', async () => {
    const { wrapper } = mountPanel()
    await flushPromises()
    const cards = wrapper.findAll('[data-cy="bd-store-card"]')
    expect(cards.map((c: any) => c.attributes('data-plugin-id'))).toEqual(['obs', 'shell', 'audio-mixer', 'future'])
    // Fuente: builtin vs instalado.
    expect(wrapper.find('[data-cy="bd-store-chip-builtin"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-cy="bd-store-chip-installed"]')).toHaveLength(1) // audio-mixer externo
    expect(wrapper.find('[data-cy="bd-store-chip-not"]').exists()).toBe(true) // future no instalado
    // Compatible/incompatible y privilegiado (shell pide shell).
    expect(wrapper.find('[data-cy="bd-store-compat-no"]').exists()).toBe(true)
    expect(wrapper.find('[title="bd.catalogPrivilegedHint"]').exists()).toBe(true)
    // Preview plain montada directa (barata) en obs.
    const obsCard = wrapper.find('[data-plugin-id="obs"]')
    expect(obsCard.find('[data-cy="bd-store-preview"]').attributes('data-preview-mode')).toBe('plain')
    wrapper.unmount()
  })

  it('toggle emite el estado contrario; ajustes solo si hay settingsSchema; añadir emite la acción principal', async () => {
    const { wrapper } = mountPanel()
    await flushPromises()
    // shell está deshabilitado → toggle ON.
    await wrapper.find('[data-cy="bd-store-toggle-shell"]').trigger('click')
    expect(wrapper.emitted('toggle-plugin')).toEqual([['shell', true]])
    // obs habilitado → toggle OFF.
    await wrapper.find('[data-cy="bd-store-toggle-obs"]').trigger('click')
    expect(wrapper.emitted('toggle-plugin')?.[1]).toEqual(['obs', false])
    // Ajustes: obs sí (settingsSchema en detailed), shell no.
    expect(wrapper.find('[data-cy="bd-store-settings-obs"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-store-settings-shell"]').exists()).toBe(false)
    await wrapper.find('[data-cy="bd-store-settings-obs"]').trigger('click')
    expect(wrapper.emitted('open-plugin-settings')).toEqual([['obs']])
    // Añadir acción principal = camino de la Biblioteca (emite el tipo).
    await wrapper.find('[data-cy="bd-store-add-obs"]').trigger('click')
    expect(wrapper.emitted('add-action')).toEqual([['obs.scene']])
    wrapper.unmount()
  })

  it('la preview es inerte: pulsar la tarjeta/preview no añade ni ejecuta nada', async () => {
    const { wrapper, fetchMock } = mountPanel()
    await flushPromises()
    const before = fetchMock.mock.calls.length
    await wrapper.find('[data-plugin-id="obs"] [data-cy="bd-store-preview"]').trigger('click')
    await wrapper.find('[data-plugin-id="obs"]').trigger('click')
    expect(wrapper.emitted('add-action')).toBeUndefined()
    // Sin llamadas de red de acción: solo el GET del catálogo.
    const urls = fetchMock.mock.calls.slice(before).map((c: any) => String(c[0]))
    expect(urls.every((u: string) => u.includes('/catalog'))).toBe(true)
    wrapper.unmount()
  })

  it('preview de control: monta el componente real o degrada a stub, sin romper la tarjeta', async () => {
    const { wrapper } = mountPanel()
    await flushPromises()
    const audioCard = wrapper.find('[data-plugin-id="audio-mixer"]')
    const preview = audioCard.find('[data-cy="bd-store-preview"]')
    expect(preview.exists()).toBe(true)
    expect(['control', 'stub']).toContain(preview.attributes('data-preview-mode'))
    // La tarjeta sigue operable aunque la preview degrade.
    expect(audioCard.find('[data-cy="bd-store-toggle-audio-mixer"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('filtros: fuente Instalados, solo compatibles y texto del buscador compartido', async () => {
    const { wrapper } = mountPanel()
    await flushPromises()
    const visibleIds = () => wrapper.findAll('[data-cy="bd-store-card"]').map((c: any) => c.attributes('data-plugin-id'))
    expect(visibleIds()).toHaveLength(4)
    await wrapper.find('[data-cy="bd-store-src-installed"]').trigger('click')
    expect(visibleIds()).toEqual(['obs', 'shell', 'audio-mixer'])
    await wrapper.find('[data-cy="bd-store-src-all"]').trigger('click')
    await wrapper.find('[data-cy="bd-store-compatible-only"]').setValue(true)
    expect(visibleIds()).not.toContain('future')
    await wrapper.find('[data-cy="bd-store-compatible-only"]').setValue(false)
    await wrapper.setProps({ query: 'escena' })
    expect(visibleIds()).toEqual(['obs'])
    wrapper.unmount()
  })

  it('filtro Incluidos deja solo builtins; vacío con query ofrece limpiar la búsqueda', async () => {
    const { wrapper } = mountPanel({ query: 'escena' })
    await flushPromises()
    await wrapper.find('[data-cy="bd-store-src-included"]').trigger('click')
    expect(wrapper.findAll('[data-cy="bd-store-card"]')).toHaveLength(1)
    await wrapper.setProps({ query: 'zzz-sin-resultado' })
    expect(wrapper.find('[data-cy="bd-store-empty"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-store-clear-search"]').trigger('click')
    expect(wrapper.emitted('clear-query')).toEqual([[]])
    wrapper.unmount()
  })

  it('error de carga: aviso con Reintentar por teclado que recupera', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ok: true, json: async () => CATALOG })
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(StorePanel, {
      attachTo: document.body,
      props: { apiBase: '/api/v1', query: '', detailed: [], mainActions: MAIN_ACTIONS },
    })
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-store-error"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-store-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-cy="bd-store-card"]')).toHaveLength(4)
    wrapper.unmount()
  })
})
