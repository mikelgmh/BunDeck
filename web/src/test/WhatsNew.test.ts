import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { compareVersions, selectWhatsNewEntries, WHATS_NEW_ENTRIES } from '../utils/whatsnew'
import WhatsNewDialog from '../components/bundeck/WhatsNewDialog.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

describe('whatsnew selección por versión (4.2)', () => {
  const entries = [
    { version: '1.49.0', items: [{ titleKey: 'a', bodyKey: 'b' }] },
    { version: '1.51.1', items: [{ titleKey: 'c', bodyKey: 'd' }] },
    { version: '2.0.0', items: [{ titleKey: 'e', bodyKey: 'f' }] },
  ]

  it('compareVersions numérica', () => {
    expect(compareVersions('1.51.1', '1.51.1')).toBe(0)
    expect(compareVersions('1.51.1', '1.50.0')).toBe(1)
    expect(compareVersions('1.9.0', '1.51.1')).toBe(-1)
    expect(compareVersions('2.0.0', '1.51.1')).toBe(1)
  })

  it('caso b/c: sin seenVersion se muestran las <= actual una vez', () => {
    expect(selectWhatsNewEntries('1.51.1', null, entries).map((e) => e.version)).toEqual(['1.49.0', '1.51.1'])
    expect(selectWhatsNewEntries('1.51.1', '1.49.0', entries).map((e) => e.version)).toEqual(['1.51.1'])
  })

  it('seen == actual ⇒ ninguna (sin diálogo vacío)', () => {
    expect(selectWhatsNewEntries('1.51.1', '1.51.1', entries)).toEqual([])
  })

  it('sin versión actual válida ⇒ ninguna; la entrada real de la fase existe para el package.json actual', () => {
    expect(selectWhatsNewEntries(null, null, entries)).toEqual([])
    expect(selectWhatsNewEntries(undefined, '1.0.0', entries)).toEqual([])
    expect(WHATS_NEW_ENTRIES.some((e) => e.version === '1.51.1')).toBe(true)
    expect(WHATS_NEW_ENTRIES[0].items.length).toBeGreaterThanOrEqual(4)
    expect(selectWhatsNewEntries('1.51.1', '1.50.0').map((e) => e.version)).toEqual(['1.51.1'])
  })
})

describe('WhatsNewDialog', () => {
  it('muestra entradas y Entendido emite done una sola vez', async () => {
    const w = mount(WhatsNewDialog, { props: { entries: WHATS_NEW_ENTRIES } })
    await flushPromises()
    expect(w.find('[data-cy="bd-whatsnew"]').exists()).toBe(true)
    expect(w.text()).toContain('v1.51.1')
    expect(w.text()).toContain('bd.whatsNewWizardTitle')
    await w.find('[data-cy="bd-whatsnew-gotit"]').trigger('click')
    expect(w.emitted('done')).toHaveLength(1)
    await w.find('[data-cy="bd-whatsnew-close"]').trigger('click')
    expect(w.emitted('done')).toHaveLength(1)
    w.unmount()
  })
})
