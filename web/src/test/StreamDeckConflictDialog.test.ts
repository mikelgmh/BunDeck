import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import StreamDeckConflictDialog from '../components/bundeck/StreamDeckConflictDialog.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const showModalMock = vi.fn()
const showMock = vi.fn()
const closeMock = vi.fn()

function stubDialog() {
  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal = function (this: any) {
      showModalMock()
      this.open = true
    } as any
    ;(HTMLDialogElement.prototype as any).show = function (this: any) {
      showMock()
      this.open = true
    }
    HTMLDialogElement.prototype.close = function (this: any) {
      closeMock()
      this.open = false
    } as any
  }
}

const calls: Array<{ url: string; init?: any }> = []
let statusQueue: any[] = []
const fetchMock = vi.fn(async (url: string, init?: any) => {
  calls.push({ url: String(url), init })
  const u = String(url)
  if (u.endsWith('/config')) return { ok: false, status: 404, json: async () => ({}) } as any
  if (u.endsWith('/devices/streamdeck/status')) {
    const next = statusQueue.length > 0 ? statusQueue.shift() : statusQueue[statusQueue.length - 1]
    return { ok: true, status: 200, json: async () => next ?? {} } as any
  }
  if (u.endsWith('/devices/streamdeck/close-official')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({ closed: [{ name: 'StreamDeck.exe', pid: 7 }], remaining: [], detected: false }),
    } as any
  }
  if (u.endsWith('/devices/streamdeck/connect')) {
    return { ok: true, status: 200, json: async () => ({ success: true, connectedDevice: 'hid-1' }) } as any
  }
  return { ok: true, status: 200, json: async () => ({}) } as any
})

const processStatus = {
  isConnected: false,
  conflict: {
    detected: true,
    processes: [{ name: 'StreamDeck.exe', pid: 28708 }],
    hidBusyHint: false,
    reason: 'process',
  },
}
const hidStatus = {
  isConnected: false,
  conflict: { detected: false, processes: [], hidBusyHint: true, reason: 'hid-busy' },
}
const cleanStatus = {
  isConnected: true,
  connectedDevice: 'hid-1',
  conflict: { detected: false, processes: [], hidBusyHint: false, reason: 'none' },
}

let wrappers: any[] = []

beforeEach(() => {
  calls.length = 0
  statusQueue = []
  fetchMock.mockClear()
  showModalMock.mockClear()
  showMock.mockClear()
  closeMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  stubDialog()
})

afterEach(() => {
  for (const w of wrappers) {
    try {
      w.unmount()
    } catch {
      /* noop */
    }
  }
  wrappers = []
  vi.unstubAllGlobals()
})

async function mountDialog() {
  const w = mount(StreamDeckConflictDialog, { attachTo: document.body })
  wrappers.push(w)
  // The initial refresh chains a dynamic import + 2 fetches: wait for
  // status to come back before asserting (no long fixed sleep).
  for (let i = 0; i < 100; i++) {
    await flushPromises()
    if (calls.some((c) => c.url.endsWith('/devices/streamdeck/status'))) break
    await new Promise((r) => setTimeout(r, 5))
  }
  await flushPromises()
  await new Promise((r) => setTimeout(r, 10))
  await flushPromises()
  return w
}

describe('StreamDeckConflictDialog', () => {
  it('proceso oficial → diálogo bloqueante con botón Re-escanear/Reconectar', async () => {
    statusQueue = [processStatus]
    const w = await mountDialog()
    expect(showModalMock).toHaveBeenCalled()
    expect(showMock).not.toHaveBeenCalled()
    // Visible processes and a reconnect button with the required data-cy.
    expect(w.find('[data-cy="streamdeck-conflict-processes"]').text()).toContain('StreamDeck.exe')
    const reconnect = w.find('[data-cy="streamdeck-reconnect"]')
    expect(reconnect.exists()).toBe(true)
    expect(reconnect.text()).toBe('bd.sdConflictReconnect')
  })

  it('hid-busy sin proceso NI flujo previo → NO se muestra (instalación sin USB)', async () => {
    statusQueue = [hidStatus]
    const w = await mountDialog()
    expect(showModalMock).not.toHaveBeenCalled()
    // With no previous process nor manual action, automatic polling does not bother:
    // screenless machines see no notice at all.
    expect(showMock).not.toHaveBeenCalled()
    expect(w.vm.variant).toBe(null)
  })

  it('transición proceso → hid-busy sí muestra el aviso no bloqueante', async () => {
    statusQueue = [processStatus, hidStatus]
    const w = await mountDialog()
    expect(showModalMock).toHaveBeenCalled()
    // Second tick: process already dead but HID not ready yet → hid notice.
    await (w.vm as any).refresh()
    await flushPromises()
    await new Promise((r) => setTimeout(r, 10))
    await flushPromises()
    expect(showMock).toHaveBeenCalled()
    expect(w.text()).toContain('bd.sdConflictHidBusyTitle')
    expect(w.text()).toContain('bd.sdConflictHidBusyMessage')
    // In the HID variant there is no app-close button, but there is reconnection.
    expect(w.find('[data-cy="streamdeck-conflict-close-app"]').exists()).toBe(false)
    expect(w.find('[data-cy="streamdeck-reconnect"]').exists()).toBe(true)
  })

  it('tras cerrar la app oficial llama automáticamente a POST /connect', async () => {
    // First status: conflict; after closing: clean.
    statusQueue = [processStatus, cleanStatus, cleanStatus]
    const w = await mountDialog()
    expect(showModalMock).toHaveBeenCalled()
    await w.find('[data-cy="streamdeck-conflict-close-app"]').trigger('click')
    await flushPromises()
    await flushPromises()
    const urls = calls.map((c) => c.url)
    expect(urls.some((u) => u.endsWith('/devices/streamdeck/close-official'))).toBe(true)
    const connectCalls = calls.filter((c) => c.url.endsWith('/devices/streamdeck/connect'))
    expect(connectCalls.length).toBeGreaterThanOrEqual(1)
    expect(connectCalls[0].init?.method).toBe('POST')
    // After a clean reconnect, the dialog closes.
    expect(closeMock).toHaveBeenCalled()
  })

  it('recheck sin conflicto llama automáticamente a POST /connect', async () => {
    statusQueue = [cleanStatus, cleanStatus]
    const w = await mountDialog()
    await w.find('[data-cy="streamdeck-conflict-recheck"]').trigger('click')
    await flushPromises()
    await flushPromises()
    const connectCalls = calls.filter((c) => c.url.endsWith('/devices/streamdeck/connect'))
    expect(connectCalls.length).toBeGreaterThanOrEqual(1)
    expect(connectCalls[0].init?.method).toBe('POST')
  })

  it('botón Re-escanear/Reconectar llama a POST /connect y refresca', async () => {
    statusQueue = [hidStatus, cleanStatus, cleanStatus]
    const w = await mountDialog()
    await w.find('[data-cy="streamdeck-reconnect"]').trigger('click')
    await flushPromises()
    await flushPromises()
    const connectCalls = calls.filter((c) => c.url.endsWith('/devices/streamdeck/connect'))
    expect(connectCalls.length).toBeGreaterThanOrEqual(1)
  })
})
