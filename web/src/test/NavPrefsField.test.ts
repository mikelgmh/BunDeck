import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import NavPrefsField from '../components/bundeck/NavPrefsField.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

describe('NavPrefsField B5', () => {
  it('muestra la resolución efectiva y emite parches por control', async () => {
    const w = mount(NavPrefsField, { props: { value: { dots: true } } })
    // Defaults visibles: show/left/60/full.
    expect(w.find('[data-cy="bd-navpref-bar-show"]').attributes('aria-pressed')).toBe('true')
    expect(w.find('[data-cy="bd-navpref-side-left"]').attributes('aria-pressed')).toBe('true')
    expect((w.find('[data-cy="bd-navpref-size"]').element as HTMLSelectElement).value).toBe('60')

    await w.find('[data-cy="bd-navpref-bar-swipe"]').trigger('click')
    await w.find('[data-cy="bd-navpref-side-right"]').trigger('click')
    await w.find('[data-cy="bd-navpref-style-slim"]').trigger('click')
    await w.find('[data-cy="bd-navpref-swipe-y"]').trigger('click')
    await w.find('[data-cy="bd-navpref-dots"]').setValue(false)
    await w.find('[data-cy="bd-navpref-size"]').setValue('76')

    expect(w.emitted('change')).toEqual([
      [{ bar: 'swipe' }],
      [{ side: 'right' }],
      [{ nav: 'slim' }],
      [{ swipe: 'y' }],
      [{ dots: false }],
      [{ size: 76 }],
    ])
  })

  it('reducido (bloque del wizard): solo visible/lado/tamaño', () => {
    const w = mount(NavPrefsField, { props: { value: { bar: 'button' }, reduced: true } })
    expect(w.find('[data-cy="bd-navpref"]').exists()).toBe(false)
    expect(w.find('[data-cy="bd-navpref-reduced"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-navpref-style-full"]').exists()).toBe(false)
    expect(w.find('[data-cy="bd-navpref-dots"]').exists()).toBe(false)
    expect(w.find('[data-cy="bd-navpref-bar-button"]').attributes('aria-pressed')).toBe('true')
  })
})
