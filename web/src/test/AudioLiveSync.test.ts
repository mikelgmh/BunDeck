import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import VolumeRange from '../components/bundeck/VolumeRange.vue'
import {
  availableVarsOf,
  presetsForAction,
} from '../composables/useExposedVariables'
import { vars, upsertRemoteVar, getVar } from '../composables/useVars'

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

describe('audio live sync (watcher → variable.changed → button)', () => {
  beforeEach(() => {
    vars.value = []
  })

  it('daemon volume/mute writes merge into the local store like variable.changed', async () => {
    // Simulates what useStreamDeck does on WS `variable.changed`:
    // daemon VariableStore → broadcast → upsertRemoteVar.
    upsertRemoteVar('multimediaVolume', 80, 'numeric')
    upsertRemoteVar('multimediaMuted', true, 'bool')
    expect(getVar('multimediaVolume')?.v).toBe(80)
    expect(getVar('multimediaMuted')?.v).toBe(true)
    // External change: user raises volume on the PC → watcher publishes again.
    upsertRemoteVar('multimediaVolume', 42, 'numeric')
    upsertRemoteVar('multimediaMuted', false, 'bool')
    expect(getVar('multimediaVolume')?.v).toBe(42)
    expect(getVar('multimediaMuted')?.v).toBe(false)
  })

  it('multimedia mute button lists its live vars (muted, not playing)', () => {
    upsertRemoteVar('multimediaMuted', true, 'bool')
    const buttonConfig = {
      actions: [{ type: 'multimedia.multimedia', parameters: { action: 'mute' } }],
    }
    const names = availableVarsOf(buttonConfig).map((v) => v.name)
    expect(names).toContain('multimediaMuted')
    expect(names).not.toContain('multimediaPlaying')
  })

  it('volume actions expose the numeric master volume, transport actions do not', () => {
    const volUp = availableVarsOf({
      actions: [{ type: 'multimedia.multimedia', parameters: { action: 'volumeup' } }],
    }).map((v) => v.name)
    expect(volUp).toContain('multimediaVolume')
    const play = availableVarsOf({
      actions: [{ type: 'multimedia.multimedia', parameters: { action: 'play' } }],
    }).map((v) => v.name)
    expect(play).not.toContain('multimediaVolume')
    expect(play).toContain('multimediaPlaying')
  })

  it('audio-mixer level actions expose both mute and volume', () => {
    for (const t of ['audio-mixer.app-volume', 'audio-mixer.get-levels', 'audio-mixer.volume-control']) {
      const names = availableVarsOf({ actions: [{ type: t, parameters: {} }] }).map((v) => v.name)
      expect(names).toContain('multimediaMuted')
      expect(names).toContain('multimediaVolume')
    }
  })

  it('presets stay bool-only: volume seeds no conditional pair', () => {
    // Volume is numeric: no on/off preset (no icon flip), only a live value.
    // The mute flag on the same actions still offers its bool pair.
    for (const t of ['audio-mixer.volume-control', 'audio-mixer.get-levels', 'audio-mixer.app-volume']) {
      const groups = presetsForAction(t, {})
      expect(groups.length).toBeGreaterThan(0)
      expect(groups.every((g) => g.varName !== 'multimediaVolume')).toBe(true)
    }
  })

  it('focus actions expose the audioFocus family (daemon mirror)', () => {
    const lockNames = availableVarsOf({ actions: [{ type: 'audio-mixer.focus-lock', parameters: {} }] }).map((v) => v.name)
    for (const n of ['audioFocusApp', 'audioFocusTitle', 'audioFocusLocked', 'audioFocusVolume', 'audioFocusMuted']) {
      expect(lockNames).toContain(n)
    }
    // focus-unlock also declares the levels: the toggle path (no lock yet)
    // delegates to focus-lock and publishes them.
    const unlockNames = availableVarsOf({ actions: [{ type: 'audio-mixer.focus-unlock', parameters: {} }] }).map((v) => v.name)
    for (const n of ['audioFocusApp', 'audioFocusTitle', 'audioFocusLocked', 'audioFocusVolume', 'audioFocusMuted']) {
      expect(unlockNames).toContain(n)
    }
  })

  it('focus-lock seeds a locked/free conditional pair (text vars seed nothing)', () => {
    const groups = presetsForAction('audio-mixer.focus-lock', {})
    const focus = groups.find((g) => g.varName === 'audioFocusLocked')
    expect(focus).toBeDefined()
    expect(focus!.on.cond).toBe('audioFocusLocked')
    expect(focus!.off.cond).toBe('audioFocusLocked == falso')
    expect(groups.every((g) => g.varName !== 'audioFocusApp')).toBe(true)
  })

  it('VolumeRange follows live variable.changed without waiting for the REST poll', async () => {
    const fetchMock = async (url: string, init: any) => {
      const body = JSON.parse(init.body)
      if (body.action?.type === 'audio-mixer.get-levels') {
        return { ok: true, json: async () => ({ result: { master: 10, muted: false } }) } as any
      }
      return { ok: true, json: async () => ({ result: { applied: true } }) } as any
    }
    const g = globalThis as any
    const prevFetch = g.fetch
    g.fetch = fetchMock
    try {
      const wrapper = mount(VolumeRange, { props: { apiBase: 'http://localhost:3001' } })
      await flush()
      await wrapper.vm.$nextTick()
      expect(wrapper.find('[data-cy="vol-arc-slider"]').attributes('aria-valuenow')).toBe('10')
      // External OS change arrives as variable.changed → vars store.
      upsertRemoteVar('multimediaVolume', 77, 'numeric')
      upsertRemoteVar('multimediaMuted', true, 'bool')
      await flush()
      await wrapper.vm.$nextTick()
      expect(wrapper.find('[data-cy="vol-arc-slider"]').attributes('aria-valuenow')).toBe('77')
      expect(wrapper.find('[data-cy="vol-muted"]').exists()).toBe(true)
      wrapper.unmount()
    } finally {
      g.fetch = prevFetch
    }
  })

  it('a stale in-flight REST response does not undo a newer live update', async () => {
    let resolveLevels!: (v: any) => void
    const levelsPromise = new Promise((r) => {
      resolveLevels = r
    })
    const g = globalThis as any
    const prevFetch = g.fetch
    // First call (mount refresh) hangs; later calls resolve immediately.
    let calls = 0
    g.fetch = async (url: string, init: any) => {
      const body = JSON.parse(init.body)
      if (body.action?.type === 'audio-mixer.get-levels') {
        calls++
        if (calls === 1) return levelsPromise as any
        return { ok: true, json: async () => ({ result: { master: 10, muted: false } }) } as any
      }
      return { ok: true, json: async () => ({ result: { applied: true } }) } as any
    }
    try {
      const wrapper = mount(VolumeRange, { props: { apiBase: 'http://localhost:3001' } })
      await flush()
      // Live update arrives while the mount REST request is in flight.
      upsertRemoteVar('multimediaVolume', 77, 'numeric')
      upsertRemoteVar('multimediaMuted', true, 'bool')
      await flush()
      // The stale mount response resolves with older values: it must lose.
      resolveLevels({ ok: true, json: async () => ({ result: { master: 10, muted: false } }) })
      await flush()
      await wrapper.vm.$nextTick()
      expect(wrapper.find('[data-cy="vol-arc-slider"]').attributes('aria-valuenow')).toBe('77')
      wrapper.unmount()
    } finally {
      g.fetch = prevFetch
    }
  })
})
