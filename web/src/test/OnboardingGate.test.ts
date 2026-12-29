import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import WelcomeDialog from '../components/bundeck/WelcomeDialog.vue'

/**
 * Integración del guard (Fase 0) montando BunDeckApp con daemon simulado
 * (patrón de Kiosk.test.ts): BD limpia ⇒ wizard en vez de dashboard;
 * Skip setup persiste onboarded=true en servidor y va al dashboard;
 * legacy welcome-seen ⇒ migra el flag y nunca hay wizard.
 */
let serverOnboarded: string = 'false'
let serverWizardCompleted: string = 'false'
let serverVersion: string = '0.0.0-test'
let serverSeenVersion: string = ''
let postedSettings: Array<{ key: string; value: unknown }> = []

async function resetVersionCache() {
  const mod = await import('../utils/appVersion')
  mod.__resetAppVersionCacheForTests()
}

/** jsdom da rects a 0: el tour los trata como targets ausentes (correcto
 *  en navegador real). Para montarlo en estos tests damos tamaño. */
function stubElementRects() {
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    x: 10, y: 80, left: 10, top: 80, right: 110, bottom: 120, width: 100, height: 40,
    toJSON: () => ({}),
  }) as DOMRect)
}
let postedApplies: Array<{ packIds: string[]; pageSpecIds: string[]; autosEnabled?: boolean; packAutomations?: unknown[] }> = []

const GATE_PACKS = {
  packs: [{
    id: 'streaming', name: 'Streaming', description: 'Para transmitir', icon: 'Radio',
    pages: [{
      specId: 'streaming/directo', name: 'Directo', description: 'Escenas', cols: 5, rows: 3, layoutMode: 'classic',
      buttons: [{ position: 0, data: { label: 'Directo', icon: 'Play', backgroundColor: '#111', actions: [{ type: 'obs.stream', pluginId: 'obs', parameters: { action: 'toggle' } }] } }],
    }],
  }],
}

function fetchPayload(url: string, init?: RequestInit) {
  const u = String(url)
  if (String(init?.method ?? 'GET').toUpperCase() === 'POST' && u.includes('/onboarding/packs/apply')) {
    try {
      postedApplies.push(JSON.parse(String(init?.body ?? '{}')))
    } catch { /* noop */ }
    return { createdProfileIds: [], createdPageIds: [], skippedPageSpecIds: [] }
  }
  if (u.includes('/onboarding/packs')) return GATE_PACKS
  if (String(init?.method ?? 'GET').toUpperCase() === 'POST' && u.includes('/settings')) {
    try {
      const body = JSON.parse(String(init?.body ?? '{}'))
      postedSettings.push(body)
    } catch { /* noop */ }
    return {}
  }
  if (u.includes('/settings') && u.includes('key=onboarded')) {
    return { key: 'onboarded', value: serverOnboarded }
  }
  if (u.includes('/settings') && u.includes('key=onboarding.wizardCompleted')) {
    return { key: 'onboarding.wizardCompleted', value: serverWizardCompleted }
  }
  if (u.includes('/settings') && u.includes('key=whatsnew.seenVersion')) {
    return { key: 'whatsnew.seenVersion', value: serverSeenVersion }
  }
  if (u.endsWith('/config')) return { apiPort: 3001, wsPort: 3003, frontendPort: 3002 }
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
  if (u.includes('/version')) return { version: serverVersion }
  if (u.includes('/remote/status')) return { deviceId: 'd', relay: { url: '', status: 'disabled' }, pending: 0, trusted: 0, policy: [] }
  if (u.includes('/remote/devices')) return { devices: [] }
  return {}
}

describe('BunDeckApp: guard de onboarding', () => {
  let origLocation: string

  beforeEach(async () => {
    origLocation = window.location.href
    localStorage.clear()
    sessionStorage.clear()
    serverOnboarded = 'false'
    serverWizardCompleted = 'false'
    serverVersion = '0.0.0-test'
    serverSeenVersion = ''
    postedSettings = []
    postedApplies = []
    await resetVersionCache()
    window.history.replaceState(null, '', '/')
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
    if (typeof (HTMLDialogElement.prototype as any).showModal !== 'function') {
      ;(HTMLDialogElement.prototype as any).showModal = function (this: any) {
        this.setAttribute('open', '')
      }
    }
    if (typeof (HTMLDialogElement.prototype as any).close !== 'function') {
      ;(HTMLDialogElement.prototype as any).close = function (this: any) {
        this.removeAttribute('open')
      }
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', origLocation)
  })

  it('BD limpia (onboarded=false, sin legacy): wizard en vez de dashboard', async () => {
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(true)
    expect(wrapper.find('header.bd-top').exists()).toBe(false)
    wrapper.unmount()
  })

  it('Skip setup: persiste onboarded=true en servidor y abre el dashboard', async () => {
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(true)

    await wrapper.find('[data-cy="bd-onboarding-skip-all"]').trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()

    expect(postedSettings).toContainEqual({ key: 'onboarded', value: 'true' })
    expect(postedSettings).toContainEqual({ key: 'onboarding.v1', value: '1' })
    expect(wrapper.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(false)
    expect(wrapper.find('header.bd-top').exists()).toBe(true)
    // Gate anti-doble-bienvenida (1.4): welcome legacy marcado como visto y
    // su diálogo NO auto-abierto en esta sesión.
    expect(localStorage.getItem('bundeck:welcome-seen')).toBe('1')
    const welcomeEl = wrapper.find('[data-cy="bd-welcome"]')
    if (welcomeEl.exists()) {
      expect((welcomeEl.element as HTMLDialogElement).open).toBe(false)
    }
    wrapper.unmount()
  })

  it('finish completo: persiste onboarded, marca welcome-seen y el acceso manual al WelcomeDialog sigue', async () => {
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(true)

    // idioma → estilo → look → apps → packs → pages → settings → connect → finish
    for (let i = 0; i < 8; i++) {
      await wrapper.find('[data-cy="bd-onboarding-continue"]').trigger('click')
      await flushPromises()
    }
    await flushPromises()
    await flushPromises()

    expect(postedSettings).toContainEqual({ key: 'onboarded', value: 'true' })
    expect(wrapper.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(false)
    expect(wrapper.find('header.bd-top').exists()).toBe(true)
    expect(localStorage.getItem('bundeck:welcome-seen')).toBe('1')

    // Acceso manual intacto: show() abre el diálogo aunque ya esté visto
    // (la entrada de Ajustes usa show(), no shouldAutoShow()).
    const wd = wrapper.findComponent(WelcomeDialog)
    expect(wd.exists()).toBe(true)
    ;(wd.vm as any).show()
    await flushPromises()
    const dlg = wrapper.find('[data-cy="bd-welcome"]')
    expect(dlg.exists()).toBe(true)
    expect((dlg.element as HTMLDialogElement).open).toBe(true)
    wrapper.unmount()
  })

  it('legacy welcome-seen: migra onboarded=true una vez y nunca muestra el wizard', async () => {
    localStorage.setItem('bundeck:welcome-seen', '1')
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(false)
    expect(wrapper.find('header.bd-top').exists()).toBe(true)
    const onboardedPosts = postedSettings.filter((s) => s.key === 'onboarded')
    expect(onboardedPosts).toEqual([{ key: 'onboarded', value: 'true' }])
    wrapper.unmount()
  })

  it('onboarded=true en servidor: dashboard directo, sin wizard ni POST', async () => {
    serverOnboarded = 'true'
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(false)
    expect(wrapper.find('header.bd-top').exists()).toBe(true)
    expect(postedSettings.filter((s) => s.key === 'onboarded')).toHaveLength(0)
    wrapper.unmount()
  })

  it('2.0 wizardCompleted=true sin welcome-seen local: marca visto y NO auto-muestra el legacy', async () => {
    serverOnboarded = 'true'
    serverWizardCompleted = 'true'
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('header.bd-top').exists()).toBe(true)
    expect(localStorage.getItem('bundeck:welcome-seen')).toBe('1')
    const welcomeEl = wrapper.find('[data-cy="bd-welcome"]')
    if (welcomeEl.exists()) {
      expect((welcomeEl.element as HTMLDialogElement).open).toBe(false)
    }
    wrapper.unmount()
  })

  it('2.0 sin wizardCompleted: comportamiento legacy intacto (auto-show si nunca se vio)', async () => {
    serverOnboarded = 'true'
    serverWizardCompleted = 'false'
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('header.bd-top').exists()).toBe(true)
    expect(localStorage.getItem('bundeck:welcome-seen')).toBeNull()
    const welcomeEl = wrapper.find('[data-cy="bd-welcome"]')
    expect(welcomeEl.exists()).toBe(true)
    expect((welcomeEl.element as HTMLDialogElement).open).toBe(true)
    wrapper.unmount()
  })

  it('2.5 higiene: guard sin wizard limpia el estado residual de sesión', async () => {
    sessionStorage.setItem('bd-onboarding-wizard-state-v1', JSON.stringify({
      v: 1, currentStepId: 'packs', reachedStepId: 'packs', style: 'minimal',
      appToggles: {}, packIds: ['streaming'], pageSpecIds: [], settingsVisited: false,
    }))
    serverOnboarded = 'true'
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(false)
    expect(sessionStorage.getItem('bd-onboarding-wizard-state-v1')).toBeNull()
    wrapper.unmount()
  })

  it('2.5 finish repetido tras corte: el segundo finish llama apply con los mismos ids (servidor idempotente, ver packs.test)', async () => {
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')

    // Primera sesión: elegir pack streaming y terminar (el mock no cambia
    // serverOnboarded: simula el corte tras aplicar packs y antes de
    // persistir onboarded en un servidor real).
    const first = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await first.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → style
    await first.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → look
    await first.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → apps
    await first.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → packs
    await flushPromises()
    await first.find('[data-cy="bd-onboarding-pack-streaming"]').trigger('click')
    await first.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → pages
    await first.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → settings
    await first.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → connect
    await first.find('[data-cy="bd-onboarding-continue"]').trigger('click') // finish
    await flushPromises()
    await flushPromises()
    expect(postedApplies).toEqual([{ packIds: ['streaming'], pageSpecIds: [], autosEnabled: true, packAutomations: [] }])
    first.unmount()

    // Segunda sesión (recarga): el estado de sesión quedó limpio tras el
    // finish con éxito del mock; se re-siembra como haría un corte real a
    // mitad (persistido antes del finish) y se termina otra vez. El corte
    // real ocurre antes de persistir onboarded/welcome-seen, así que se
    // deshace la marca local que el finish completo del mock dejó.
    localStorage.removeItem('bundeck:welcome-seen')
    sessionStorage.setItem('bd-onboarding-wizard-state-v1', JSON.stringify({
      v: 1, currentStepId: 'connect', reachedStepId: 'connect', style: 'complete',
      appToggles: {}, packIds: ['streaming'], pageSpecIds: [], settingsVisited: true,
    }))
    const second = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(second.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(true)
    await second.find('[data-cy="bd-onboarding-continue"]').trigger('click') // finish desde connect restaurado
    await flushPromises()
    await flushPromises()
    expect(postedApplies).toEqual([
      { packIds: ['streaming'], pageSpecIds: [], autosEnabled: true, packAutomations: [] },
      { packIds: ['streaming'], pageSpecIds: [], autosEnabled: true, packAutomations: [] },
    ])
    second.unmount()
  })

  it('4.1/4.2 cola: con tour pendiente y novedades, primero el tour; al saltarlo aparece Whats new y persiste seen', async () => {
    serverOnboarded = 'true'
    serverVersion = '1.51.1'
    serverSeenVersion = '1.50.0'
    sessionStorage.setItem('bd-tour-pending', '1')
    const rectSpy = stubElementRects()
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await flushPromises()

    expect(wrapper.find('[data-cy="bd-tour"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-whatsnew"]').exists()).toBe(false)
    // El flag de sesión se limpió al mostrarse por primera vez.
    expect(sessionStorage.getItem('bd-tour-pending')).toBeNull()

    await wrapper.find('[data-cy="bd-tour-skip"]').trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(localStorage.getItem('bd-tour-seen-v1')).toBe('1')
    expect(wrapper.find('[data-cy="bd-whatsnew"]').exists()).toBe(true)

    await wrapper.find('[data-cy="bd-whatsnew-gotit"]').trigger('click')
    await flushPromises()
    await flushPromises()
    expect(postedSettings).toContainEqual({ key: 'whatsnew.seenVersion', value: '1.51.1' })
    wrapper.unmount()
    rectSpy.mockRestore()
  })

  it('4.1 ?tour=start dispara en host y limpia el parámetro; en kiosco no aparece', async () => {
    serverOnboarded = 'true'
    window.history.replaceState(null, '', '/?tour=start')
    const rectSpy = stubElementRects()
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const host = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(host.find('[data-cy="bd-tour"]').exists()).toBe(true)
    expect(window.location.search).not.toContain('tour=start')
    await host.find('[data-cy="bd-tour-skip"]').trigger('click')
    host.unmount()
    rectSpy.mockRestore()

    localStorage.clear()
    window.history.replaceState(null, '', '/?tour=start&kiosk=1')
    const kiosk = mount(BunDeckApp)
    await flushPromises()
    await flushPromises()
    expect(kiosk.find('[data-cy="bd-tour"]').exists()).toBe(false)
    kiosk.unmount()
  })
})
