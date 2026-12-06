import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import PluginsPane from '../components/bundeck/PluginsPane.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {}
  })
}))

const detailed = [
  // builtin desactivado por defecto (caso Tuya): sin cargar, sin error.
  { id: 'tuya', name: 'Tuya', version: '1.1.0', author: 'BunDeck', enabled: false, loaded: false, status: 'disabled', lastError: null, sourceType: 'builtin', actionsCount: 5, manifest: {} },
  // builtin activo ( Alfonso ): cargado.
  { id: 'shell', name: 'Shell', version: '1.0.1', author: 'BunDeck', enabled: true, loaded: true, status: 'active', lastError: null, sourceType: 'builtin', actionsCount: 1, manifest: {} },
  // externo en error: recargar sí tiene sentido.
  { id: 'ext-bad', name: 'Roto', version: '0.0.1', author: 'x', enabled: true, loaded: false, status: 'error', lastError: 'boom', sourceType: 'zip', actionsCount: 1, manifest: {} },
]

function mountPane() {
  return mount(PluginsPane, { props: { detailed, busyId: null } })
}

describe('PluginsPane: toggle de builtins', () => {
  it('el toggle de un builtin desactivado está habilitado y emite toggle-plugin', async () => {
    const wrapper = mountPane()
    const boxes = wrapper.findAll('.bd-sw input[type="checkbox"]')
    expect(boxes.length).toBe(3)
    // Tuya: no deshabilitado aunque sea builtin.
    expect((boxes[0].element as HTMLInputElement).disabled).toBe(false)
    await boxes[0].setValue(true)
    expect(wrapper.emitted('toggle-plugin')).toEqual([['tuya', true]])
    // Shell activo: tampoco deshabilitado; apagar emite false.
    expect((boxes[1].element as HTMLInputElement).disabled).toBe(false)
    await boxes[1].setValue(false)
    expect(wrapper.emitted('toggle-plugin')).toEqual([['tuya', true], ['shell', false]])
    wrapper.unmount()
  })

  it('recargar solo sale en error o en activo-sin-cargar, no en desactivado', () => {
    const wrapper = mountPane()
    const rows = wrapper.findAll('.bd-lrow')
    const reloadIn = (i: number) => rows[i].findAll('button.bd-btn').filter((b) => !b.classes().includes('bd-dng'))
    // Tuya desactivado sin error: sin botón de recargar.
    expect(reloadIn(0).length).toBe(0)
    // Shell activo y cargado: sin botón de recargar.
    expect(reloadIn(1).length).toBe(0)
    // Externo en error: con botón de recargar.
    expect(reloadIn(2).length).toBe(1)
    wrapper.unmount()
  })
})
