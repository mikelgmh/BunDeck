import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import ApiPollEditor from '../components/bundeck/ApiPollEditor.vue'

afterEach(() => {
  vi.unstubAllGlobals()
})

const baseProps = {
  modelValue: { url: 'https://api.example.com/status', method: 'GET', mappings: [] },
  apiBase: 'http://localhost:3001',
}

describe('ApiPollEditor', () => {
  it('renders the poll form in English', () => {
    const wrapper = mount(ApiPollEditor, { props: baseProps })
    expect(wrapper.find('[data-cy="apipoll-editor"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="apipoll-url"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="apipoll-method"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="apipoll-headers"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="apipoll-query"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="apipoll-body"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="apipoll-interval"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="apipoll-test"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Mappings')
    wrapper.unmount()
  })

  it('adds and edits a mapping row', async () => {
    const wrapper = mount(ApiPollEditor, { props: baseProps })
    await wrapper.find('[data-cy="apipoll-add-mapping"]').trigger('click')
    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as any
    expect(emitted.mappings).toHaveLength(1)
    await wrapper.setProps({ modelValue: emitted })
    await wrapper.find('[data-cy="apipoll-mapping-0-path"]').setValue('data[0].glucose')
    const emitted2 = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as any
    expect(emitted2.mappings[0].path).toBe('data[0].glucose')
    wrapper.unmount()
  })

  it('test fetch shows leaf fields and clicking adds a suggested mapping', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ result: { status: 200, ok: true, httpOk: true, values: { glucose: 123 }, state: 'ok' }, success: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(ApiPollEditor, { props: baseProps })
    await wrapper.find('[data-cy="apipoll-test"]').trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await wrapper.vm.$nextTick()
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0] as any[]
    expect(String(url)).toContain('/api/v1/actions/execute')
    expect(JSON.parse(init.body).action.type).toBe('http.api-poll')
    expect(wrapper.find('[data-cy="apipoll-result"]').exists()).toBe(true)
    // The values object flattens to leaf `glucose`.
    expect(wrapper.find('[data-cy="apipoll-leaf-glucose"]').exists()).toBe(true)
    await wrapper.find('[data-cy="apipoll-leaf-glucose"]').trigger('click')
    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as any
    expect(emitted.mappings ?? []).toEqual([
      expect.objectContaining({ path: 'glucose', varName: 'glucose', type: 'numeric' }),
    ])
    wrapper.unmount()
  })

  it('surfaces daemon HTTP errors without throwing', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ result: { status: 500, ok: false, httpOk: false, values: {}, state: 'error' }, success: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(ApiPollEditor, { props: baseProps })
    await wrapper.find('[data-cy="apipoll-test"]').trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="apipoll-error"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
