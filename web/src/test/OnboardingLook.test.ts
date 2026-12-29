import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import OnboardingLookStep from '../components/bundeck/OnboardingLookStep.vue'
import OnboardingWizard from '../components/bundeck/OnboardingWizard.vue'
import {
  bdColorMode, bdNavPrefs, bdPalette, bdSetColorMode, bdSetNavPrefs, bdSetPalette,
} from '../composables/useBunDeckUi'
import { loadWizardState, WIZARD_STATE_STORAGE_KEY } from '../composables/useOnboarding'
import type { OnboardingPackPage } from '../composables/useOnboarding'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${params.current}/${params.total}` : key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const page: OnboardingPackPage = {
  specId: 'streaming/directo', name: 'Directo', description: 'Escenas', cols: 5, rows: 3, layoutMode: 'classic',
  buttons: [{
    position: 0,
    data: {
      label: 'Directo', icon: 'Play', emoji: '', textTop: '', textBottom: '',
      backgroundColor: '#6d28d9', textColor: '#ffffff',
      actions: [{ type: 'multimedia.multimedia', pluginId: 'multimedia', parameters: { action: 'playpause' } }],
    },
  }],
}

function resetPrefs() {
  bdSetPalette('auto')
  bdSetColorMode('auto')
  bdSetNavPrefs({})
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  resetPrefs()
})

describe('OnboardingLookStep W1 — montaje y preview', () => {
  it('rejilla de paletas built-in (sin custom si no existe), preview con tokens inline de la elegida y tema global intacto', async () => {
    const w = mount(OnboardingLookStep, { props: { previewPage: page } })
    for (const id of ['auto', 'grafito', 'papel', 'medianoche', 'bosque', 'arena']) {
      expect(w.find(`[data-cy="bd-onboarding-look-${id}"]`).exists()).toBe(true)
    }
    expect(w.find('[data-cy="bd-onboarding-look-custom"]').exists()).toBe(false)

    await w.find('[data-cy="bd-onboarding-look-papel"]').trigger('click')
    const style = w.find('[data-cy="bd-onboarding-look-preview"]').attributes('style') ?? ''
    // Tokens de papel (fondo claro real de BUILTIN_PALETTES) solo en el contenedor.
    expect(style).toContain('--bd-bg: #f3f3f1')
    // La app no cambia de aspecto durante el paso: la paleta global sigue auto.
    expect(bdPalette.value).toBe('auto')
    w.unmount()
  })

  it('applyChoice aplica paleta+modo por el canal global; resetToApplied (skip) no aplica nada', async () => {
    const w = mount(OnboardingLookStep, { props: { previewPage: page } })
    await w.find('[data-cy="bd-onboarding-look-medianoche"]').trigger('click')
    await w.find('[data-cy="bd-onboarding-look-mode-dark"]').trigger('click')
    expect(bdPalette.value).toBe('auto') // elegir en la preview no aplica
    const applied = (w.vm as any).applyChoice()
    expect(applied).toMatchObject({ palette: 'medianoche', colorMode: 'dark' })
    expect(bdPalette.value).toBe('medianoche')
    expect(bdColorMode.value).toBe('dark')

    // Nueva elección + skip: no se aplica; al aplicar de nuevo manda la anterior.
    await w.find('[data-cy="bd-onboarding-look-bosque"]').trigger('click')
    ;(w.vm as any).resetToApplied()
    ;(w.vm as any).applyChoice()
    expect(bdPalette.value).toBe('medianoche')
    w.unmount()
  })

  it('el bloque de barra embebido persiste AL MOMENTO (a diferencia de la paleta)', async () => {
    const w = mount(OnboardingLookStep, { props: { previewPage: page } })
    expect(bdNavPrefs.value.bar).toBeUndefined()
    await w.find('[data-cy="bd-navpref-bar-button"]').trigger('click')
    expect(bdNavPrefs.value.bar).toBe('button')
    expect(bdPalette.value).toBe('auto') // la paleta sigue sin aplicar
    w.unmount()
  })
})

describe('W1 — restauración de estado v1 de 7 pasos (sin look)', () => {
  it('loadWizardState acepta el estado viejo: look null y resto intacto', () => {
    const storage = {
      getItem: () => JSON.stringify({
        v: 1, currentStepId: 'apps', reachedStepId: 'packs', style: 'minimal',
        appToggles: { obs: true }, packIds: ['streaming'], pageSpecIds: [], settingsVisited: true,
      }),
      setItem: () => {},
      removeItem: () => {},
    }
    const state = loadWizardState(storage as any)
    expect(state?.look).toBeNull()
    expect(state?.style).toBe('minimal')
    expect(state?.currentStepId).toBe('apps')
  })

  it('el wizard restaura el estado viejo en su paso equivalente (apps = 4/8) sin romperse', async () => {
    sessionStorage.setItem(WIZARD_STATE_STORAGE_KEY, JSON.stringify({
      v: 1, currentStepId: 'apps', reachedStepId: 'apps', style: 'complete',
      appToggles: {}, packIds: [], pageSpecIds: [], settingsVisited: false,
    }))
    const w = mount(OnboardingWizard)
    await flushPromises()
    expect(w.find('[data-cy="bd-onboarding-step-counter"]').text()).toBe('bd.onboardingStepOf:4/8')
    expect(w.find('[data-cy="bd-onboarding-step-apps"]').attributes('aria-current')).toBe('step')
    w.unmount()
  })

  it('el wizard en look: Continue aplica la paleta; Skip no', async () => {
    const w = mount(OnboardingWizard)
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click') // idioma → estilo
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click') // estilo → look
    expect(w.find('[data-cy="bd-onboarding-look-step"]').exists()).toBe(true)
    await w.find('[data-cy="bd-onboarding-look-bosque"]').trigger('click')
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click') // look → apps (aplica)
    expect(bdPalette.value).toBe('bosque')
    w.unmount()

    resetPrefs()
    const w2 = mount(OnboardingWizard)
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    await w2.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    await w2.find('[data-cy="bd-onboarding-look-medianoche"]').trigger('click')
    await w2.find('[data-cy="bd-onboarding-skip-step"]').trigger('click') // salta look sin aplicar
    expect(bdPalette.value).toBe('auto')
    w2.unmount()
  })
})
