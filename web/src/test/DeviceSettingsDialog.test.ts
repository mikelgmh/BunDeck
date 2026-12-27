import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import DeviceSettingsDialog from '../components/bundeck/DeviceSettingsDialog.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const displayState = { brightness: 80, dimAfterSec: 300, idleMinutes: 15, idleAction: 'dim' }
const calls: Array<{ url: string; init?: any }> = []

const fetchMock = vi.fn(async (url: string, init?: any) => {
  calls.push({ url: String(url), init })
  const u = String(url)
  if (u.includes('/devices/streamdeck/display') && (!init || !init.method || init.method === 'GET')) {
    return { ok: true, status: 200, json: async () => ({ ...displayState }) } as any
  }
  if (u.includes('/devices/streamdeck/display') && init?.method === 'POST') {
    try {
      Object.assign(displayState, JSON.parse(String(init.body ?? '{}')))
    } catch { /* noop */ }
    const { device: _d, ...rest } = displayState as any
    return { ok: true, status: 200, json: async () => ({ ...rest }) } as any
  }
  if (u.includes('/devices/streamdeck/test')) {
    return { ok: true, status: 200, json: async () => ({}) } as any
  }
  if (/\/devices\/[^/]+$/.test(u) && init?.method === 'PUT') {
    return { ok: true, status: 200, json: async () => ({}) } as any
  }
  if (/\/devices\/[^/]+$/.test(u) && init?.method === 'DELETE') {
    return { ok: true, status: 200, json: async () => ({}) } as any
  }
  return { ok: true, status: 200, json: async () => ({}) } as any
})

beforeEach(() => {
  calls.length = 0
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  if (typeof HTMLDialogElement !== 'undefined') {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function (this: any) {
        this.open = true
      } as any
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function (this: any) {
        this.open = false
      } as any
    }
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const mountDialog = () =>
  mount(DeviceSettingsDialog, { props: { apiBase: 'http://localhost:3001/api/v1' } })

describe('DeviceSettingsDialog: Stream Deck', () => {
  it('muestra todo lo funcional (Test LEDs, brillo, dim/sleep, háptica, click, long-press)', async () => {
    const wrapper = mountDialog()
    const vm = wrapper.vm as any
    vm.show({ kind: 'deck', path: 'sd-1', name: 'MK.2', model: 'MK.2', cols: 5, rows: 3, connected: true })
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-device-dialog"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-dialog-title"]').text()).toContain('MK.2')
    expect(wrapper.find('[data-cy="bd-device-test"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-brightness"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-dim-min"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-idle-action"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-idle-min"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-longpress"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-haptic"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-click"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-done"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('Test LEDs llama al daemon y el brillo persiste por dispositivo', async () => {
    const wrapper = mountDialog()
    const vm = wrapper.vm as any
    vm.show({ kind: 'deck', path: 'sd-1', name: 'MK.2', model: 'MK.2', cols: 5, rows: 3, connected: true })
    await flushPromises()
    await wrapper.find('[data-cy="bd-device-test"]').trigger('click')
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/devices/streamdeck/test'),
      expect.anything(),
    )
    await wrapper.find('[data-cy="bd-device-brightness"]').setValue(42)
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    const saved = calls.find((c) => c.url.includes('/devices/streamdeck/display') && c.init?.method === 'POST')
    expect(saved).toBeTruthy()
    expect(String(saved!.init.body)).toContain('42')
    wrapper.unmount()
  })
})

describe('DeviceSettingsDialog: keypad vinculado', () => {
  const kp = {
    kind: 'keypad',
    id: 'kp1',
    name: 'Mi pad',
    cols: 4,
    rows: 5,
    capture_mode: 'exclusive',
    swallow: true,
    layout_map: { '0x53': 0, '0x54': 1 },
  }

  it('capture + explicación, swallow, monitor y editar (paso 3 del wizard); sin Key layout duplicado', async () => {
    const wrapper = mountDialog()
    const vm = wrapper.vm as any
    vm.show(kp as any)
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-device-capture"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-swallow"]').exists()).toBe(true)
    // The duplicated layout (KeypadGridEditor) was removed: the only path is the wizard.
    expect(wrapper.find('[data-cy="keypad-grid"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="keypad-grid-save"]').exists()).toBe(false)
    const edit = wrapper.find('[data-cy="bd-device-edit-keys"]')
    expect(edit.exists()).toBe(true)
    // White primary, like the rest of the section.
    expect(edit.classes()).toContain('bd-pri')
    await edit.trigger('click')
    expect(wrapper.emitted('edit-keys')).toBeTruthy()
    expect((wrapper.emitted('edit-keys') as any[][])[0][0]).toBe('kp1')
    wrapper.unmount()
  })

  it('el monitor en vivo enseña la última tecla del keypad', async () => {
    const wrapper = mountDialog()
    const vm = wrapper.vm as any
    vm.show(kp as any)
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-live"]').exists()).toBe(false)
    window.dispatchEvent(
      new CustomEvent('bundeck:input-key', { detail: { dev: 'kp1', usage: 0x53 } }),
    )
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-live"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('desvincular conserva páginas (PUT hw nulo) y eliminar borra la fila', async () => {
    const wrapper = mountDialog()
    const vm = wrapper.vm as any
    vm.show(kp as any)
    await flushPromises()
    await wrapper.find('[data-cy="bd-device-unlink"]').trigger('click')
    await flushPromises()
    const put = calls.find((c) => c.url.includes('/devices/kp1') && c.init?.method === 'PUT')
    expect(put).toBeTruthy()
    expect(String(put!.init.body)).toContain('hw_serial')
    expect(wrapper.emitted('changed')).toBeTruthy()

    vm.show(kp as any)
    await flushPromises()
    await wrapper.find('[data-cy="bd-device-delete"]').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.url.includes('/devices/kp1') && c.init?.method === 'DELETE')).toBe(true)
    wrapper.unmount()
  })
})
