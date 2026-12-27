import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { isValidPairCode, toggleInList } from '../composables/useRemote'
import RemotePane from '../components/bundeck/RemotePane.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const statusOk = {
  deviceId: 'dev-local-12345678',
  fingerprint: 'ab12:34cd:56ef:78ab:90cd:12ef:34ab:56cd',
  publicKey: 'cHViLWtleQ==',
  relay: { url: '', status: 'disabled' },
  pending: 0,
  trusted: 0,
  policy: ['page.select', 'button.press'],
}

function mockFetch() {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const method = init?.method ?? 'GET'
    if (u.endsWith('/config')) return { ok: true, json: async () => ({ apiPort: 3001, wsPort: 3003 }) }
    if (u.includes('/remote/status')) return { ok: true, json: async () => statusOk }
    if (u.includes('/remote/devices') && method === 'GET') return { ok: true, json: async () => ({ devices: [] }) }
    if (u.includes('/remote/pair-code')) {
      return { ok: true, json: async () => ({ code: '482913', fingerprint: statusOk.fingerprint, expiresAt: Date.now() + 600000 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

describe('useRemote helpers', () => {
  it('isValidPairCode solo acepta 6 dígitos', () => {
    expect(isValidPairCode('482913')).toBe(true)
    expect(isValidPairCode(' 482913 ')).toBe(true)
    expect(isValidPairCode('abc')).toBe(false)
    expect(isValidPairCode('12345')).toBe(false)
    expect(isValidPairCode('')).toBe(false)
  })

  it('toggleInList añade y quita', () => {
    expect(toggleInList(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggleInList(['a', 'b'], 'b')).toEqual(['a'])
  })
})

describe('RemotePane', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    // Prevents the panel from opening a real WebSocket (jsdom/undici): minimal mock.
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = 1
        readyState = 1
        onopen: ((e?: unknown) => void) | null = null
        onmessage: ((e?: unknown) => void) | null = null
        onclose: ((e?: unknown) => void) | null = null
        onerror: ((e?: unknown) => void) | null = null
        send() {}
        close() {}
      }
    )
  })

  it('muestra generar código, aceptar y lista vacía con data-cy', async () => {
    vi.stubGlobal('fetch', mockFetch())
    const wrapper = mount(RemotePane)
    await flushPromises()
    expect(wrapper.find('[data-cy="remote-pane"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="remote-gen-code"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="remote-accept-code"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="remote-accept-device"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="remote-accept-pubkey"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="remote-accept-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="remote-rotate"]').exists()).toBe(true)
  })

  it('Entrar desde internet es la primera tarjeta (vía principal)', async () => {
    vi.stubGlobal('fetch', mockFetch())
    const wrapper = mount(RemotePane)
    await flushPromises()
    const html = wrapper.html()
    expect(html.indexOf('data-cy="remote-ui-section"')).toBeGreaterThan(-1)
    expect(html.indexOf('data-cy="remote-pair-section"')).toBeGreaterThan(-1)
    expect(html.indexOf('data-cy="remote-ui-section"')).toBeLessThan(html.indexOf('data-cy="remote-pair-section"'))
    // No state churro: neither a local fingerprint nor a relay badge.
    expect(wrapper.find('[data-cy="remote-status"]').exists()).toBe(false)
  })

  it('generar código muestra el código con data-cy', async () => {
    vi.stubGlobal('fetch', mockFetch())
    const wrapper = mount(RemotePane)
    await flushPromises()
    await wrapper.find('[data-cy="remote-gen-code"]').trigger('click')
    await flushPromises()
    const code = wrapper.find('[data-cy="remote-pair-code"]')
    expect(code.exists()).toBe(true)
    expect(code.text()).toContain('482913')
  })

  it('lista navegadores conocidos con olvidar (el propio marcado)', async () => {
    const unified = [
      { id: 'hw1', name: 'Deck', kind: 'deck', source: 'hardware', online: true },
      { id: 'b1', name: 'Brave', kind: 'browser', source: 'browser', online: true },
      { id: 'b2', name: 'Chrome', kind: 'browser', source: 'browser', online: false },
    ]
    const base = mockFetch()
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/v1/devices') && (init?.method ?? 'GET') === 'GET') {
        return { ok: true, json: async () => unified }
      }
      return base(url, init)
    })
    vi.stubGlobal('fetch', fetchMock)
    window.localStorage.setItem('bundeck_device_id', 'b1')
    try {
      const wrapper = mount(RemotePane)
      await flushPromises()
      expect(wrapper.find('[data-cy="remote-browsers"]').exists()).toBe(true)
      // Hardware does not appear here (it is managed in Devices).
      expect(wrapper.findAll('[data-cy="remote-browser-item"]').length).toBe(2)
      // Its own marked and with no trash can; the foreign one with a trash can.
      expect(wrapper.find('[data-cy="remote-browser-forget"][data-id="b1"]').exists()).toBe(false)
      const forgetB2 = wrapper.find('[data-cy="remote-browser-forget"][data-id="b2"]')
      expect(forgetB2.exists()).toBe(true)
      await forgetB2.trigger('click')
      await flushPromises()
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/devices/b2'),
        expect.objectContaining({ method: 'DELETE' })
      )
      wrapper.unmount()
    } finally {
      window.localStorage.removeItem('bundeck_device_id')
    }
  })

  it('separa las dos funciones en dos tarjetas con título e icono propios', async () => {
    vi.stubGlobal('fetch', mockFetch())
    const wrapper = mount(RemotePane)
    await flushPromises()
    const pair = wrapper.find('[data-cy="remote-pair-section"]')
    expect(pair.exists()).toBe(true)
    expect(pair.text()).toContain('bd.remotePairTitle')
    expect(pair.text()).toContain('bd.remotePairSub')
    expect(pair.text()).toContain('bd.remotePairNeedBoth')
    // Each section carries its own icon (Link2 vs Globe).
    expect(pair.find('svg').exists()).toBe(true)
    const ui = wrapper.find('[data-cy="remote-ui-section"]')
    expect(ui.exists()).toBe(true)
    expect(ui.text()).toContain('bd.remoteUiTitle')
    expect(ui.text()).toContain('bd.remoteUiSub')
    expect(ui.find('svg').exists()).toBe(true)
    // The pairing QR is told apart by its own button.
    expect(wrapper.find('[data-cy="remote-qr-show"]').text()).toContain('bd.remoteQrShow')
  })
})
