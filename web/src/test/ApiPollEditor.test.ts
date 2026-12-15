import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import ApiPollEditor from '../components/bundeck/ApiPollEditor.vue'

afterEach(() => {
  vi.unstubAllGlobals()
})

const baseProps = {
  modelValue: { url: 'https://api.example.com/status', method: 'GET', mappings: [] },
  // Real inspector prop shape (already ends with /api/v1).
  apiBase: 'http://localhost:3001/api/v1',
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

  it('test fetch uses the api base exactly once', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ result: { status: 200, ok: true, httpOk: true, values: {}, state: 'ok', preview: '{"v":1}' }, success: true }),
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
    expect(String(url)).toBe('http://localhost:3001/api/v1/actions/execute')
    expect(JSON.parse(init.body).action.type).toBe('http.api-poll')
    wrapper.unmount()
  })

  it('test fetch builds the tree from the source preview, not mapped values', async () => {
    const source = { data: [{ glucose: 123, and: true }] }
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          result: {
            status: 200, ok: true, httpOk: true, state: 'ok',
            values: { glucose: 123, v_and: true },
            preview: JSON.stringify(source),
          },
          success: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(ApiPollEditor, { props: baseProps })
    await wrapper.find('[data-cy="apipoll-test"]').trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="apipoll-result"]').exists()).toBe(true)
    // Source paths, not value keys: data[0].glucose resolves on next poll.
    expect(wrapper.find('[data-cy="apipoll-leaf-data[0].glucose"]').exists()).toBe(true)
    await wrapper.find('[data-cy="apipoll-leaf-data[0].glucose"]').trigger('click')
    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as any
    expect(emitted.mappings ?? []).toEqual([
      expect.objectContaining({ path: 'data[0].glucose', varName: 'glucose', type: 'numeric' }),
    ])
    // Reserved evaluator names are prefixed so the suggestion stays usable.
    await wrapper.find('[data-cy="apipoll-leaf-data[0].and"]').trigger('click')
    const emitted2 = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as any
    expect(emitted2.mappings ?? []).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'data[0].and', varName: 'v_and', type: 'bool' })]),
    )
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
