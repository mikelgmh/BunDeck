import { describe, it, expect } from 'vitest'
import {
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
  normalizeLocale,
  detectLocale,
} from '../composables/useI18n'
import {
  localizeActionField,
  localizeProp,
  localizeOptions,
  localizeOptionLabel,
  localizeLabeledItem,
  localizeManifestField,
  localizeTextValue,
} from '../composables/usePluginLocale'

/**
 * i18n por defecto inglés + detección del idioma del PC.
 * Prioridad: guardado > detectado-soportado > inglés.
 */
describe('locale por defecto y detección', () => {
  it('inglés por defecto, soportados en+es, fallback en', () => {
    expect(DEFAULT_LOCALE).toBe('en')
    expect(FALLBACK_LOCALE).toBe('en')
    expect([...SUPPORTED_LOCALES]).toEqual(['en', 'es'])
  })

  it('normalizeLocale: parte antes de -, minúsculas, whitelist', () => {
    expect(normalizeLocale('es-ES')).toBe('es')
    expect(normalizeLocale('ES')).toBe('es')
    expect(normalizeLocale('en-US')).toBe('en')
    expect(normalizeLocale('EN')).toBe('en')
    expect(normalizeLocale('fr')).toBeNull()
    expect(normalizeLocale('de-DE')).toBeNull()
    expect(normalizeLocale('')).toBeNull()
    expect(normalizeLocale(null)).toBeNull()
    expect(normalizeLocale(undefined)).toBeNull()
  })

  it('detectLocale: primer idioma soportado de navigator.languages', () => {
    const nav = globalThis.navigator as any
    const origLanguages = nav.languages
    const origLanguage = nav.language
    try {
      Object.defineProperty(nav, 'languages', { value: ['fr-FR', 'es-ES'], configurable: true })
      expect(detectLocale()).toBe('es')
      Object.defineProperty(nav, 'languages', { value: ['de', 'fr'], configurable: true })
      Object.defineProperty(nav, 'language', { value: 'en-US', configurable: true })
      expect(detectLocale()).toBe('en')
    } finally {
      Object.defineProperty(nav, 'languages', { value: origLanguages, configurable: true })
      Object.defineProperty(nav, 'language', { value: origLanguage, configurable: true })
    }
  })

  it('localizeActionField: locale → en → valor actual', () => {
    const action = {
      name: 'Nombre ES',
      description: 'Desc ES',
      i18n: {
        es: { name: 'Nombre ES', description: 'Desc ES' },
        en: { name: 'EN name', description: 'EN desc' },
      },
    }
    expect(localizeActionField(action, 'name', 'es')).toBe('Nombre ES')
    expect(localizeActionField(action, 'name', 'en')).toBe('EN name')
    expect(localizeActionField(action, 'description', 'en')).toBe('EN desc')
    // Sin dict: valor actual.
    expect(localizeActionField({ name: 'Solo' } as any, 'name', 'en')).toBe('Solo')
    expect(localizeActionField(null, 'name', 'en', 'FB')).toBe('FB')
    // Sin entrada en locale: cae a en.
    expect(localizeActionField({ name: 'Base', i18n: { en: { name: 'EN' } } } as any, 'name', 'es')).toBe('EN')
  })

  it('localizeProp: locale → en → valor plano (único punto de render de SchemaForm)', () => {
    const prop = {
      title: 'Título ES',
      description: 'Desc ES',
      ui: {
        placeholder: 'PH ui',
        options: [
          { value: 'a', label: 'A ES', i18n: { es: { label: 'A ES' }, en: { label: 'A EN' } } },
          { value: 'b', label: 'B plano' },
        ],
      },
      i18n: {
        es: { title: 'Título ES', description: 'Desc ES', placeholder: 'PH ES', options: { b: 'B ES' } },
        en: { title: 'Title EN', description: 'Desc EN', placeholder: 'PH EN', options: { b: 'B EN' } },
      },
    }
    const es = localizeProp(prop, 'es')
    expect(es.title).toBe('Título ES')
    expect(es.description).toBe('Desc ES')
    expect(es.placeholder).toBe('PH ES')
    // Opción con i18n propio > dict de la prop > etiqueta plana.
    expect(es.options).toEqual([
      { value: 'a', label: 'A ES' },
      { value: 'b', label: 'B ES' },
    ])
    const en = localizeProp(prop, 'en')
    expect(en.title).toBe('Title EN')
    expect(en.options).toEqual([
      { value: 'a', label: 'A EN' },
      { value: 'b', label: 'B EN' },
    ])
    // Sin dict: valores planos (compat con plugins externos).
    const plain = localizeProp({ title: 'T', description: 'D', ui: { placeholder: 'P', options: [{ value: 1, label: 'Uno' }] } }, 'es')
    expect(plain).toEqual({ title: 'T', description: 'D', placeholder: 'P', options: [{ value: 1, label: 'Uno' }] })
    // Sin entrada en locale: cae a en.
    expect(localizeProp({ title: 'Base', i18n: { en: { title: 'EN' } } } as any, 'es').title).toBe('EN')
    // Prop nula: vacíos.
    expect(localizeProp(null, 'es')).toEqual({ title: '', description: '', placeholder: '', options: [] })
  })

  it('localizeOptions / localizeOptionLabel: per-opción → plano → valor', () => {
    const opts = [
      { value: 'x', label: 'X ES', i18n: { es: { label: 'X ES' }, en: { label: 'X EN' } } },
      { value: 'y', label: 'Y plano' },
      { value: 'z' },
    ]
    expect(localizeOptions(opts, 'en').map((o) => o.label)).toEqual(['X EN', 'Y plano', 'z'])
    // Sin label: cae al value; sin opción: al fallback.
    expect(localizeOptionLabel({ value: 'v' }, 'es', 'FB')).toBe('v')
    expect(localizeOptionLabel(null, 'es', 'FB')).toBe('FB')
  })

  it('localizeLabeledItem / localizeManifestField / localizeTextValue: fallback común', () => {
    const state = { label: 'Base', i18n: { en: { label: 'EN label' } } }
    expect(localizeLabeledItem(state, 'es')).toBe('EN label')
    expect(localizeLabeledItem({ label: 'Solo' }, 'es')).toBe('Solo')
    expect(localizeLabeledItem(null, 'es', 'FB')).toBe('FB')
    const manifest = {
      name: 'Base', description: 'Base', instructions: 'Base',
      i18n: { es: { name: 'ES', instructions: 'ES-i' }, en: { name: 'EN', description: 'EN-d', instructions: 'EN-i' } },
    }
    expect(localizeManifestField(manifest, 'name', 'es')).toBe('ES')
    // description sin es: cae a en.
    expect(localizeManifestField(manifest, 'description', 'es')).toBe('EN-d')
    expect(localizeManifestField(manifest, 'instructions', 'es')).toBe('ES-i')
    expect(localizeTextValue(null, 'name', 'es', 'FB')).toBe('FB')
  })
})
