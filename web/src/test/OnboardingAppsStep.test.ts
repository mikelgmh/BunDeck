import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import OnboardingAppsStep from '../components/bundeck/OnboardingAppsStep.vue'
import OnboardingWizard from '../components/bundeck/OnboardingWizard.vue'
import type { OnboardingDetectPlugin } from '../composables/useOnboarding'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const PLUGINS: OnboardingDetectPlugin[] = [
  { id: 'obs', name: 'OBS', enabled: true, inUse: true, detected: true, signal: 'process', signalAvailable: true },
  { id: 'spotify', name: 'Spotify', enabled: true, inUse: false, detected: false, signal: 'process', signalAvailable: true },
  { id: 'weather', name: 'Weather', enabled: false, inUse: false, detected: null, signal: 'unknown', signalAvailable: false },
  { id: 'blender', name: 'Blender', enabled: false, inUse: true, detected: false, signal: 'binary', signalAvailable: true },
]

function stubDetectFetch(impl?: () => Promise<any>) {
  vi.stubGlobal('fetch', vi.fn(impl ?? (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ plugins: PLUGINS }),
  }))))
}

const toggle = (w: ReturnType<typeof mount>, id: string) =>
  w.find(`[data-cy="bd-onboarding-app-toggle-${id}"]`)

beforeEach(() => {
  sessionStorage.clear()
  stubDetectFetch()
})

describe('OnboardingAppsStep (1.3)', () => {
  it('preselección = enabled actual (u on si en uso) aunque esté detectado; sin cambios al inicio', async () => {
    const w = mount(OnboardingAppsStep, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()
    expect(w.find('[data-cy="bd-onboarding-apps-step"]').exists()).toBe(true)
    // obs detectado va en la lista principal; el resto en <details>.
    expect(w.find('[data-cy="bd-onboarding-apps-detected-list"]').exists()).toBe(true)
    const details = w.find('[data-cy="bd-onboarding-apps-more"]')
    expect(details.exists()).toBe(true)
    expect(details.find('[data-cy="bd-onboarding-app-toggle-spotify"]').exists()).toBe(true)

    expect(toggle(w, 'obs').attributes('aria-checked')).toBe('true')
    expect(toggle(w, 'spotify').attributes('aria-checked')).toBe('true') // enabled aunque no detectado
    expect(toggle(w, 'weather').attributes('aria-checked')).toBe('false')
    expect(toggle(w, 'blender').attributes('aria-checked')).toBe('true') // en uso aunque enabled=false

    // Sin señal no rompe: badge Sin señal.
    const weatherRow = w.findAll('[data-cy="bd-onboarding-app-row"]')
      .find((r) => r.text().includes('weather'))
    expect(weatherRow?.find('[data-cy="bd-onboarding-app-badge"]').text()).toBe('bd.onboardingAppsNoSignal')

    expect((w.vm as any).getChangedToggles()).toEqual([])
    w.unmount()
  })

  it('toggle explícito off/on se registra como cambio; volver al inicio lo anula; reset restaura', async () => {
    const w = mount(OnboardingAppsStep, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()

    await toggle(w, 'spotify').trigger('click')
    expect(toggle(w, 'spotify').attributes('aria-checked')).toBe('false')
    expect((w.vm as any).getChangedToggles()).toEqual([{ id: 'spotify', enabled: false }])

    // Volver a ponerlo on (estado inicial) anula el cambio neto.
    await toggle(w, 'spotify').trigger('click')
    expect((w.vm as any).getChangedToggles()).toEqual([])

    await toggle(w, 'weather').trigger('click')
    expect((w.vm as any).getChangedToggles()).toEqual([{ id: 'weather', enabled: true }])

    ;(w.vm as any).resetToggles()
    await flushPromises()
    expect(toggle(w, 'weather').attributes('aria-checked')).toBe('false')
    expect((w.vm as any).getChangedToggles()).toEqual([])
    w.unmount()
  })

  it('buscador filtra el plano (incluye el resto plegado)', async () => {
    const w = mount(OnboardingAppsStep, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()
    await w.find('[data-cy="bd-onboarding-apps-search"]').setValue('blen')
    expect(toggle(w, 'blender').exists()).toBe(true)
    expect(toggle(w, 'obs').exists()).toBe(false)
    await w.find('[data-cy="bd-onboarding-apps-search"]').setValue('zzz')
    expect(w.find('[data-cy="bd-onboarding-apps-noresult"]').exists()).toBe(true)
    await w.find('[data-cy="bd-onboarding-apps-clearsearch"]').trigger('click')
    expect(toggle(w, 'obs').exists()).toBe(true)
    w.unmount()
  })

  it('W2: el sugerido va a su grupo plegado, fuera de detectados/resto, y sigue off por defecto', async () => {
    stubDetectFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        plugins: [
          ...PLUGINS,
          { id: 'davinci', name: 'DaVinci Resolve', enabled: false, inUse: false, detected: true, signal: 'process', signalAvailable: true, suggested: true },
        ],
      }),
    }))
    const w = mount(OnboardingAppsStep, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()
    const suggested = w.find('[data-cy="bd-onboarding-apps-suggested"]')
    expect(suggested.exists()).toBe(true)
    expect(suggested.find('[data-cy="bd-onboarding-app-toggle-davinci"]').exists()).toBe(true)
    // Fuera de la lista principal de detectados y del resto:
    expect(w.find('[data-cy="bd-onboarding-apps-detected-list"]').find('[data-cy="bd-onboarding-app-toggle-davinci"]').exists()).toBe(false)
    expect(w.find('[data-cy="bd-onboarding-apps-more"]').find('[data-cy="bd-onboarding-app-toggle-davinci"]').exists()).toBe(false)
    // Sin auto-habilitar: sigue off y sin cambios que aplicar.
    expect(toggle(w, 'davinci').attributes('aria-checked')).toBe('false')
    expect((w.vm as any).getChangedToggles()).toEqual([])
    w.unmount()
  })

  it('error con Reintentar accesible; el reintento recupera', async () => {
    stubDetectFetch(async () => { throw new Error('sin daemon') })
    const w = mount(OnboardingAppsStep, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()
    const err = w.find('[data-cy="bd-onboarding-apps-error"]')
    expect(err.exists()).toBe(true)
    expect(err.find('[role="alert"]').exists()).toBe(true)

    stubDetectFetch()
    await w.find('[data-cy="bd-onboarding-apps-retry"]').trigger('click')
    await flushPromises()
    expect(toggle(w, 'obs').exists()).toBe(true)
    w.unmount()
  })
})

describe('OnboardingWizard + apps (payload 1.5)', () => {
  it('finish lleva solo los toggles movidos; saltar apps los descarta', async () => {
    const w = mount(OnboardingWizard, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()
    await flushPromises()
    // idioma → estilo → look → apps
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    await toggle(w, 'spotify').trigger('click')
    // Saltar este paso: no se aplica el toggle.
    await w.find('[data-cy="bd-onboarding-skip-step"]').trigger('click') // → packs
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → pages
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → settings
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → connect
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click') // finish
    expect(w.emitted('complete')![0]).toEqual([
      { style: 'complete', pluginToggles: [], packIds: [], pageSpecIds: [], autosEnabled: true, packAutomations: [] },
    ])
    w.unmount()
    sessionStorage.clear()

    const w2 = mount(OnboardingWizard, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()
    await flushPromises()
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → apps (tras look)
    await toggle(w2, 'spotify').trigger('click')
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → packs
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → pages
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → settings
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → connect
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click') // finish
    expect(w2.emitted('complete')![0]).toEqual([
      {
        style: 'complete',
        pluginToggles: [{ id: 'spotify', enabled: false }],
        packIds: [],
        pageSpecIds: [],
        autosEnabled: true,
        packAutomations: [],
      },
    ])
    w2.unmount()
  })
})
