import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import SettingsDialog from '../components/bundeck/SettingsDialog.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({ t: (key: string) => String(key) }),
}))

beforeEach(() => {
  ;(HTMLDialogElement.prototype as any).showModal = vi.fn()
  ;(HTMLDialogElement.prototype as any).close = vi.fn()
  ;(Element.prototype as any).scrollTo = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }) as any))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const cssPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'styles', 'bundeck.css')
const css = readFileSync(cssPath, 'utf-8')

/** Extracts the `{...}` block of the first rule matching the selector. */
const ruleBody = (selector: string): string => {
  const idx = css.indexOf(selector)
  expect(idx, `regla ${selector}`).toBeGreaterThanOrEqual(0)
  const open = css.indexOf('{', idx)
  let depth = 0
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++
    if (css[i] === '}') {
      depth--
      if (depth === 0) return css.slice(open + 1, i)
    }
  }
  throw new Error(`sin cierre para ${selector}`)
}

/** Effective padding-top/bottom of a `padding:` shorthand (1-4 values). */
const paddingTopBottom = (body: string): { top: string; bottom: string } => {
  const m = body.match(/padding\s*:\s*([^;]+);/)
  expect(m, 'padding declarado').toBeTruthy()
  const parts = m![1].trim().split(/\s+/)
  const [top, , bottom] =
    parts.length === 1
      ? [parts[0], parts[0], parts[0]]
      : parts.length === 2
        ? [parts[0], parts[1], parts[0]]
        : parts.length === 3
          ? [parts[0], parts[1], parts[2]]
          : [parts[0], parts[1], parts[2]]
  return { top, bottom: bottom ?? top }
}

describe('SettingsDialog: cabecera sticky con padding simétrico', () => {
  it('el padding de arriba y abajo es el mismo (base y móvil)', () => {
    const base = paddingTopBottom(ruleBody('.bundeck .bd-sec-head'))
    expect(base.top).toBe(base.bottom)

    const mediaIdx = css.indexOf('@media (max-width: 700px)')
    expect(mediaIdx).toBeGreaterThanOrEqual(0)
    const mediaBlock = css.slice(mediaIdx)
    const headInMedia = mediaBlock.match(/\.bundeck \.bd-sec-head\s*\{([^}]*)\}/)
    expect(headInMedia, 'regla móvil de .bd-sec-head').toBeTruthy()
    const mobile = paddingTopBottom(headInMedia![1])
    expect(mobile.top).toBe(mobile.bottom)
  })
})

describe('SettingsDialog: la fila de búsqueda colapsada ocupa 0px', () => {
  it('el contenedor no aporta gap en vertical cuando está cerrada', () => {
    const head = ruleBody('.bundeck .bd-sec-head')
    // No global `gap:` at all (it would add space between lines even though the row
    // measures 0): only column-gap + row-gap 0.
    expect(head).not.toMatch(/(^|;|\s)gap\s*:/)
    expect(head).toMatch(/row-gap\s*:\s*0/)
  })

  it('la fila colapsada fuerza margen/padding/borde a 0 (ella y su hijo)', () => {
    const closed = ruleBody('.bundeck .bd-sec-searchrow')
    expect(closed).toMatch(/margin\s*:\s*0/)
    expect(closed).toMatch(/padding\s*:\s*0/)
    expect(closed).toMatch(/border\s*:\s*0/)
    // Belt and braces for the direct child.
    expect(css).toMatch(/:not\(\.is-open\)\s+\.bd-sec-searchrow__in/)
  })

  it('el aire vertical solo existe cuando está abierta (animación intacta)', () => {
    const open = ruleBody('.bundeck .bd-sec-head.is-open .bd-sec-searchrow')
    expect(open).toMatch(/margin-top\s*:\s*[^0;]/)
    // The expansion stays animated.
    expect(open).toMatch(/grid-template-rows\s*:\s*1fr/)
    expect(open).toMatch(/transition\s*:[^;]*grid-template-rows/)
    const closed = ruleBody('.bundeck .bd-sec-searchrow')
    expect(closed).toMatch(/grid-template-rows\s*:\s*0fr/)
    expect(closed).toMatch(/transition\s*:[^;]*grid-template-rows/)
  })

  it('la estructura sigue montando fila colapsada + lupa que la abre', async () => {
    const wrapper = mount(SettingsDialog, {
      props: { currentLocale: 'es', showUpdates: false, profiles: [] },
    })
    ;(wrapper.vm as any).show('devices')
    await flushPromises()
    const head = wrapper.find('.bd-sec-head')
    expect(head.exists()).toBe(true)
    expect(head.classes()).not.toContain('is-open')
    // The row exists but collapsed: with no is-open there is no vertical air.
    expect(head.find('.bd-sec-searchrow').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-settings-search-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.bd-sec-head.is-open').exists()).toBe(true)
    wrapper.unmount()
  })
})
