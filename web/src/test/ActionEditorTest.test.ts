import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ActionEditor from '../components/ActionEditor.vue'

// Mock of the i18n store (same pattern as ButtonEditor.test.ts)
vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))
vi.mock('../composables/usePluginLocale', () => ({
  usePluginLocale: () => ({
    currentLocale: { value: 'es' },
    localizeActionField: (_a: any, _f: string, _l: string, fb: string) => fb,
  }),
}))

const action = { type: 'shell.shell', parameters: { cmd: 'echo hi' } }

function mountEditor(fetchImpl: (url: string, init: any) => Promise<any>) {
  vi.stubGlobal('fetch', fetchImpl as any)
  return mount(ActionEditor, {
    props: { action, index: 0, plugins: [], apiBase: 'http://localhost:3001', availablePages: [] },
    global: { stubs: ['SchemaForm'] },
  })
}

describe('ActionEditor probar', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('dispara POST /api/v1/actions/execute y muestra OK', async () => {
    const calls: Array<{ url: string; init: any }> = []
    const wrapper = mountEditor(async (url: string, init: any) => {
      calls.push({ url, init })
      return { ok: true, json: async () => ({ success: true }) }
    })
    await wrapper.find('[data-cy="bd-action-test"]').trigger('click')
    await flushPromises()
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://localhost:3001/api/v1/actions/execute')
    const body = JSON.parse(calls[0].init.body)
    expect(body.action).toEqual({ type: 'shell.shell', parameters: { cmd: 'echo hi' } })
    expect(body.context).toEqual({ source: 'ui-test' })
    expect(wrapper.find('[data-cy="bd-action-test-result"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-action-test-result"]').text()).toContain('bd.actionTestOk')
  })

  it('muestra el error del daemon sin romper el editor', async () => {
    const wrapper = mountEditor(async () => ({
      ok: true,
      json: async () => ({ success: false, error: 'boom' }),
    }))
    await wrapper.find('[data-cy="bd-action-test"]').trigger('click')
    await flushPromises()
    const el = wrapper.find('[data-cy="bd-action-test-result"]')
    expect(el.exists()).toBe(true)
    expect(el.text()).toContain('boom')
  })
})
