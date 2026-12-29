import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { Pause, Play } from 'lucide-vue-next'
import MediaTransportControl from '../components/bundeck/widgets/MediaTransportControl.vue'
import { useI18nStore } from '../composables/useI18n'
import { upsertRemoteVar, vars } from '../composables/useVars'
import {
  availableVarsOf,
  presetsForAction,
} from '../composables/useExposedVariables'

const flush = () => new Promise<void>((r) => setTimeout(r, 0))
const { setLocale } = useI18nStore()

beforeEach(() => {
  setLocale('en')
  vars.value = []
})

afterEach(() => {
  vi.unstubAllGlobals()
  setLocale('es')
})

const transportProps = (action = 'playpause') => ({
  action: { type: 'multimedia.multimedia', parameters: { action } },
  apiBase: 'http://localhost:3001',
})

describe('media transport live sync (watcher → variable.changed → widget)', () => {
  it('shows no state while playing is unknown (never stale-wrong)', async () => {
    const wrapper = mount(MediaTransportControl, { props: transportProps() })
    await flush()
    expect(wrapper.find('[data-cy="media-transport-state"]').exists()).toBe(false)
    // Default icon without live state is the static Play affordance.
    expect(wrapper.findComponent(Play).exists()).toBe(true)
    wrapper.unmount()
  })

  it('an external play flips the widget to Now playing live', async () => {
    const wrapper = mount(MediaTransportControl, { props: transportProps() })
    await flush()
    // External change: user presses play on the keyboard media key →
    // daemon watcher publishes true → same merge as WS variable.changed.
    upsertRemoteVar('multimediaPlaying', true, 'bool')
    await flush()
    await wrapper.vm.$nextTick()
    const state = wrapper.find('[data-cy="media-transport-state"]')
    expect(state.exists()).toBe(true)
    expect(state.text()).toBe('Now playing')
    expect(wrapper.findComponent(Pause).exists()).toBe(true)
    expect(wrapper.findComponent(Play).exists()).toBe(false)
    wrapper.unmount()
  })

  it('an external pause flips the widget to Paused live', async () => {
    const wrapper = mount(MediaTransportControl, { props: transportProps() })
    await flush()
    upsertRemoteVar('multimediaPlaying', true, 'bool')
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="media-transport-state"]').text()).toBe('Now playing')
    // Another app pauses: the widget follows without a press or reload.
    upsertRemoteVar('multimediaPlaying', false, 'bool')
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="media-transport-state"]').text()).toBe('Paused')
    expect(wrapper.findComponent(Play).exists()).toBe(true)
    wrapper.unmount()
  })

  it('transport actions expose the playing var, navigation does not', () => {
    for (const op of ['play', 'pause', 'playpause', 'stop']) {
      const names = availableVarsOf({
        actions: [{ type: 'multimedia.multimedia', parameters: { action: op } }],
      }).map((v) => v.name)
      expect(names).toContain('multimediaPlaying')
    }
    for (const op of ['next', 'previous', 'volumeup', 'mute']) {
      const names = availableVarsOf({
        actions: [{ type: 'multimedia.multimedia', parameters: { action: op } }],
      }).map((v) => v.name)
      expect(names).not.toContain('multimediaPlaying')
    }
  })

  it('play seeds the playing preset pair for the Stream Deck icon flip', () => {
    const groups = presetsForAction('multimedia.multimedia', { action: 'play' })
    expect(groups.map((g) => g.varName)).toEqual(['multimediaPlaying'])
    expect(groups[0].on.cond).toBe('multimediaPlaying')
  })
})
