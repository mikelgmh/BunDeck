import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import ActionsPanel from '../components/bundeck/ActionsPanel.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

const plugins = [
  [
    'discord',
    {
      manifest: { name: 'Discord' },
      actions: [['toggle-mute', { name: 'Alternar silencio', icon: 'Mic' }]],
    },
  ],
]

describe('ActionsPanel: grupo por intención', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('“quiero mutear” rescata la acción aunque el texto no matchee', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins } })
    await wrapper.find('#bd-q').setValue('quiero mutear')
    vi.advanceTimersByTime(200)
    await Promise.resolve()
    const group = wrapper.find('[data-cy="bd-intent-group"]')
    expect(group.exists()).toBe(true)
    const items = wrapper.findAll('[data-cy="bd-action-item"][data-intent="true"]')
    expect(items).toHaveLength(1)
    expect(items[0].attributes('data-action-type')).toBe('discord.toggle-mute')
    // Without duplicating in the plugin group.
    expect(wrapper.findAll('[data-cy="bd-action-item"][data-action-type="discord.toggle-mute"]')).toHaveLength(1)
    wrapper.unmount()
  })

  it('sin intención no hay grupo sugerido', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins } })
    await wrapper.find('#bd-q').setValue('discord')
    vi.advanceTimersByTime(200)
    await Promise.resolve()
    expect(wrapper.find('[data-cy="bd-intent-group"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
