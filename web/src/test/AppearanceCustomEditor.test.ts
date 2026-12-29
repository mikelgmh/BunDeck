import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

function stubMatchMedia(light: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((q: string) => ({
      matches: String(q).includes('prefers-color-scheme: light') ? light : false,
      media: q,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  })
}

async function loadUi() {
  vi.resetModules()
  localStorage.clear()
  stubMatchMedia(false)
  window.history.pushState({}, '', '/')
  const ui = await import('../composables/useBunDeckUi')
  // El editor se importa DESPUÉS del reset para compartir el mismo
  // singleton de UI que el test manipula (si no, serían dos instancias).
  const editor = (await import('../components/bundeck/AppearanceCustomEditor.vue')).default
  return { ui, editor }
}

beforeEach(() => {
  vi.unstubAllGlobals()
})

describe('AppearanceCustomEditor (3.2)', () => {
  it('preview refleja el borrador sin aplicar hasta Guardar; al guardar corrige y selecciona custom', async () => {
    const { ui, editor: AppearanceCustomEditor } = await loadUi()
    ui.bdSetPalette('custom')
    const w = mount(AppearanceCustomEditor)
    await flushPromises()

    // Cambiar fondo del borrador: la preview lo refleja, la app no (aún no hay custom guardada).
    const bgInput = w.find('[data-cy="bd-custom-bg"]')
    await bgInput.setValue('#101014')
    await w.find('[data-cy="bd-custom-text"]').setValue('#555555')
    await flushPromises()
    expect(ui.bdCustomPalette.value).toBeNull()
    expect(w.find('[data-cy="bd-custom-preview"]').exists()).toBe(true)

    await w.find('[data-cy="bd-custom-save"]').trigger('click')
    await flushPromises()
    expect(ui.bdPalette.value).toBe('custom')
    const saved = ui.bdCustomPalette.value!
    expect(saved).not.toBeNull()
    expect(saved.bg).toBe('#101014')
    // Texto ilegible de entrada corregido (ya no es el #555555 tecleado).
    expect(saved.text).not.toBe('#555555')
    const stored = JSON.parse(localStorage.getItem('bundeck:ui') ?? '{}')
    expect(stored.customPalette.bg).toBe('#101014')
    w.unmount()
  })

  it('editar de nuevo precarga lo guardado; built-in no borra; modo contrario deriva y al volver reaparecen los valores', async () => {
    const { ui, editor: AppearanceCustomEditor } = await loadUi()
    ui.bdSetCustomPalette({ accent: '#3366ff', bg: '#101014', tile: '#1c1c22', text: '#eeeeee', radius: 12 })
    expect(ui.bdCustomPalette.value?.variant).toBe('dark')
    const darkBg = ui.bdVariantTokenStyle.value['--bd-bg']
    expect(darkBg).toBe('#101014')

    // Cambiar a built-in no borra la custom.
    ui.bdSetPalette('grafito')
    expect(ui.bdCustomPalette.value?.bg).toBe('#101014')

    // Modo claro: la variante derivada difiere; al volver a oscuro, intacta.
    ui.bdSetPalette('custom')
    ui.bdSetColorMode('light')
    await nextTick()
    expect(ui.bdResolvedVariant.value).toBe('light')
    expect(ui.bdVariantTokenStyle.value['--bd-bg']).not.toBe('#101014')
    ui.bdSetColorMode('dark')
    await nextTick()
    expect(ui.bdVariantTokenStyle.value['--bd-bg']).toBe('#101014')

    // El editor precarga los valores guardados.
    const w = mount(AppearanceCustomEditor)
    await flushPromises()
    expect((w.find('[data-cy="bd-custom-bg"]').element as HTMLInputElement).value).toBe('#101014')
    w.unmount()
  })
})
