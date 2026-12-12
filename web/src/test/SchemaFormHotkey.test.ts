import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import SchemaForm from '../components/SchemaForm.vue'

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
})
