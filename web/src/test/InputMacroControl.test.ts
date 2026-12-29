import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import InputMacroControl from '../components/bundeck/widgets/InputMacroControl.vue'
import { useI18nStore } from '../composables/useI18n'

interface Macro { id: string; name: string; createdAt: number; updatedAt: number; durationMs: number; eventCount: number }

function fakeDaemon() {
  const state = {
    macros: [] as Macro[],
    recording: { recording: false, name: null as string | null, startedAt: null as number | null, elapsedMs: 0, eventCount: 0 },
  }
  const calls: Array<{ type: string; parameters: Record<string, unknown> }> = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const type = String(body?.action?.type ?? '')
    const parameters = (body?.action?.parameters ?? {}) as Record<string, unknown>
    calls.push({ type, parameters })
    let result: unknown = {}
    if (type === 'input-macro.list') {
      result = {
        macros: state.macros,
        recording: state.recording,
        playing: null,
        capabilities: { platform: 'win32', canRecord: true, canPlay: true, recordBackend: 'launcher-hook', playBackend: 'sendinput', recordHint: '', playHint: '', needsPermission: false },
      }
    } else if (type === 'input-macro.record-start') {
      state.recording = { recording: true, name: String(parameters.name || 'Macro 1'), startedAt: Date.now(), elapsedMs: 0, eventCount: 2 }
      result = { recording: true }
    } else if (type === 'input-macro.record-stop') {
      state.macros.push({ id: 'm_1', name: 'demo', createdAt: 1, updatedAt: 1, durationMs: 1200, eventCount: 3 })
      state.recording = { recording: false, name: null, startedAt: null, elapsedMs: 0, eventCount: 0 }
      result = { macro: state.macros[0], warning: null }
    } else if (type === 'input-macro.play') {
      result = { macroId: 'm_1', playedEvents: 3, totalEvents: 3, stopped: false }
    } else if (type === 'input-macro.rename') {
      const m = state.macros.find((x) => x.id === parameters.macroId)
      if (m) m.name = String(parameters.name)
      result = { macro: m }
    } else if (type === 'input-macro.delete') {
      state.macros = state.macros.filter((x) => x.id !== parameters.macroId)
      result = { deleted: true }
    }
    return new Response(JSON.stringify({ success: true, result }), { status: 200 })
  })
  return { state, calls, fetchMock }
}

describe('InputMacroControl', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    useI18nStore().setLocale('es')
  })

  it('renders Spanish by default and English after a locale switch', async () => {
    const { fetchMock } = fakeDaemon()
    vi.stubGlobal('fetch', fetchMock)
    const i18n = useI18nStore()
    i18n.setLocale('es')
    const wrapper = mount(InputMacroControl, {
      props: { action: { type: 'input-macro.list', parameters: {} }, apiBase: '' },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('MACRO DE ENTRADA')
    expect(wrapper.get('[data-cy="im-record"]').text()).toContain('Grabar')

    i18n.setLocale('en')
    await flushPromises()
    expect(wrapper.text()).toContain('INPUT MACRO')
    expect(wrapper.get('[data-cy="im-record"]').text()).toContain('Record')
    wrapper.unmount()
  })

  it('records with a live counter, then lists the saved macro', async () => {
    const { calls, fetchMock } = fakeDaemon()
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(InputMacroControl, {
      props: { action: { type: 'input-macro.list', parameters: {} }, apiBase: '' },
    })
    await flushPromises()
    expect(wrapper.find('[data-cy="im-counter"]').exists()).toBe(false)

    await wrapper.get('[data-cy="im-record"]').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.type === 'input-macro.record-start')).toBe(true)
    expect(wrapper.find('[data-cy="im-counter"]').exists()).toBe(true)

    await wrapper.get('[data-cy="im-stop-record"]').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.type === 'input-macro.record-stop')).toBe(true)
    expect(wrapper.find('[data-cy="im-list"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('demo')
    wrapper.unmount()
  })

  it('plays, renames and deletes macros from the list', async () => {
    const { state, calls, fetchMock } = fakeDaemon()
    state.macros.push({ id: 'm_1', name: 'demo', createdAt: 1, updatedAt: 1, durationMs: 1200, eventCount: 3 })
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(InputMacroControl, {
      props: { action: { type: 'input-macro.play', parameters: { macroId: 'm_1' } }, apiBase: '' },
    })
    await flushPromises()

    await wrapper.get('[data-cy="im-play-m_1"]').trigger('click')
    await flushPromises()
    const play = calls.filter((c) => c.type === 'input-macro.play').at(-1)
    expect(play?.parameters).toMatchObject({ macroId: 'm_1', speed: 1, repetitions: 1 })

    await wrapper.get('[data-cy="im-rename-m_1"]').trigger('click')
    await wrapper.get('[data-cy="im-rename-input-m_1"]').setValue('renamed')
    await wrapper.get('[data-cy="im-rename-save-m_1"]').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.type === 'input-macro.rename' && c.parameters.name === 'renamed')).toBe(true)
    expect(wrapper.text()).toContain('renamed')

    await wrapper.get('[data-cy="im-delete-m_1"]').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.type === 'input-macro.delete')).toBe(true)
    expect(wrapper.find('[data-cy="im-list"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps controls inert in read-only mode', async () => {
    const { state, fetchMock } = fakeDaemon()
    state.macros.push({ id: 'm_1', name: 'demo', createdAt: 1, updatedAt: 1, durationMs: 1200, eventCount: 3 })
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(InputMacroControl, {
      props: { action: { type: 'input-macro.list', parameters: {} }, apiBase: '', readonly: true },
    })
    await flushPromises()
    expect((wrapper.get('[data-cy="im-record"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-cy="im-play-m_1"]').element as HTMLButtonElement).disabled).toBe(true)
    wrapper.unmount()
  })

  it('shows the macOS accessibility hint when the platform needs permission', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: true,
      result: {
        macros: [],
        recording: { recording: false, name: null, startedAt: null, elapsedMs: 0, eventCount: 0 },
        playing: null,
        capabilities: {
          platform: 'darwin', canRecord: true, canPlay: true,
          recordBackend: 'cgeventtap', playBackend: 'osascript',
          recordHint: 'macOS requires the Accessibility permission',
          playHint: '', needsPermission: true,
        },
      },
    }), { status: 200 })))
    useI18nStore().setLocale('en')
    const wrapper = mount(InputMacroControl, {
      props: { action: { type: 'input-macro.list', parameters: {} }, apiBase: '' },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('Accessibility')
    wrapper.unmount()
  })
})
