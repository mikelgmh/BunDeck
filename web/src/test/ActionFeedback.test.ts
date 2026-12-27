import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { useStreamDeck } from '../composables/useStreamDeck'

const Harness = defineComponent({
  setup(_, { expose }) {
    const sd = useStreamDeck()
    expose({ sd })
    return () => h('div')
  },
})

const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as any)

beforeEach(() => {
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const mountSd = () => mount(Harness) as any

describe('action.started/finished/error → estado de ejecución + toast', () => {
  it('started marca la tecla y finished la libera', async () => {
    const wrapper = mountSd()
    const sd = (wrapper.vm as any).sd
    await sd.handleWebSocketMessage({
      type: 'action.started',
      payload: { actionId: 'run1:discord.toggle-mute', context: { position: 2 } },
    })
    expect(sd.executingButtons.value).toContain(2)
    // Duplicate (local push + WS echo): a single entry.
    await sd.handleWebSocketMessage({
      type: 'action.started',
      payload: { actionId: 'run1:discord.toggle-mute', context: { position: 2 } },
    })
    expect(sd.executingButtons.value.filter((p: number) => p === 2)).toHaveLength(1)
    // The daemon's finished carries no context: remembered from the started.
    await sd.handleWebSocketMessage({ type: 'action.finished', payload: { actionId: 'run1:discord.toggle-mute' } })
    expect(sd.executingButtons.value).not.toContain(2)
    wrapper.unmount()
  })

  it('finished con contexto libera aunque no hubiera started', async () => {
    const wrapper = mountSd()
    const sd = (wrapper.vm as any).sd
    sd.executingButtons.value.push(4)
    await sd.handleWebSocketMessage({ type: 'action.finished', payload: { context: { position: 4 } } })
    expect(sd.executingButtons.value).not.toContain(4)
    wrapper.unmount()
  })

  it('error con posición libera la tecla y avisa con origen', async () => {
    const wrapper = mountSd()
    const sd = (wrapper.vm as any).sd
    const events: any[] = []
    const handler = (e: Event) => events.push((e as CustomEvent).detail)
    window.addEventListener('bundeck:action-error', handler as EventListener)
    sd.plugins.value = [['pc-vitals', {
      manifest: { name: 'PC Vitals' },
      actions: [['summary', { name: 'Resumen del sistema' }]],
    }]]
    await sd.handleWebSocketMessage({
      type: 'action.started',
      payload: { actionId: 'r9', context: { position: 3 } },
    })
    expect(sd.executingButtons.value).toContain(3)
    await sd.handleWebSocketMessage({
      type: 'action.error',
      payload: { actionId: 'r9', actionType: 'pc-vitals.summary', position: 3, error: 'boom' },
    })
    await flushPromises()
    expect(sd.executingButtons.value).not.toContain(3)
    expect(events).toHaveLength(1)
    expect(events[0].message).toContain('Resumen del sistema')
    expect(events[0].message).toContain('tecla 4')
    window.removeEventListener('bundeck:action-error', handler as EventListener)
    wrapper.unmount()
  })

  it('started sin posición no rompe ni marca nada', async () => {
    const wrapper = mountSd()
    const sd = (wrapper.vm as any).sd
    await sd.handleWebSocketMessage({ type: 'action.started', payload: { actionId: 'rx' } })
    expect(sd.executingButtons.value).toEqual([])
    await sd.handleWebSocketMessage({ type: 'action.finished', payload: { actionId: 'rx' } })
    expect(sd.executingButtons.value).toEqual([])
    wrapper.unmount()
  })
})
