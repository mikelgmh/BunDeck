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

function mountPanel(props: Record<string, any> = {}, opts: {
  remote?: any
  onInstall?: (body: any, callIndex: number) => { status: number; body: any }
} = {}) {
  const installBodies: any[] = []
  const fetchMock = vi.fn(async (url: any, init: any) => {
    const u = String(url)
    if (u.includes('/store/install')) {
      const body = JSON.parse(String(init?.body ?? '{}'))
      installBodies.push(body)
      const r = opts.onInstall ? opts.onInstall(body, installBodies.length) : { status: 201, body: { success: true } }
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body }
    }
    if (u.includes('/store/catalog')) {
      const payload = typeof opts.remote === 'function' ? opts.remote() : (opts.remote ?? { configured: false, plugins: [] })
      return { ok: true, status: 200, json: async () => payload }
    }
    return { ok: true, status: 200, json: async () => CATALOG }
  })
  vi.stubGlobal('fetch', fetchMock)
  const wrapper = mount(StorePanel, {
    attachTo: document.body,
    props: { apiBase: '/api/v1', query: '', detailed: DETAILED, mainActions: MAIN_ACTIONS, ...props },
  })
  return { wrapper, fetchMock, installBodies }
}

const REMOTE_PLUGIN = {
  slug: 'nuevo-plugin', title: 'Nuevo Plugin', summary: 'Recién llegado', author: 'Alguien',
  category: 'utility', tags: ['nuevo'], builtin: false, version: '0.5.0',
  downloads: 7, likes: 0, logo: null, installed: false, enabled: false,
  installedVersion: null, updateAvailable: false, remote: true,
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

  it('sin servidor configurado no se muestra la sección online', async () => {
    const { wrapper } = mountPanel()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-store-remote"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('offline remoto: aviso con Reintentar y las tarjetas locales siguen visibles', async () => {
    let calls = 0
    const { wrapper } = mountPanel({}, {
      remote: () => {
        calls++
        return calls === 1
          ? { configured: true, offline: true, plugins: [] }
          : { configured: true, offline: false, plugins: [REMOTE_PLUGIN] }
      },
    })
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-store-remote-offline"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-cy="bd-store-card"]')).toHaveLength(4)
    await wrapper.find('[data-cy="bd-store-remote-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-store-remote-card"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('instalar online: modal confirma, POST al daemon y refresca sin recargar', async () => {
    const { wrapper, installBodies, fetchMock } = mountPanel({}, {
      remote: { configured: true, offline: false, plugins: [REMOTE_PLUGIN] },
    })
    await flushPromises()
    await wrapper.find('[data-cy="bd-store-remote-install-nuevo-plugin"]').trigger('click')
    expect(wrapper.find('[data-cy="bd-store-install-dialog"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-store-install-confirm"]').trigger('click')
    await flushPromises()
    expect(installBodies).toEqual([{ slug: 'nuevo-plugin' }])
    expect(wrapper.find('[data-cy="bd-store-install-dialog"]').exists()).toBe(false)
    // Refresco del remoto saltando la caché del daemon.
    const urls = fetchMock.mock.calls.map((c: any) => String(c[0]))
    expect(urls.some((u: string) => u.includes('/store/catalog?fresh=1'))).toBe(true)
    wrapper.unmount()
  })

  it('409 privilegiado: el modal muestra permisos y reenvía con confirmPrivileged', async () => {
    const { wrapper, installBodies } = mountPanel({}, {
      remote: { configured: true, offline: false, plugins: [REMOTE_PLUGIN] },
      onInstall: (_body, n) => n === 1
        ? { status: 409, body: { error: 'privileged_confirmation_required', permissions: ['shell'], version: '0.5.0' } }
        : { status: 201, body: { success: true } },
    })
    await flushPromises()
    await wrapper.find('[data-cy="bd-store-remote-install-nuevo-plugin"]').trigger('click')
    await wrapper.find('[data-cy="bd-store-install-confirm"]').trigger('click')
    await flushPromises()
    const perms = wrapper.find('[data-cy="bd-store-install-perms"]')
    expect(perms.exists()).toBe(true)
    expect(perms.text()).toContain('shell')
    await wrapper.find('[data-cy="bd-store-install-anyway"]').trigger('click')
    await flushPromises()
    expect(installBodies[1]).toMatchObject({ slug: 'nuevo-plugin', confirmPrivileged: true })
    expect(wrapper.find('[data-cy="bd-store-install-dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('409 incompatible: el modal muestra el warning y reenvía con confirmIncompatible', async () => {
    const { wrapper, installBodies } = mountPanel({}, {
      remote: { configured: true, offline: false, plugins: [REMOTE_PLUGIN] },
      onInstall: (_body, n) => n === 1
        ? { status: 409, body: { error: 'incompatible', warning: { level: 'danger', text: 'API rota entre 1.2 y 1.5' } } }
        : { status: 201, body: { success: true } },
    })
    await flushPromises()
    await wrapper.find('[data-cy="bd-store-remote-install-nuevo-plugin"]').trigger('click')
    await wrapper.find('[data-cy="bd-store-install-confirm"]').trigger('click')
    await flushPromises()
    const warn = wrapper.find('[data-cy="bd-store-install-warning"]')
    expect(warn.exists()).toBe(true)
    expect(warn.text()).toContain('API rota')
    await wrapper.find('[data-cy="bd-store-install-anyway"]').trigger('click')
    await flushPromises()
    expect(installBodies[1]).toMatchObject({ slug: 'nuevo-plugin', confirmIncompatible: true })
    wrapper.unmount()
  })

  it('remoto builtin no ofrece Instalar; actualizable ofrece Actualizar', async () => {
    const builtinRemote = { ...REMOTE_PLUGIN, slug: 'obs', title: 'OBS Studio', builtin: true, installed: false }
    const updatable = { ...REMOTE_PLUGIN, slug: 'counter', title: 'Counter', installed: true, updateAvailable: true, version: '2.0.0' }
    const { wrapper } = mountPanel({}, {
      remote: { configured: true, offline: false, plugins: [builtinRemote, updatable] },
    })
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-store-remote-builtin"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-store-remote-install-obs"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="bd-store-remote-update-counter"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('error de carga: aviso con Reintentar por teclado que recupera', async () => {
    let catalogCalls = 0
    const fetchMock = vi.fn(async (url: any) => {
      const u = String(url)
      if (u.includes('/store/catalog')) return { ok: true, status: 200, json: async () => ({ configured: false, plugins: [] }) }
      catalogCalls++
      if (catalogCalls === 1) throw new Error('boom')
      return { ok: true, status: 200, json: async () => CATALOG }
    })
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
