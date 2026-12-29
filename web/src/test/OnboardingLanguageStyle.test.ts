import { describe, it, expect, vi } from 'vitest'
import { ref } from 'vue'
import { mount } from '@vue/test-utils'
import OnboardingLanguageStep from '../components/bundeck/OnboardingLanguageStep.vue'
import OnboardingStyleStep from '../components/bundeck/OnboardingStyleStep.vue'

const mockLocale = ref('es')
const mockSetLocale = vi.fn((loc: string) => {
  mockLocale.value = loc
})

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    // t identidad: se assertan claves (toolbar.* reutilizadas de Ajustes).
    t: (key: string) => key,
    currentLocale: mockLocale,
    setLocale: mockSetLocale,
    loadSavedLocale: () => {},
  }),
}))

describe('OnboardingLanguageStep (1.1)', () => {
  it('opciones es/en reales del sistema, marcada la actual; cambiar guarda al instante con apiBase', async () => {
    mockLocale.value = 'es'
    mockSetLocale.mockClear()
    const w = mount(OnboardingLanguageStep, { props: { apiBase: 'http://host:3001/api/v1' } })

    const es = w.find('[data-cy="bd-onboarding-lang-es"]')
    const en = w.find('[data-cy="bd-onboarding-lang-en"]')
    expect(es.exists()).toBe(true)
    expect(en.exists()).toBe(true)
    expect((es.element as HTMLInputElement).checked).toBe(true)
    expect((en.element as HTMLInputElement).checked).toBe(false)
    // Etiquetas reutilizadas de Ajustes (toolbar.*), sin duplicar textos.
    expect(w.text()).toContain('toolbar.spanish')
    expect(w.text()).toContain('toolbar.english')

    await en.setValue(true)
    expect(mockSetLocale).toHaveBeenCalledWith('en', 'http://host:3001/api/v1')
    w.unmount()
  })
})

describe('OnboardingStyleStep (1.2)', () => {
  it('dos cards con aria-pressed según modelo; click emite update:modelValue', async () => {
    const w = mount(OnboardingStyleStep, { props: { modelValue: 'complete' } })
    const minimal = w.find('[data-cy="bd-onboarding-style-minimal"]')
    const complete = w.find('[data-cy="bd-onboarding-style-complete"]')
    expect(minimal.attributes('aria-pressed')).toBe('false')
    expect(complete.attributes('aria-pressed')).toBe('true')
    expect(w.text()).toContain('bd.onboardingStyleMinimal')
    expect(w.text()).toContain('bd.onboardingStyleComplete')

    await minimal.trigger('click')
    expect(w.emitted('update:modelValue')).toEqual([['minimal']])
    w.unmount()
  })
})
