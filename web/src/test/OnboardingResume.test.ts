import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import OnboardingWizard from '../components/bundeck/OnboardingWizard.vue'
import {
  loadWizardState,
  saveWizardState,
  clearWizardState,
  WIZARD_STATE_STORAGE_KEY,
  type WizardSessionState,
} from '../composables/useOnboarding'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${params.current ?? params.n}/${params.total ?? ''}` : key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

vi.mock('qrcode.vue', () => ({
  default: { name: 'QrcodeVue', template: '<svg />' },
}))

const DETECT = {
  plugins: [
    { id: 'spotify', name: 'Spotify', enabled: true, inUse: false, detected: false, signal: 'process', signalAvailable: true },
    { id: 'obs', name: 'OBS', enabled: true, inUse: true, detected: true, signal: 'process', signalAvailable: true },
  ],
}

const PACKS = {
  packs: [
    {
      id: 'streaming', name: 'Streaming', description: 'Para transmitir', icon: 'Radio',
      pages: [{
        specId: 'streaming/directo', name: 'Directo', description: 'Escenas', cols: 5, rows: 3, layoutMode: 'classic',
        buttons: [{ position: 0, data: { label: 'Directo', icon: 'Play', backgroundColor: '#111', actions: [{ type: 'obs.stream', pluginId: 'obs', parameters: { action: 'toggle' } }] } }],
      }],
    },
    {
      id: 'office', name: 'Oficina', description: 'Para trabajar', icon: 'Briefcase',
      pages: [{
        specId: 'office/foco', name: 'Foco', description: 'Pomodoro', cols: 5, rows: 3, layoutMode: 'classic',
        buttons: [{ position: 0, data: { label: 'Foco', icon: 'Timer', backgroundColor: '#111', actions: [{ type: 'timer.start', pluginId: 'timer', parameters: { mode: 'work' } }] } }],
      }],
    },
  ],
}

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url)
    const payload = (data: unknown) => ({ ok: true, status: 200, json: async () => data, text: async () => '' } as any)
    if (u.includes('/onboarding/detect')) return payload(DETECT)
    if (u.includes('/onboarding/packs')) return payload(PACKS)
    if (u.includes('/plugins/')) {
      return payload({ schema: null, values: {}, secretFields: [], missing: [], requiresConfiguration: false })
    }
    return payload({})
  }))
}

const counter = (w: ReturnType<typeof mount>) =>
  w.find('[data-cy="bd-onboarding-step-counter"]').text()

beforeEach(() => {
  sessionStorage.clear()
  stubFetch()
})

describe('wizard state helpers (2.5)', () => {
  const state: WizardSessionState = {
    v: 1, currentStepId: 'packs', reachedStepId: 'pages', style: 'minimal',
    appToggles: { spotify: false }, packIds: ['streaming'], pageSpecIds: ['office/foco'], settingsVisited: true,
  }

  it('roundtrip save/load y clear', () => {
    saveWizardState(state)
    // El sanitize normaliza el campo look (W1) a null si el estado no lo trae.
    expect(loadWizardState()).toEqual({ ...state, look: null })
    clearWizardState()
    expect(loadWizardState()).toBeNull()
    expect(sessionStorage.getItem(WIZARD_STATE_STORAGE_KEY)).toBeNull()
  })

  it('corrupto o de otra versión ⇒ null (arranque en frío, nunca rompe)', () => {
    sessionStorage.setItem(WIZARD_STATE_STORAGE_KEY, '{no json')
    expect(loadWizardState()).toBeNull()
    sessionStorage.setItem(WIZARD_STATE_STORAGE_KEY, JSON.stringify({ ...state, v: 2 }))
    expect(loadWizardState()).toBeNull()
  })

  it('sanea campo a campo: estilo inválido, toggles no booleanos y arrays no string fuera', () => {
    saveWizardState(state)
    const raw = JSON.parse(sessionStorage.getItem(WIZARD_STATE_STORAGE_KEY)!)
    raw.style = 'inventado'
    raw.appToggles = { spotify: false, obs: 'si', evil: 1 }
    raw.packIds = ['streaming', 42, null]
    sessionStorage.setItem(WIZARD_STATE_STORAGE_KEY, JSON.stringify(raw))
    const loaded = loadWizardState()!
    expect(loaded.style).toBe('complete')
    expect(loaded.appToggles).toEqual({ spotify: false })
    expect(loaded.packIds).toEqual(['streaming'])
  })

  it('storage que explota degrada sin lanzar', () => {
    const exploding = {
      getItem: () => { throw new Error('bloqueado') },
      setItem: () => { throw new Error('bloqueado') },
      removeItem: () => { throw new Error('bloqueado') },
    }
    expect(loadWizardState(exploding as any)).toBeNull()
    expect(() => saveWizardState(state, exploding as any)).not.toThrow()
    expect(() => clearWizardState(exploding as any)).not.toThrow()
  })
})

describe('OnboardingWizard reanudación (2.5)', () => {
  it('restaura paso, reached, estilo, toggles de apps y selecciones; finish lleva lo restaurado sin ids desconocidos', async () => {
    saveWizardState({
      v: 1, currentStepId: 'packs', reachedStepId: 'pages', style: 'minimal',
      appToggles: { spotify: false, 'plugin-inventado': true },
      packIds: ['streaming', 'pack-inventado'],
      pageSpecIds: ['office/foco', 'office/inventada'],
      settingsVisited: true,
    })
    const w = mount(OnboardingWizard, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()
    await flushPromises()

    // Aterriza en packs (paso 5 de 8, tras look en W1) con el rail coherente.
    expect(counter(w)).toContain('5/8')
    expect(w.find('[data-cy="bd-onboarding-step-pages"]').attributes('disabled')).toBeUndefined()

    // El toggle restaurado manda sobre el default enabled de spotify.
    expect(w.find('[data-cy="bd-onboarding-app-toggle-spotify"]').attributes('aria-checked')).toBe('false')

    // Volver a style por el rail: minimal sigue elegido.
    await w.find('[data-cy="bd-onboarding-step-style"]').trigger('click')
    expect(w.find('[data-cy="bd-onboarding-style-minimal"]').attributes('aria-pressed')).toBe('true')

    // Hasta connect avanzando desde style (reached restaurado = pages) y
    // finish: payload con lo restaurado válido, sin inventados.
    for (let i = 0; i < 6; i++) {
      await w.find('[data-cy="bd-onboarding-continue"]').trigger('click')
      await flushPromises()
    }
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click') // finish
    const emitted = w.emitted('complete')
    expect(emitted).toBeTruthy()
    const payload = emitted![0][0] as any
    expect(payload.style).toBe('minimal')
    expect(payload.packIds).toEqual(['streaming'])
    expect(payload.pageSpecIds).toEqual(['office/foco'])
    expect(payload.pluginToggles).toEqual([{ id: 'spotify', enabled: false }])
    w.unmount()
  })

  it('estado corrupto en sessionStorage: arranque en frío sin romper', async () => {
    sessionStorage.setItem(WIZARD_STATE_STORAGE_KEY, '###basura###')
    const w = mount(OnboardingWizard, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()
    expect(counter(w)).toContain('1/8')
    w.unmount()
  })

  it('al navegar persiste el estado (paso + elecciones, sin valores de ajustes)', async () => {
    const w = mount(OnboardingWizard, { props: { apiBase: 'http://daemon/api/v1' } })
    await flushPromises()
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click') // → style
    await w.find('[data-cy="bd-onboarding-style-minimal"]').trigger('click')
    await flushPromises()
    const saved = loadWizardState()
    expect(saved).not.toBeNull()
    expect(saved!.currentStepId).toBe('style')
    expect(saved!.style).toBe('minimal')
    expect(Object.keys(saved!)).not.toContain('settingsValues')
    w.unmount()
  })
})
