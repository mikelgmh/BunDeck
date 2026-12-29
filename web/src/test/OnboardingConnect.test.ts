import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import QrDialog from '../components/bundeck/QrDialog.vue'
import OnboardingConnectStep from '../components/bundeck/OnboardingConnectStep.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

vi.mock('qrcode.vue', () => ({
  default: { name: 'QrcodeVue', template: '<svg data-cy="qr-mock" />' },
}))

vi.mock('../composables/useRemote', () => ({
  useRemote: () => ({
    uiEnabled: ref(false),
    uiUnsupported: ref(false),
    uiPrivacy: ref(''),
    UI_PRIVACY_VERSION: 1,
    uiLoading: ref(false),
    uiError: ref(''),
    uiCode: ref(null),
    uiCodeDataUrl: ref(''),
    uiPending: ref([]),
    uiSessions: ref([]),
    status: ref({}),
    requestUiCode: vi.fn(async () => null),
    loadUiPending: vi.fn(async () => []),
    loadUiSessions: vi.fn(async () => []),
    allowPending: vi.fn(async () => ''),
    denyPending: vi.fn(async () => {}),
    setSessionDeviceName: vi.fn(async () => {}),
    setUiEnabled: vi.fn(async () => {}),
    refresh: vi.fn(async () => {}),
    connectWs: vi.fn(),
    disconnectWs: vi.fn(),
    onRemoteEvent: vi.fn(() => vi.fn()),
  }),
}))

function stubDialog(el: Element | null) {
  if (!el) return
  const anyEl = el as any
  anyEl.showModal = vi.fn()
  anyEl.close = vi.fn()
  try {
    Object.defineProperty(el, 'open', { value: true, configurable: true })
  } catch { /* noop */ }
}

let inviteImpl: () => Promise<{ code: string; expiresAt: number }> = async () => ({
  code: 'TESTCODE',
  expiresAt: Date.now() + 900_000,
})

beforeEach(() => {
  inviteImpl = async () => ({ code: 'TESTCODE', expiresAt: Date.now() + 900_000 })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const payload = (data: unknown, ok = true, status = 200) => ({
      ok,
      status,
      json: async () => data,
      text: async () => '',
    } as any)
    if (u.includes('/network/ips')) return payload({ ips: ['192.168.1.50'] })
    if (u.includes('/remote/lan-invite')) {
      try {
        const inv = await inviteImpl()
        return payload(inv)
      } catch {
        return payload({ error: 'boom' }, false, 500)
      }
    }
    void init
    return payload({})
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OnboardingConnectStep (1.4): misma URL que la barra superior', () => {
  it('la URL del wizard es EXACTAMENTE la del QR de QrDialog (misma base, mismo endpoint, mismo builder)', async () => {
    // Barra superior: QrDialog real, pestaña local por defecto.
    const qr = mount(QrDialog)
    stubDialog(qr.find('dialog').element)
    await (qr.vm as any).show()
    await flushPromises()
    await flushPromises()
    const topUrl = (qr.find('[data-cy="lan-invite-link"]').element as HTMLInputElement).value
    expect(topUrl).toContain('192.168.1.50')
    expect(topUrl).toContain('invite=TESTCODE')
    qr.unmount()

    // Wizard: paso connect con la misma apiBase que usaría el padre.
    const wiz = mount(OnboardingConnectStep, {
      props: { apiBase: 'http://localhost:3001/api/v1', active: true },
    })
    await flushPromises()
    await flushPromises()
    const wizUrl = (wiz.find('[data-cy="bd-onboarding-connect-url"]').element as HTMLInputElement).value
    expect(wizUrl).toBe(topUrl)
    expect(wiz.find('[data-cy="bd-onboarding-connect-qr"]').exists()).toBe(true)
    wiz.unmount()
  })

  it('error con Reintentar; si la invitación caducó ofrece regenerar otra', async () => {
    inviteImpl = async () => { throw new Error('daemon caído') }
    const w = mount(OnboardingConnectStep, {
      props: { apiBase: 'http://localhost:3001/api/v1', active: true },
    })
    await flushPromises()
    await flushPromises()
    // Desde 4.4 el error de carga lo explica el panel NetHelp (status, no alert).
    expect(w.find('[data-cy="bd-onboarding-connect-nethelp"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-connect-error"]').exists()).toBe(false)

    inviteImpl = async () => ({ code: 'OLD', expiresAt: Date.now() - 1000 })
    await w.find('[data-cy="bd-onboarding-connect-nethelp-retry"]').trigger('click')
    await flushPromises()
    await flushPromises()
    expect(w.find('[data-cy="bd-onboarding-connect-expired"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-connect-regen"]').exists()).toBe(true)
    w.unmount()
  })
})
