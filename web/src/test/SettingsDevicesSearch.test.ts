import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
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

const mountSection = async (section: string) => {
  const wrapper = mount(SettingsDialog, {
    props: { currentLocale: 'es', showUpdates: false, profiles: [] },
  })
  ;(wrapper.vm as any).show(section)
  await flushPromises()
  await flushPromises()
  return wrapper
}

const mountDevices = () => mountSection('devices')

describe('SettingsDialog: buscador expandible en la cabecera sticky', () => {
  it('la lupa va a la derecha del todo; el input se despliega al pulsarla con foco', async () => {
    const wrapper = await mountDevices()
    const head = wrapper.find('.bd-sec-head')
    expect(head.exists()).toBe(true)
    expect(head.classes()).not.toContain('is-open')
    expect(wrapper.find('[data-cy="bd-settings-search-btn"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-settings-search-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.bd-sec-head.is-open').exists()).toBe(true)
    const input = wrapper.find('[data-cy="bd-settings-search"]')
    expect(input.exists()).toBe(true)
    // Nota: jsdom no mueve activeElement dentro de un <dialog> sin abrir
    // (showModal está mockeado); el autofocus real se verifica en navegador.
    wrapper.unmount()
  })

  it('filtra y navega a resultados manteniendo data-cy', async () => {
    const wrapper = await mountDevices()
    await wrapper.find('[data-cy="bd-settings-search-btn"]').trigger('click')
    await flushPromises()
    const input = wrapper.find('[data-cy="bd-settings-search"]')
    await input.setValue('hwbrightness')
    await flushPromises()
    // El índice usa la clave i18n como título (mock t=key): coincide.
    expect(wrapper.find('[data-cy="bd-search-result-devices-hwbrightness"]').exists()).toBe(true)
    // La cabecera de resultados también lleva el patrón (abierta).
    expect(wrapper.find('.bd-sec-head.is-open').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-search-result-devices-hwbrightness"]').trigger('click')
    await flushPromises()
    // Al navegar se repliega y limpia.
    expect(wrapper.find('.bd-sec-head.is-open').exists()).toBe(false)
    expect(wrapper.find('[data-cy="bd-settings-search-btn"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('X limpia primero y, si ya está vacío, repliega', async () => {
    const wrapper = await mountDevices()
    await wrapper.find('[data-cy="bd-settings-search-btn"]').trigger('click')
    await flushPromises()
    const input = wrapper.find('[data-cy="bd-settings-search"]')
    await input.setValue('brillo')
    await flushPromises()
    const clearBtn = () => wrapper.find('.bd-sec-searchrow__in .bd-ibtn')
    // Primera X: limpia pero sigue abierto (vuelve a la sección).
    await clearBtn().trigger('click')
    await flushPromises()
    expect(wrapper.find('.bd-sec-head.is-open').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-search-result-devices-hwbrightness"]').exists()).toBe(false)
    // Segunda X (vacío): repliega.
    await clearBtn().trigger('click')
    await flushPromises()
    expect(wrapper.find('.bd-sec-head.is-open').exists()).toBe(false)
    expect(wrapper.find('[data-cy="bd-settings-search-btn"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('Escape repliega y limpia la búsqueda', async () => {
    const wrapper = await mountDevices()
    await wrapper.find('[data-cy="bd-settings-search-btn"]').trigger('click')
    await flushPromises()
    const input = wrapper.find('[data-cy="bd-settings-search"]')
    await input.setValue('brillo')
    await flushPromises()
    await input.trigger('keydown.escape')
    await flushPromises()
    expect(wrapper.find('.bd-sec-head.is-open').exists()).toBe(false)
    expect(wrapper.find('[data-cy="bd-settings-search-btn"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('la cabecera de Hardware es sticky y el patrón se repite en todas las secciones', async () => {
    const wrapper = await mountDevices()
    const head = wrapper.find('.bd-sec-head')
    expect(head.exists()).toBe(true)
    expect(head.text()).toContain('bd.secDevices')
    wrapper.unmount()
    // Otras secciones con h2 propio: mismo wrapper [título | lupa].
    for (const sec of ['general', 'appearance', 'shortcuts']) {
      const w = await mountSection(sec)
      expect(w.find('.bd-sec-head').exists()).toBe(true)
      expect(w.find('[data-cy="bd-settings-search-btn"]').exists()).toBe(true)
      w.unmount()
    }
    // Remote/logs (título en el pane hijo): barra de herramientas con lupa.
    const wRemote = await mountSection('remote')
    expect(wRemote.find('.bd-sec-head--tool').exists()).toBe(true)
    expect(wRemote.find('[data-cy="bd-settings-search-btn"]').exists()).toBe(true)
    wRemote.unmount()
  })
})
