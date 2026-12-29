import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import OnboardingWizard from '../components/bundeck/OnboardingWizard.vue'

beforeEach(() => {
  sessionStorage.clear()
})

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    // t identidad con params: se assertan CLAVES (y current/total), no literales.
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${params.current}/${params.total}` : key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const stepBtn = (w: ReturnType<typeof mount>, id: string) =>
  w.find(`[data-cy="bd-onboarding-step-${id}"]`)
const counter = (w: ReturnType<typeof mount>) =>
  w.find('[data-cy="bd-onboarding-step-counter"]').text()
const clickContinue = async (w: ReturnType<typeof mount>) =>
  w.find('[data-cy="bd-onboarding-continue"]').trigger('click')
const clickSkipStep = async (w: ReturnType<typeof mount>) =>
  w.find('[data-cy="bd-onboarding-skip-step"]').trigger('click')

describe('OnboardingWizard (Fase 2B: settings entre pages y connect)', () => {
  it('rail de 8 pasos: actual con aria-current, futuros deshabilitados, arranca en idioma', () => {
    const w = mount(OnboardingWizard)
    expect(w.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(true)
    expect(w.findAll('.bd-obw-step-btn')).toHaveLength(8)

    const language = stepBtn(w, 'language')
    expect(language.attributes('aria-current')).toBe('step')
    expect(language.attributes('disabled')).toBeUndefined()

    for (const id of ['style', 'look', 'apps', 'packs', 'pages', 'settings', 'connect']) {
      expect(stepBtn(w, id).attributes('disabled')).toBeDefined()
      expect(stepBtn(w, id).attributes('aria-current')).toBeUndefined()
    }

    expect(counter(w)).toBe('bd.onboardingStepOf:1/8')
    expect(w.find('.bd-obw-title').text()).toBe('bd.onboardingStepLanguage')
    expect(w.find('[data-cy="bd-onboarding-language-step"]').exists()).toBe(true)
    w.unmount()
  })

  it('Continue avanza y habilita volver atrás por el rail; futuros siguen bloqueados', async () => {
    const w = mount(OnboardingWizard)
    await clickContinue(w)
    expect(counter(w)).toBe('bd.onboardingStepOf:2/8')
    expect(stepBtn(w, 'style').attributes('aria-current')).toBe('step')
    expect(stepBtn(w, 'language').attributes('disabled')).toBeUndefined()
    expect(stepBtn(w, 'apps').attributes('disabled')).toBeDefined()

    // Volver a un paso ya alcanzado funciona (botón real, teclado usable).
    await stepBtn(w, 'language').trigger('click')
    expect(counter(w)).toBe('bd.onboardingStepOf:1/8')
    expect(w.emitted('complete')).toBeFalsy()
    w.unmount()
  })

  it('finish emite payload con el estilo elegido (minimal) registrado en sesión', async () => {
    const w = mount(OnboardingWizard)
    await clickContinue(w) // idioma → estilo
    await w.find('[data-cy="bd-onboarding-style-minimal"]').trigger('click')
    await clickContinue(w) // estilo → look (W1)
    await clickContinue(w) // look → apps
    await clickContinue(w) // apps → packs
    await clickContinue(w) // packs → pages
    await clickContinue(w) // pages → settings
    await clickContinue(w) // settings → connect
    expect(counter(w)).toBe('bd.onboardingStepOf:8/8')
    await clickContinue(w) // finish
    const emitted = w.emitted('complete')
    expect(emitted).toBeTruthy()
    expect(emitted![0]).toEqual([{ style: 'minimal', pluginToggles: [], packIds: [], pageSpecIds: [], autosEnabled: true, packAutomations: [] }])
    w.unmount()
  })

  it('saltar el paso style descarta la elección (finish aplica complete)', async () => {
    const w = mount(OnboardingWizard)
    await clickContinue(w) // → estilo
    await w.find('[data-cy="bd-onboarding-style-minimal"]').trigger('click')
    await clickSkipStep(w) // salta style SIN aplicar → look
    expect(counter(w)).toBe('bd.onboardingStepOf:3/8')
    await clickContinue(w) // look → apps
    await clickContinue(w) // → packs
    await clickContinue(w) // → pages
    await clickContinue(w) // → settings
    await clickContinue(w) // → connect
    await clickContinue(w) // finish
    expect(w.emitted('complete')![0]).toEqual([
      { style: 'complete', pluginToggles: [], packIds: [], pageSpecIds: [], autosEnabled: true, packAutomations: [] },
    ])
    w.unmount()
  })

  it('Skip de paso avanza; en el último paso completa con payload', async () => {
    const w = mount(OnboardingWizard)
    for (let i = 0; i < 7; i++) await clickSkipStep(w)
    expect(counter(w)).toBe('bd.onboardingStepOf:8/8')
    await clickSkipStep(w)
    expect(w.emitted('complete')).toBeTruthy()
    w.unmount()
  })

  it('Skip setup emite skipAll (el padre no aplica elecciones)', async () => {
    const w = mount(OnboardingWizard)
    await w.find('[data-cy="bd-onboarding-skip-all"]').trigger('click')
    expect(w.emitted('skipAll')).toBeTruthy()
    expect(w.emitted('complete')).toBeFalsy()
    w.unmount()
  })

  it('Escape no completa ni salta el setup', async () => {
    const w = mount(OnboardingWizard)
    await w.find('[data-cy="bd-onboarding-wizard"]').trigger('keydown', { key: 'Escape' })
    expect(w.emitted('complete')).toBeFalsy()
    expect(w.emitted('skipAll')).toBeFalsy()
    expect(counter(w)).toBe('bd.onboardingStepOf:1/8')
    w.unmount()
  })

  it('entrada de paso animada: el cuerpo lleva bd-obw-anim y la re-aplica al cambiar de paso', async () => {
    const w = mount(OnboardingWizard)
    const body = w.find('[data-cy="bd-onboarding-wizard"] .bd-obw-body')
    expect(body.classes()).toContain('bd-obw-anim')
    await clickContinue(w)
    expect(body.classes()).toContain('bd-obw-anim')
    w.unmount()
  })

  it('busy deshabilita footer y marca aria-busy; error se muestra con role=alert', () => {
    const w = mount(OnboardingWizard, { props: { busy: true, error: 'bd.onboardingSaveError' } })
    const root = w.find('[data-cy="bd-onboarding-wizard"]')
    expect(root.attributes('aria-busy')).toBe('true')
    expect(root.attributes('inert')).toBeDefined()
    for (const cy of ['bd-onboarding-continue', 'bd-onboarding-skip-step', 'bd-onboarding-skip-all']) {
      expect(w.find(`[data-cy="${cy}"]`).attributes('disabled')).toBeDefined()
    }
    const alertBox = w.find('[data-cy="bd-onboarding-error"]')
    expect(alertBox.attributes('role')).toBe('alert')
    expect(alertBox.text()).toBe('bd.onboardingSaveError')
    w.unmount()
  })
})
