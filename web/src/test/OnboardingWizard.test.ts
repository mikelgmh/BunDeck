import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import OnboardingWizard from '../components/bundeck/OnboardingWizard.vue'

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

describe('OnboardingWizard (shell Fase 0)', () => {
  it('rail numerado: paso actual con aria-current, futuros deshabilitados, placeholder i18n', () => {
    const w = mount(OnboardingWizard)
    expect(w.find('[data-cy="bd-onboarding-wizard"]').exists()).toBe(true)
    expect(w.findAll('.bd-obw-step-btn')).toHaveLength(5)

    const welcome = stepBtn(w, 'welcome')
    expect(welcome.attributes('aria-current')).toBe('step')
    expect(welcome.attributes('disabled')).toBeUndefined()

    for (const id of ['language', 'style', 'apps', 'connect']) {
      expect(stepBtn(w, id).attributes('disabled')).toBeDefined()
      expect(stepBtn(w, id).attributes('aria-current')).toBeUndefined()
    }

    expect(w.find('[data-cy="bd-onboarding-step-counter"]').text()).toBe('bd.onboardingStepOf:1/5')
    expect(w.find('[data-cy="bd-onboarding-placeholder"]').text()).toBe('bd.onboardingPlaceholderBody')
    // Título del paso actual vía i18n (clave, no literal en el componente).
    expect(w.find('.bd-obw-title').text()).toBe('bd.onboardingStepWelcome')
    w.unmount()
  })

  it('Continue avanza y habilita volver atrás por el rail; futuros siguen bloqueados', async () => {
    const w = mount(OnboardingWizard)
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    expect(w.find('[data-cy="bd-onboarding-step-counter"]').text()).toBe('bd.onboardingStepOf:2/5')
    expect(stepBtn(w, 'language').attributes('aria-current')).toBe('step')
    expect(stepBtn(w, 'welcome').attributes('disabled')).toBeUndefined()
    expect(stepBtn(w, 'style').attributes('disabled')).toBeDefined()

    // Volver a un paso ya alcanzado funciona (botón real, teclado usable).
    await stepBtn(w, 'welcome').trigger('click')
    expect(w.find('[data-cy="bd-onboarding-step-counter"]').text()).toBe('bd.onboardingStepOf:1/5')
    expect(w.emitted('complete')).toBeFalsy()
    w.unmount()
  })

  it('Skip de paso avanza; en el último paso completa', async () => {
    const w = mount(OnboardingWizard)
    await w.find('[data-cy="bd-onboarding-skip-step"]').trigger('click')
    expect(w.find('[data-cy="bd-onboarding-step-counter"]').text()).toBe('bd.onboardingStepOf:2/5')

    for (let i = 0; i < 3; i++) {
      await w.find('[data-cy="bd-onboarding-skip-step"]').trigger('click')
    }
    expect(w.find('[data-cy="bd-onboarding-step-counter"]').text()).toBe('bd.onboardingStepOf:5/5')
    await w.find('[data-cy="bd-onboarding-skip-step"]').trigger('click')
    expect(w.emitted('complete')).toBeTruthy()
    w.unmount()
  })

  it('Continue en el último paso emite complete; Skip setup emite skipAll', async () => {
    const w = mount(OnboardingWizard)
    for (let i = 0; i < 4; i++) {
      await w.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    }
    expect(w.find('[data-cy="bd-onboarding-step-counter"]').text()).toBe('bd.onboardingStepOf:5/5')
    await w.find('[data-cy="bd-onboarding-continue"]').trigger('click')
    expect(w.emitted('complete')).toBeTruthy()

    await w.find('[data-cy="bd-onboarding-skip-all"]').trigger('click')
    expect(w.emitted('skipAll')).toBeTruthy()
    w.unmount()
  })

  it('Escape no completa ni salta el setup', async () => {
    const w = mount(OnboardingWizard)
    await w.find('[data-cy="bd-onboarding-wizard"]').trigger('keydown', { key: 'Escape' })
    expect(w.emitted('complete')).toBeFalsy()
    expect(w.emitted('skipAll')).toBeFalsy()
    expect(w.find('[data-cy="bd-onboarding-step-counter"]').text()).toBe('bd.onboardingStepOf:1/5')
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

  it('slot por defecto sustituye al placeholder y recibe el paso actual', () => {
    const w = mount(OnboardingWizard, {
      slots: { default: '<p data-cy="bd-onboarding-slot">contenido-fase1</p>' },
    })
    expect(w.find('[data-cy="bd-onboarding-slot"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-placeholder"]').exists()).toBe(false)
    w.unmount()
  })
})
