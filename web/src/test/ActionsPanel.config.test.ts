import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ActionsPanel from '../components/bundeck/ActionsPanel.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

const plugins = [
  [
    'spotify',
    {
      manifest: { name: 'Spotify' },
      actions: [['playback', { name: 'Reproducir', icon: 'Play' }]],
    },
  ],
  [
    'page',
    {
      manifest: { name: 'Page Navigation' },
      actions: [['page', { name: 'Navigate', icon: 'FileText' }]],
    },
  ],
]

const detailed = [
  { id: 'spotify', requiresConfiguration: true, configured: false, missing: ['token'] },
  { id: 'page', requiresConfiguration: false, configured: true, missing: [] },
]

/** Drawer a dos columnas: la columna 2 muestra el plugin elegido en la 1. */
async function selectPlugin(wrapper: any, pid: string) {
  const nav = wrapper.find(`[data-cy="bd-plugin-nav-item"][data-pid="${pid}"]`)
  expect(nav.exists()).toBe(true)
  await nav.trigger('click')
}

describe('ActionsPanel gating (plugins sin configurar)', () => {
  it('muestra el warning del grupo elegido a la izquierda del título', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins, detailed } })
    // Por defecto se ve la columna de Lógica (sin warning)…
    expect(wrapper.findAll('[data-cy="bd-plugin-unconfigured"]')).toHaveLength(0)
    // …y el badge de nav anuncia el plugin sin configurar.
    expect(wrapper.findAll('[data-cy="bd-nav-unconfigured"]')).toHaveLength(1)
    await selectPlugin(wrapper, 'spotify')
    const warns = wrapper.findAll('[data-cy="bd-plugin-unconfigured"]')
    expect(warns).toHaveLength(1)
  })

  it('click en el warning abre la modal de configuración', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins, detailed } })
    await selectPlugin(wrapper, 'spotify')
    await wrapper.find('[data-cy="bd-plugin-unconfigured"]').trigger('click')
    expect(wrapper.emitted('open-plugin-settings')).toBeTruthy()
    expect(wrapper.emitted('open-plugin-settings')![0]).toEqual(['spotify'])
  })

  it('la acción sin configurar no es draggable y no emite action-pick', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins, detailed } })
    await selectPlugin(wrapper, 'spotify')
    const items = wrapper.findAll('[data-cy="bd-action-item"]')
    // Solo las acciones del plugin elegido (drawer a dos columnas).
    expect(items).toHaveLength(1)
    const spotifyBtn = items[0]
    expect(spotifyBtn.attributes('draggable')).toBe('false')
    expect(spotifyBtn.attributes('aria-disabled')).toBe('true')
    await spotifyBtn.trigger('click')
    expect(wrapper.emitted('action-pick')).toBeFalsy()
    // En su lugar abre ajustes.
    expect(wrapper.emitted('open-plugin-settings')![0]).toEqual(['spotify'])
  })

  it('la acción configurada sigue funcionando', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins, detailed } })
    await selectPlugin(wrapper, 'page')
    const items = wrapper.findAll('[data-cy="bd-action-item"]')
    expect(items).toHaveLength(1)
    const pageBtn = items[0]
    expect(pageBtn.attributes('draggable')).toBe('true')
    await pageBtn.trigger('click')
    expect(wrapper.emitted('action-pick')![0]).toEqual(['page.page'])
  })

  it('el grupo Lógica siempre está disponible (selección por defecto)', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins, detailed } })
    const items = wrapper.findAll('[data-cy="bd-action-item"]')
    // 3 acciones locales (Lógica) son la columna inicial.
    expect(items).toHaveLength(3)
    await items[0].trigger('click')
    expect(wrapper.emitted('action-pick')![0]).toEqual(['local.set-var'])
  })

  it('sin detailed no bloquea nada (compat con daemon viejo)', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins } })
    expect(wrapper.findAll('[data-cy="bd-plugin-unconfigured"]')).toHaveLength(0)
    expect(wrapper.findAll('[data-cy="bd-nav-unconfigured"]')).toHaveLength(0)
    await selectPlugin(wrapper, 'spotify')
    const items = wrapper.findAll('[data-cy="bd-action-item"]')
    expect(items).toHaveLength(1)
    expect(items[0].attributes('draggable')).toBe('true')
  })
})
