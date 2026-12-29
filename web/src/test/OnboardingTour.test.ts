import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import OnboardingTour from '../components/bundeck/OnboardingTour.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${params.current}/${params.total}` : key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

function addTarget(attrs: Record<string, string>) {
  const el = document.createElement('div')
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  // jsdom: getBoundingClientRect devuelve 0s; damos tamaño vía stub abajo.
  document.body.appendChild(el)
  return el
}

let rectSpy: any

beforeEach(() => {
  document.body.innerHTML = ''
  rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    x: 10, y: 80, left: 10, top: 80, right: 110, bottom: 120, width: 100, height: 40,
    toJSON: () => ({}),
  }) as DOMRect)
})

afterEach(() => {
  rectSpy?.mockRestore()
  document.body.innerHTML = ''
})

describe('OnboardingTour (4.1)', () => {
  it('monta sobre targets reales, navega y el progreso refleja solo los mostrados (target ausente saltado)', async () => {
    addTarget({ 'data-cy': 'bd-profile-tab' })
    addTarget({ id: 'bd-drw' })
    // Sin QR a propósito: ese paso se omite en silencio.
    addTarget({ 'data-cy': 'bd-open-plugins' })
    addTarget({ 'data-cy': 'bd-open-settings' })

    const w = mount(OnboardingTour)
    await flushPromises()
    expect(w.find('[data-cy="bd-tour"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-tour-progress"]').text()).toBe('bd.onboardingStepOf:1/4')
    expect(w.text()).toContain('bd.tourProfilesTitle')

    await w.find('[data-cy="bd-tour-next"]').trigger('click')
    expect(w.find('[data-cy="bd-tour-progress"]').text()).toBe('bd.onboardingStepOf:2/4')
    expect(w.text()).toContain('bd.tourLibraryTitle')

    await w.find('[data-cy="bd-tour-prev"]').trigger('click')
    expect(w.find('[data-cy="bd-tour-progress"]').text()).toBe('bd.onboardingStepOf:1/4')
    w.unmount()
  })

  it('Saltar y Esc emiten done una sola vez (Esc aquí sí cierra como skip)', async () => {
    addTarget({ 'data-cy': 'bd-open-qr' })
    const w = mount(OnboardingTour)
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('done')).toHaveLength(1)
    await w.find('[data-cy="bd-tour-skip"]').trigger('click')
    expect(w.emitted('done')).toHaveLength(1)
    w.unmount()
  })

  it('sin ningún target visible no muestra tarjeta y termina solo', async () => {
    const w = mount(OnboardingTour)
    await flushPromises()
    expect(w.find('[data-cy="bd-tour"]').exists()).toBe(false)
    expect(w.emitted('done')).toHaveLength(1)
    w.unmount()
  })
})
