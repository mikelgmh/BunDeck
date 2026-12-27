import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import PluginsPane from '../components/bundeck/PluginsPane.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

/**
 * Unified settings: the Plugins section of the Settings modal links to
 * each plugin's settings (before they only opened from the library). The shell
 * (BunDeckApp) forwards `open-plugin-settings` to the focused dialog.
 */
describe('PluginsPane: botón de ajustes por plugin', () => {
  const detailed = [
    {
      id: 'discord', name: 'Discord', version: '1.0.0', author: 'BunDeck',
      enabled: true, loaded: true, status: 'active', sourceType: 'builtin',
      actionsCount: 2, manifest: { settingsSchema: { properties: { token: { type: 'string' } } } },
    },
    {
      id: 'shell', name: 'Shell', version: '1.0.1', author: 'BunDeck',
      enabled: true, loaded: true, status: 'active', sourceType: 'builtin',
      actionsCount: 1, manifest: {},
    },
  ]

  it('solo sale cuando el plugin declara ajustes', () => {
    const wrapper = mount(PluginsPane, { props: { detailed, busyId: null } })
    expect(wrapper.find('[data-cy="bd-plugin-settings-discord"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-plugin-settings-shell"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('clic emite open-settings con el id', async () => {
    const wrapper = mount(PluginsPane, { props: { detailed, busyId: null } })
    await wrapper.find('[data-cy="bd-plugin-settings-discord"]').trigger('click')
    expect(wrapper.emitted('open-settings')).toEqual([['discord']])
    wrapper.unmount()
  })
})
