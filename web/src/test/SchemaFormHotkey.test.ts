import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import SchemaForm from '../components/SchemaForm.vue'

afterEach(() => {
  vi.unstubAllGlobals()
})

const hotkeySchema: any = {
  type: 'object',
  properties: {
    keys: {
      type: 'string',
      title: 'Teclas',
      description: 'Tecla a pulsar',
      ui: { component: 'hotkey', type: 'text', placeholder: 'ctrl+c, alt+tab, etc' },
    },
  },
  required: ['keys'],
}

describe('SchemaForm hotkey recorder', () => {
  it('muestra botón Grabar para el campo keys', () => {
    const wrapper = mount(SchemaForm, {
      props: { schema: hotkeySchema, modelValue: { keys: 'ctrl+c' }, pluginId: 'hotkey', actionId: 'hotkey' },
    })
    const btn = wrapper.find('[data-cy="sf-hotkey-rec-keys"]')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toMatch(/Grabar|Record/)
    expect((wrapper.find('[data-cy="sf-hotkey-input-keys"]').element as HTMLInputElement).value).toBe('ctrl+c')
    wrapper.unmount()
  })

  it('graba ctrl+shift+m al pulsar las teclas', async () => {
    const wrapper = mount(SchemaForm, {
      props: { schema: hotkeySchema, modelValue: {}, pluginId: 'hotkey', actionId: 'hotkey' },
      attachTo: document.body,
    })
    await wrapper.find('[data-cy="sf-hotkey-rec-keys"]').trigger('click')
    expect(wrapper.find('[data-cy="sf-hotkey-hint"]').exists()).toBe(true)
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'm', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }),
    )
    await wrapper.vm.$nextTick()
    const emitted = wrapper.emitted('update:modelValue') ?? []
    expect(emitted.at(-1)?.[0]).toMatchObject({ keys: 'ctrl+shift+m' })
    wrapper.unmount()
  })

  it('Escape cancela sin emitir', async () => {    const wrapper = mount(SchemaForm, {
      props: { schema: hotkeySchema, modelValue: { keys: 'ctrl+c' }, pluginId: 'hotkey', actionId: 'hotkey' },
      attachTo: document.body,
    })
    await wrapper.find('[data-cy="sf-hotkey-rec-keys"]').trigger('click')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('update:modelValue') ?? []).toHaveLength(0)
    wrapper.unmount()
  })

  it('graba ctrl+printscreen si el navegador entrega el evento', async () => {
    const wrapper = mount(SchemaForm, {
      props: { schema: hotkeySchema, modelValue: {}, pluginId: 'hotkey', actionId: 'hotkey' },
      attachTo: document.body,
    })
    await wrapper.find('[data-cy="sf-hotkey-rec-keys"]').trigger('click')
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'PrintScreen', ctrlKey: true, bubbles: true, cancelable: true }),
    )
    await wrapper.vm.$nextTick()
    const emitted = wrapper.emitted('update:modelValue') ?? []
    expect(emitted.at(-1)?.[0]).toMatchObject({ keys: 'ctrl+printscreen' })
    wrapper.unmount()
  })

  it('usa la captura global del launcher cuando el daemon la ofrece', async () => {
    const calls: Array<{ url: string; body: any }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: any) => {
        const body = init?.body ? JSON.parse(String(init.body)) : null
        calls.push({ url: String(url), body })
        if (String(url).endsWith('/config')) {
          return { ok: true, json: async () => ({ apiPort: 3001 }) }
        }
        if (String(url).includes('/hotkey-capture/start')) {
          return { ok: true, json: async () => ({ success: true, session: body.session, timeoutMs: 20000 }) }
        }
        return { ok: true, json: async () => ({ session: body?.session, status: 'pending', combo: null }) }
      }),
    )
    const wrapper = mount(SchemaForm, {
      props: { schema: hotkeySchema, modelValue: {}, pluginId: 'hotkey', actionId: 'hotkey' },
      attachTo: document.body,
    })
    await wrapper.find('[data-cy="sf-hotkey-rec-keys"]').trigger('click')
    await flushPromises()
    const start = calls.find((c) => c.url.includes('/hotkey-capture/start'))
    expect(start?.body.session).toBeTruthy()
    // The daemon broadcasts the result over WS (the launcher already captured).
    window.dispatchEvent(
      new CustomEvent('bundeck:hotkey-capture-result', {
        detail: { session: start!.body.session, status: 'captured', combo: 'ctrl+printscreen' },
      }),
    )
    await flushPromises()
    const emitted = wrapper.emitted('update:modelValue') ?? []
    expect(emitted.at(-1)?.[0]).toMatchObject({ keys: 'ctrl+printscreen' })
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('si la captura global no está disponible, sigue el grabador local', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, json: async () => ({ apiPort: 3001 }) }
        }
        // Old daemon / tunnel: 501 on start.
        return { ok: false, status: 501, json: async () => ({ success: false }) }
      }),
    )
    const wrapper = mount(SchemaForm, {
      props: { schema: hotkeySchema, modelValue: {}, pluginId: 'hotkey', actionId: 'hotkey' },
      attachTo: document.body,
    })
    await wrapper.find('[data-cy="sf-hotkey-rec-keys"]').trigger('click')
    await flushPromises()
    // The local recorder stays active and records.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'm', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }),
    )
    await wrapper.vm.$nextTick()
    const emitted = wrapper.emitted('update:modelValue') ?? []
    expect(emitted.at(-1)?.[0]).toMatchObject({ keys: 'ctrl+shift+m' })
    wrapper.unmount()
    vi.unstubAllGlobals()
  })
})
