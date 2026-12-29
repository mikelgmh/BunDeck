import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

/**
 * Apertura del Studio desde BunDeckApp (B1): botón de topbar y deep link
 * #automations al montar. Patrón de daemon simulado de OnboardingGate.
 */
function fetchPayload(url: string, init?: RequestInit) {
  const u = String(url)
  const method = String(init?.method ?? 'GET').toUpperCase()
  if (u.includes('/settings') && u.includes('key=onboarded')) return { key: 'onboarded', value: 'true' }
  if (u.includes('/settings') && u.includes('key=onboarding.wizardCompleted')) return { key: 'onboarding.wizardCompleted', value: 'true' }
  if (u.includes('/settings') && u.includes('key=whatsnew.seenVersion')) return { key: 'whatsnew.seenVersion', value: 'test' }
  if (u.endsWith('/config')) return { apiPort: 3001, wsPort: 3003, frontendPort: 3002 }
  if (u.endsWith('/flow-automations')) return []
  if (u.endsWith('/flow-automations/activity')) return { runs: [], running: [] }
  if (u.endsWith('/flow-scripts')) return []
  if (u.includes('/profiles/') && u.includes('/assignments')) return { assignments: {} }
  if (u.includes('/profiles')) return []
  if (u.includes('/pages')) return []
  if (u.includes('/devices/streamdeck/status')) return { isConnected: false }
  if (u.includes('/devices')) return []
  if (u.includes('/plugins/actions')) return []
  if (/\/plugins(\?|$)/.test(u)) return { detailed: [] }
  if (u.includes('/marketplace')) return { plugins: [] }
  if (u.includes('/mcp/tokens')) return { tokens: [] }
  if (u.includes('/mcp/scopes')) return { scopes: [] }
  if (u.includes('/sessions')) return []
  if (u.includes('/settings')) return {}
  if (u.includes('/version')) return { version: '0.0.0-test' }
  if (u.includes('/remote/status')) return { deviceId: 'd', relay: { url: '', status: 'disabled' }, pending: 0, trusted: 0, policy: [] }
  if (u.includes('/remote/devices')) return { devices: [] }
  if (method === 'POST') return {}
  return {}
}

function dialogPolyfill() {
  if (typeof (HTMLDialogElement.prototype as any).showModal !== 'function') {
    ;(HTMLDialogElement.prototype as any).showModal = function (this: any) { this.setAttribute('open', '') }
  }
  if (typeof (HTMLDialogElement.prototype as any).close !== 'function') {
    ;(HTMLDialogElement.prototype as any).close = function (this: any) {
      this.removeAttribute('open')
      this.dispatchEvent(new Event('close'))
    }
  }
}

describe('BunDeckApp: apertura del Automation Studio (B1)', () => {
  let origHref: string

  beforeEach(async () => {
    origHref = window.location.href
    localStorage.clear()
    sessionStorage.clear()
    const mod = await import('../utils/appVersion')
    mod.__resetAppVersionCacheForTests()
    window.history.replaceState(null, '', '/')
    dialogPolyfill()
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => fetchPayload(url, init),
      text: async () => '',
    } as any)))
    vi.stubGlobal('WebSocket', class {
      onopen: ((...args: any[]) => void) | null = null
      onclose: ((...args: any[]) => void) | null = null
      onmessage: ((...args: any[]) => void) | null = null
      send() {}
      close() {}
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', origHref)
    document.body.innerHTML = ''
  })

  it('el botón de topbar abre el Studio', async () => {
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await vi.waitFor(() => expect(wrapper.find('[data-cy="bd-open-studio"]').exists()).toBe(true), { timeout: 5000 })
    const btn = wrapper.find('[data-cy="bd-open-studio"]')
    await btn.trigger('click')
    await vi.waitFor(() => {
      const dlg = wrapper.find('[data-cy="bd-studio-dialog"]')
      expect(dlg.exists()).toBe(true)
      expect((dlg.element as HTMLDialogElement).open).toBe(true)
    }, { timeout: 5000 })
    wrapper.unmount()
  })

  it('#automations en la URL abre el Studio al montar', async () => {
    window.history.replaceState(null, '', '/#automations')
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await vi.waitFor(() => {
      const dlg = wrapper.find('[data-cy="bd-studio-dialog"]')
      expect(dlg.exists()).toBe(true)
      expect((dlg.element as HTMLDialogElement).open).toBe(true)
    }, { timeout: 5000 })
    wrapper.unmount()
  })
})
