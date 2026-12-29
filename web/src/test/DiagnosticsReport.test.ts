import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { buildDiagnosticReport, copyTextWithFallback } from '../utils/diagnostics'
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
  default: { name: 'QrcodeVue', template: '<svg />' },
}))

describe('buildDiagnosticReport (4.3)', () => {
  it('forma del reporte: versión, puerto, IP sin query; SIN secretos aunque existan en el entorno', () => {
    const report = buildDiagnosticReport({
      version: '1.51.1',
      surface: 'onboarding-connect',
      path: '/use?layout=l1&invite=SECRETO123',
      apiBase: 'http://192.168.1.50:3001/api/v1?token=SECRETO',
      lanIp: '192.168.1.50?invite=SECRETO123',
      online: true,
      onboarded: false,
      wizardCompleted: false,
      pendingPluginIds: ['homeassistant', 'hue-extra', 'id con espacios'],
      // Extras hostiles que nunca deben colar:
      token: 'SECRETO123',
      inviteCode: 'SECRETO123',
      pluginSecretValue: 'SECRETO123',
      when: new Date('2026-12-29T10:00:00.000Z'),
    } as any)

    expect(report).toContain('Version: 1.51.1')
    expect(report).toContain('When: 2026-12-29T10:00:00.000Z')
    expect(report).toContain('Path: /use')
    expect(report).toContain('API: http://192.168.1.50:3001')
    expect(report).toContain('LAN host: 192.168.1.50')
    expect(report).toContain('Pending plugins: homeassistant, hue-extra')
    expect(report).not.toContain('SECRETO123')
    expect(report).not.toContain('invite')
    expect(report).not.toContain('id con espacios')
  })

  it('campos ausentes salen como unknown/none, nunca inventados', () => {
    const report = buildDiagnosticReport({ surface: 'settings-diagnostics' })
    expect(report).toContain('Version: unknown')
    expect(report).toContain('Online: unknown')
    expect(report).toContain('Pending plugins: none')
  })
})

describe('copyTextWithFallback', () => {
  const realClipboard = (navigator as any).clipboard

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: realClipboard, configurable: true })
    vi.restoreAllMocks()
  })

  it('clipboard ok ⇒ true', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await expect(copyTextWithFallback('hola')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith('hola')
  })

  it('clipboard falla y execCommand no existe ⇒ false', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => { throw new Error('denied') }) },
      configurable: true,
    })
    await expect(copyTextWithFallback('hola')).resolves.toBe(false)
  })
})

function stubConnectFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const method = String(init?.method ?? 'GET').toUpperCase()
    const json = (data: unknown) => ({ ok: true, status: 200, json: async () => data, text: async () => '' } as any)
    if (u.includes('/network/ips')) return json({ ips: ['192.168.1.50'] })
    if (u.includes('/remote/lan-invite') && method === 'POST') {
      return json({ code: 'TESTCODE', expiresAt: Date.now() + 900_000 })
    }
    if (u.includes('/remote/lan-invite') && method === 'GET') {
      return json({ present: true, expiresAt: Date.now() + 900_000, redeemed: false })
    }
    if (u.endsWith('/version')) return json({ version: '1.51.1', channel: 'stable' })
    return json({})
  }))
}

beforeEach(() => {
  stubConnectFetch()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('diagnóstico desde el paso connect (4.3)', () => {
  it('copia el reporte SIN el código de la invitación y da feedback', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const w = mount(OnboardingConnectStep, {
      props: { apiBase: 'http://daemon/api/v1', active: true, diagnosticPendingPluginIds: ['homeassistant'] },
    })
    await flushPromises()
    await flushPromises()
    await w.find('[data-cy="bd-onboarding-connect-diagnostic"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalled()
    const copied = String(writeText.mock.calls[0][0])
    expect(copied).toContain('Version: 1.51.1')
    expect(copied).toContain('LAN host: 192.168.1.50')
    expect(copied).toContain('Pending plugins: homeassistant')
    expect(copied).not.toContain('TESTCODE')
    expect(copied).not.toContain('invite=')
    expect(w.find('[data-cy="bd-onboarding-connect-diag-fallback"]').exists()).toBe(false)
    w.unmount()
  })

  it('si copiar falla, muestra el textarea con el texto ya relleno', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => { throw new Error('denied') }) },
      configurable: true,
    })
    const w = mount(OnboardingConnectStep, {
      props: { apiBase: 'http://daemon/api/v1', active: true },
    })
    await flushPromises()
    await flushPromises()
    await w.find('[data-cy="bd-onboarding-connect-diagnostic"]').trigger('click')
    await flushPromises()
    const fallback = w.find('[data-cy="bd-onboarding-connect-diag-fallback"]')
    expect(fallback.exists()).toBe(true)
    expect((fallback.element as HTMLTextAreaElement).value).toContain('BunDeck diagnostic report')
    w.unmount()
  })
})
