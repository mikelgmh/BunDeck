/**
 * DemoWidgetHost (T3.1): contrato postMessage de la preview viva.
 * Origen esperado por ?parent=; origen invalido ignorado; payload invalido
 * responde error tipado; los clicks no emiten ejecucion alguna.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import DemoWidgetHost from '../components/bundeck/DemoWidgetHost.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({ t: (key: string) => key }),
}))

const PARENT = 'https://market.example'

function setParentQuery() {
  window.history.pushState({}, '', `/demo/?parent=${encodeURIComponent(PARENT)}`)
}

function send(data: unknown, origin = PARENT) {
  window.dispatchEvent(new MessageEvent('message', { data, origin }))
}

describe('DemoWidgetHost', () => {
  beforeEach(() => {
    setParentQuery()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('monta el tile real con un widget plain valido y responde ready', async () => {
    const postSpy = vi.spyOn(window, 'postMessage')
    const wrapper = mount(DemoWidgetHost, { attachTo: document.body })
    await flushPromises()
    send({
      type: 'bundeck-demo:init',
      widget: { id: 'demo-1', kind: 'action', label: 'Hola', icon: 'Star', x: 0, y: 0, w: 1, h: 1 },
    })
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-demo-stage"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-widget-action-btn"]').exists()).toBe(true)
    const sent = postSpy.mock.calls.map((c: any) => c[0])
    expect(sent).toContainEqual({ type: 'bundeck-demo:ready' })
    wrapper.unmount()
  })

  it('ignora mensajes de otro origen', async () => {
    const wrapper = mount(DemoWidgetHost, { attachTo: document.body })
    await flushPromises()
    send({
      type: 'bundeck-demo:init',
      widget: { id: 'demo-1', kind: 'action', label: 'Hola', x: 0, y: 0, w: 1, h: 1 },
    }, 'https://evil.example')
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-demo-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-widget-action-btn"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('payload invalido responde error tipado y no pinta nada', async () => {
    const postSpy = vi.spyOn(window, 'postMessage')
    const wrapper = mount(DemoWidgetHost, { attachTo: document.body })
    await flushPromises()
    send({ type: 'bundeck-demo:init' })
    await flushPromises()
    const errs = postSpy.mock.calls.map((c: any) => c[0]).filter((m: any) => m?.type === 'bundeck-demo:error')
    expect(errs.length).toBeGreaterThan(0)
    expect(wrapper.find('[data-cy="bd-demo-empty"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('los clicks en el stage no ejecutan acciones ni llaman a la red', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    vi.stubGlobal('fetch', fetchSpy)
    const wrapper = mount(DemoWidgetHost, { attachTo: document.body })
    await flushPromises()
    send({
      type: 'bundeck-demo:init',
      widget: { id: 'demo-1', kind: 'action', label: 'Hola', icon: 'Star', x: 0, y: 0, w: 1, h: 1 },
    })
    await flushPromises()
    await wrapper.find('[data-cy="bd-demo-stage"]').trigger('click')
    const btn = wrapper.find('[data-cy="bd-widget-action-btn"]')
    if (btn.exists()) await btn.trigger('click')
    expect(fetchSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
