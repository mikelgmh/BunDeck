import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import OnboardingConnectStep from '../components/bundeck/OnboardingConnectStep.vue'
import { CONNECT_HELP_MS } from '../utils/lanBaseUrl'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

vi.mock('qrcode.vue', () => ({
  default: { name: 'QrcodeVue', template: '<svg />' },
}))

let inviteMode: 'ok' | 'hostOnly' | 'legacy' | 'down' = 'ok'
let metaPresent = true

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const method = String(init?.method ?? 'GET').toUpperCase()
    const json = (data: unknown, ok = true, status = 200) => ({
      ok, status, json: async () => data, text: async () => '',
    } as any)
    if (u.includes('/network/ips')) return json({ ips: ['192.168.1.50'] })
    if (u.includes('/remote/lan-invite') && method === 'GET') {
      return json({ present: metaPresent, expiresAt: Date.now() + 900_000, redeemed: false, label: '' })
    }
    if (u.includes('/remote/lan-invite') && method === 'POST') {
      if (inviteMode === 'hostOnly') return json({ error: 'Solo el anfitrión (localhost) puede gestionar invitaciones.', code: 'LAN_HOST_ONLY' }, false, 403)
      if (inviteMode === 'legacy') return json({ error: 'not found' }, false, 404)
      if (inviteMode === 'down') throw new TypeError('Failed to fetch')
      return json({ code: 'TESTCODE', expiresAt: Date.now() + 900_000 })
    }
    return json({})
  }))
}

beforeEach(() => {
  vi.useFakeTimers()
  inviteMode = 'ok'
  metaPresent = true
  stubFetch()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const mountStep = () =>
  mount(OnboardingConnectStep, { props: { apiBase: 'http://daemon/api/v1', active: true } })

describe('NetHelp en connect (4.4)', () => {
  it('constante exportada de 20s', () => {
    expect(CONNECT_HELP_MS).toBe(20000)
  })

  it('pendiente: a los 19.9s no aparece; a los 20s sí, con role=status', async () => {
    const w = mountStep()
    await flushPromises()
    await flushPromises()
    expect(w.find('[data-cy="bd-onboarding-connect-nethelp"]').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(CONNECT_HELP_MS - 100)
    expect(w.find('[data-cy="bd-onboarding-connect-nethelp"]').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(100)
    const panel = w.find('[data-cy="bd-onboarding-connect-nethelp"]')
    expect(panel.exists()).toBe(true)
    expect(panel.attributes('role')).toBe('status')
    expect(panel.text()).toContain('bd.netHelpPendingTitle')
    expect(panel.text()).toContain('bd.netHelpPendingNetwork')
    w.unmount()
  })

  it('confirmación a los 10s (la invitación desaparece al canjear) cancela el aviso', async () => {
    const w = mountStep()
    await flushPromises()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(10000)
    metaPresent = false
    await vi.advanceTimersByTimeAsync(4000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(CONNECT_HELP_MS)
    expect(w.find('[data-cy="bd-onboarding-connect-nethelp"]').exists()).toBe(false)
    w.unmount()
  })

  it('error LAN_HOST_ONLY: aparece al instante con su causa y acción Reintentar', async () => {
    inviteMode = 'hostOnly'
    const w = mountStep()
    await flushPromises()
    await flushPromises()
    const panel = w.find('[data-cy="bd-onboarding-connect-nethelp"]')
    expect(panel.exists()).toBe(true)
    expect(panel.text()).toContain('bd.netHelpHostOnlyTitle')
    expect(panel.text()).toContain('bd.netHelpHostOnlyBody')
    expect(w.find('[data-cy="bd-onboarding-connect-nethelp-retry"]').exists()).toBe(true)
    w.unmount()
  })

  it('error de red (fetch caído): causa genérica honesta inmediata', async () => {
    inviteMode = 'down'
    const w = mountStep()
    await flushPromises()
    await flushPromises()
    const panel = w.find('[data-cy="bd-onboarding-connect-nethelp"]')
    expect(panel.exists()).toBe(true)
    expect(panel.text()).toContain('bd.netHelpUnreachableTitle')
    w.unmount()
  })

  it('salir del paso cancela el temporizador', async () => {
    const w = mountStep()
    await flushPromises()
    await flushPromises()
    await w.setProps({ active: false })
    await vi.advanceTimersByTimeAsync(CONNECT_HELP_MS + 5000)
    expect(w.find('[data-cy="bd-onboarding-connect-nethelp"]').exists()).toBe(false)
    w.unmount()
  })
})
