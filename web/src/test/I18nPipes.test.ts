import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import es from '../i18n/locales/es.json'
import en from '../i18n/locales/en.json'

/**
 * vue-i18n treats `|` as a plural separator and `{{ }}` as a
 * nested placeholder: a message with `||` or `{{variable}}` blows up at
 * compile time ("Plural must have messages" / "Not allowed nest placeholder") and
 * leaves the component render frozen. It happened with `bd.helpOps`,
 * `bd.looksHint` and `bd.helpBuiltins` (Rules/Looks tabs dead only
 * in a real browser; the tests mock t()) and with `bd.keyCodePlaceholder`
 * and `bd.aboutReview`.
 *
 * This test compiles ALL messages with the real compiler: if someone
 * adds another `|`, `{{ }}` or `@malformed`, it fails here and not in production.
 */
function collectKeys(node: unknown, prefix = '', out: string[] = []): string[] {
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k
      if (typeof v === 'string') out.push(key)
      else collectKeys(v, key, out)
    }
  }
  return out
}

const i18n = createI18n({
  legacy: false,
  locale: 'es',
  fallbackLocale: 'en',
  messages: { en, es },
})

describe('i18n: todos los mensajes compilan sin errores', () => {
  it.each([
    ['es', es],
    ['en', en],
  ])('compila cada mensaje de %s con el compilador real', (lang, messages) => {
    i18n.global.locale.value = lang as 'es' | 'en'
    const failures: string[] = []
    for (const key of collectKeys(messages)) {
      try {
        // With no parameters: lone `{name}` warn but do not throw;
        // the problematic `|`, `{{ }}` and `@` throw at compile time.
        i18n.global.t(key)
      } catch (e) {
        failures.push(`${key}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`)
      }
    }
    expect(failures).toEqual([])
  })
})
