import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import SchemaForm from '../components/SchemaForm.vue'

const openAppSchema: any = {
  type: 'object',
  properties: {
    path: {
      type: 'string',
      title: 'Ruta del archivo/aplicación',
      description: 'Ruta completa al archivo o aplicación a abrir',
      ui: { component: 'file', type: 'text', placeholder: 'Ruta al archivo/aplicación' }
    }
  },
  required: ['path']
}

const appListProps = {
  schema: openAppSchema,
  modelValue: {},
  pluginId: 'open-app',
  actionId: 'open-app',
  dynamicOptions: { field: 'path', sourceAction: 'app-list', cacheMs: 60000, forwardParams: ['q'] }
}

const appOptions = [
  { value: 'C:\\Windows\\System32\\notepad.exe', label: 'notepad' },
  { value: 'C:\\Windows\\System32\\calc.exe', label: 'calc' }
]

function stubFetch(handler: (url: string) => any) {
  return vi.fn(async (url: string) => handler(String(url)))
}

describe('SchemaForm open-app (file + app-list)', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('muestra combobox dinámico + botón de diálogo para path', async () => {
    vi.stubGlobal('fetch', stubFetch(() => ({
      ok: true,
      json: async () => ({ success: true, options: appOptions, count: 2 })
    })))
    const wrapper = mount(SchemaForm, { props: { ...appListProps } })
    await flushPromises()
    expect(wrapper.find('input#sf-path').exists()).toBe(true)
    expect(wrapper.find('button[title="Seleccionar archivo"]').exists()).toBe(true)
    await wrapper.find('input#sf-path').trigger('focus')
    expect(wrapper.findAll('[data-cy="sf-dyn-opt"]')).toHaveLength(2)
    // Elegir opción fija el valor del campo.
    await wrapper.findAll('[data-cy="sf-dyn-opt"]')[0].trigger('click')
    const emitted = wrapper.emitted('update:modelValue') ?? []
    expect(emitted.at(-1)?.[0]).toMatchObject({ path: 'C:\\Windows\\System32\\notepad.exe' })
    wrapper.unmount()
  })

  it('al escribir re-pide con debounce 250 ms pasando q', async () => {
    vi.useFakeTimers()
    const fetchMock = stubFetch(() => ({
      ok: true,
      json: async () => ({ success: true, options: appOptions, count: 2 })
    }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(SchemaForm, { props: { ...appListProps } })
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await wrapper.find('input#sf-path').setValue('note')
    await flushPromises()
    // Debounce: aún sin re-pedir.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [, init] = fetchMock.mock.calls[1]
    expect(JSON.parse(String(init.body)).params).toMatchObject({ q: 'note' })
    wrapper.unmount()
  })

  it('diálogo 501 → avisa "solo en este PC" sin romper el campo', async () => {
    const alertMock = vi.fn()
    vi.stubGlobal('alert', alertMock)
    vi.stubGlobal('fetch', stubFetch((url) => {
      if (url.includes('/plugins/action-options')) {
        return { ok: true, json: async () => ({ success: true, options: appOptions, count: 2 }) }
      }
      if (url.endsWith('/config')) {
        return { ok: true, json: async () => ({ apiPort: 3001 }) }
      }
      if (url.includes('/files/select')) {
        return { ok: false, status: 501, json: async () => ({ success: false, error: 'solo sesión local' }) }
      }
      throw new Error(`fetch inesperado: ${url}`)
    }))
    const wrapper = mount(SchemaForm, { props: { ...appListProps } })
    await flushPromises()
    await wrapper.find('button[title="Seleccionar archivo"]').trigger('click')
    await flushPromises()
    expect(alertMock).toHaveBeenCalledTimes(1)
    expect(String(alertMock.mock.calls[0][0])).toMatch(/este PC/i)
    expect(wrapper.emitted('update:modelValue') ?? []).toHaveLength(0)
    wrapper.unmount()
  })
})
