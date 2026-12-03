import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import KeyLearnWizard from '../components/bundeck/KeyLearnWizard.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

vi.mock('gridstack', () => ({
  GridStack: {
    init: vi.fn(() => ({
      on: vi.fn(),
      destroy: vi.fn(),
      makeWidget: vi.fn(),
      removeWidget: vi.fn(),
      setStatic: vi.fn(),
      column: vi.fn(),
    })),
  },
}))

const kbExt = {
  id: 'ext:1',
  vid: 4660,
  pid: 22136,
  serial: 'A',
  name: 'Numpad externo',
  path: '/dev/hidraw0',
  transport: 'usb',
  usages: [],
}
const kbOther = { ...kbExt, id: 'other:1', name: 'Otro teclado' }

let lastPost: any = null
let lastPut: any = null
let failLearnStart = false
let failPutLayout = false

const fetchMock = vi.fn(async (url: string, init?: any) => {
  const body = (() => {
    try {
      return JSON.parse(String(init?.body ?? '{}'))
    } catch {
      return {}
    }
  })()
  if (String(url).includes('/input/detect/start')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'detect-1' }) } as any
  }
  if (String(url).includes('/input/learn/start')) {
    if (failLearnStart) {
      return { ok: false, status: 400, json: async () => ({ error: 'keypad sin vínculo con hardware' }) } as any
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'learn-1' }) } as any
  }
  if (String(url).includes('/devices') && init?.method === 'POST') {
    lastPost = body
    return { ok: true, status: 201, json: async () => ({ id: 'kp-1', name: body.name }) } as any
  }
  if (/\/devices\//.test(String(url)) && init?.method === 'PUT' && body?.layout_map !== undefined) {
    lastPut = body
    if (failPutLayout) {
      return { ok: false, status: 400, json: async () => ({ error: 'layout_map inválido: 0x59: clave debe ser…' }) } as any
    }
    return { ok: true, status: 200, json: async () => ({ id: 'kp-1' }) } as any
  }
  return { ok: true, status: 200, json: async () => ({}) } as any
})

beforeEach(() => {
  lastPost = null
  lastPut = null
  failLearnStart = false
  failPutLayout = false
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  if (typeof HTMLDialogElement !== 'undefined') {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function (this: any) {
        this.open = true
      } as any
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function (this: any) {
        this.open = false
      } as any
    }
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const baseProps = {
  apiBase: 'http://localhost:3001/api/v1',
  deviceId: '',
  deviceName: '',
  cols: 4,
  rows: 5,
  initialMap: {},
}

const keyEvent = (dev: string, usage: number, down = true) =>
  new CustomEvent('bundeck:input-key', { detail: { dev, usage, code: `Usage${usage}`, down } })
const keyEventWithId = (dev: string, usage: number, vid: number, pid: number) =>
  new CustomEvent('bundeck:input-key', { detail: { dev, usage, code: `Usage${usage}`, down: true, vid, pid } })
const learnEvent = (usage: number, session = 'learn-1') =>
  new CustomEvent('bundeck:input-learn', { detail: { session, usage, code: `Usage${usage}`, dev: 'kp-1' } })

describe('KeyLearnWizard: pantalla 1 (detección por tecla + nombre)', () => {
  it('abre en escucha y pide detect/start al backend', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1 })
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/input/detect/start'),
      expect.anything(),
    )
    expect(wrapper.find('[data-cy="keypad-wizard-detect"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('la primera tecla adopta la fila y avanza a la pantalla 2 (grid+grabación)', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt, kbOther] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1 })
    await flushPromises()
    window.dispatchEvent(keyEvent('ext:1', 89))
    await flushPromises()
    // Avance diferido 450 ms (feedback visual del radar) + adopt + learn.
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-step-2"].is-active').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-locked"]').text()).toContain('Numpad externo')
    // Adopt: POST /devices + learn/start, grid visible y adopted emitido.
    expect(lastPost).toMatchObject({ kind: 'keypad', cols: 4, rows: 5, layout_model: 'generic-17' })
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/input/learn/start'),
      expect.anything(),
    )
    expect(wrapper.find('[data-cy="keypad-wizard-grid"]').exists()).toBe(true)
    expect(wrapper.emitted('adopted')).toBeTruthy()
    wrapper.unmount()
  })

  it('cualquier tecla fija el dispositivo (sin excepciones por teclado)', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt, kbOther] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1 })
    await flushPromises()
    window.dispatchEvent(keyEvent('other:1', 4))
    await flushPromises()
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-step-2"].is-active').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-locked"]').text()).toContain('Otro teclado')
    wrapper.unmount()
  })

  it('el botón Continuar adopta sin esperar al auto-avance', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1, keyboard: kbExt })
    await flushPromises()
    // Sin detect/start cuando hay preselección, pero con CTA explícito.
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/input/detect/start'),
      expect.anything(),
    )
    await wrapper.find('[data-cy="keypad-wizard-next"]').trigger('click')
    await flushPromises()
    expect(lastPost).toMatchObject({ kind: 'keypad' })
    expect(wrapper.find('[data-cy="keypad-wizard-grid"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('paso 1 con teclado preseleccionado: lo fija sin detect/start y auto-avanza', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt, kbOther] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1, keyboard: kbExt })
    await flushPromises()
    // La adopción vía lista unificada no abre escucha: ya hay dispositivo.
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/input/detect/start'),
      expect.anything(),
    )
    // El radar muestra el estado "fijado" (el mock de i18n devuelve claves,
    // así que se comprueba por clase, no por texto interpolado).
    expect(wrapper.find('[data-cy="keypad-wizard-detect"]').classes()).toContain('is-hit')
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-step-2"].is-active').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-locked"]').text()).toContain('Numpad externo')
    wrapper.unmount()
  })

  it('la tecla de CUALQUIER interfaz del grupo fija el dispositivo (lista manual agrupada)', async () => {
    const mi0 = { ...kbExt, id: 'razer-mi0', name: 'Razer Numpad', vid: '1532', pid: '024e', serial: 'RS1', path: 'p0' }
    const mi1 = { ...mi0, id: 'razer-mi1', path: 'p1' }
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [mi0, mi1] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1 })
    await flushPromises()
    // Manual agrupado: un solo botón con pill de interfaces.
    expect(wrapper.find('[data-cy="keypad-wizard-manual-razer-mi0"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-manual-razer-mi1"]').exists()).toBe(false)
    // Pulsar en la segunda interfaz también lo fija (atribución por lista plana).
    window.dispatchEvent(keyEvent('razer-mi1', 89))
    await flushPromises()
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-step-2"].is-active').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-locked"]').text()).toContain('Razer Numpad')
    wrapper.unmount()
  })

  it('el friendly name precarga el nombre vivo del aparato (editable)', async () => {
    const razer = { ...kbExt, id: 'razer:1', name: 'Razer BlackWidow' }
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [razer] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1 })
    await flushPromises()
    window.dispatchEvent(keyEvent('razer:1', 89))
    await flushPromises()
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    const input = wrapper.find('[data-cy="keypad-wizard-name"]')
    expect(input.exists()).toBe(true)
    expect((input.element as HTMLInputElement).value).toBe('Razer BlackWidow')
    wrapper.unmount()
  })

  it('dispositivo desconocido sin identidad: no avanza (evita fila huérfana)', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1 })
    await flushPromises()
    window.dispatchEvent(keyEvent('fantasma:9', 89))
    await flushPromises()
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    // Sigue en la pantalla 1, con aviso (el mock i18n devuelve la clave).
    expect(wrapper.find('[data-cy="keypad-wizard-step-1"].is-active').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-detect"]').exists()).toBe(true)
    expect(wrapper.find('[role="alert"]').text()).toContain('keypad.unknownDevice')
    wrapper.unmount()
  })

  it('id desconocido pero con vid/pid en el evento: avanza con identidad', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1 })
    await flushPromises()
    window.dispatchEvent(keyEventWithId('nuevo:7', 89, 5426, 590))
    await flushPromises()
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-step-2"].is-active').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('KeyLearnWizard: pantalla 2 (grid GridStack + grabación)', () => {
  it('el preset 6×3 guarda geometría libre con modelo null', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1, keyboard: kbExt })
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-next"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-grid"]').exists()).toBe(true)
    // Modo editar: presets + columnas + añadir.
    await wrapper.find('[data-cy="keypad-wizard-mode-edit"]').trigger('click')
    await wrapper.find('[data-cy="keypad-wizard-preset-6x3"]').trigger('click')
    await flushPromises()
    // Vuelta a grabar: enlazar una tecla y guardar.
    await wrapper.find('[data-cy="keypad-wizard-mode-record"]').trigger('click')
    window.dispatchEvent(learnEvent(89))
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    expect(lastPut).toMatchObject({ cols: 6, rows: 3, layout_model: null })
    expect(lastPut.layout_map).toEqual({ '0x59': 0 })
    wrapper.unmount()
  })

  it('modos grabar/editar: banner contextual, añadir y quitar tecla', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad' })
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-mode-record"]').attributes('aria-pressed')).toBe('true')
    await wrapper.find('[data-cy="keypad-wizard-mode-edit"]').trigger('click')
    expect(wrapper.find('[data-cy="keypad-wizard-banner"]').text()).toContain('keypad.editHint')
    expect(wrapper.find('[data-cy="keypad-wizard-add-key"]').exists()).toBe(true)
    expect(wrapper.findAll('.bd-keylearn-cell').length).toBe(20)
    await wrapper.find('[data-cy="keypad-wizard-add-key"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.bd-keylearn-cell').length).toBe(21)
    await wrapper.find('[data-cy^="keypad-wizard-cell-remove-"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.bd-keylearn-cell').length).toBe(20)
    wrapper.unmount()
  })

  it('input.learn enlaza la tecla en la celda activa con auto-avance', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad' })
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('0/20')
    window.dispatchEvent(learnEvent(89))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('1/20')
    // Segunda tecla → segunda celda (auto-avance).
    window.dispatchEvent(learnEvent(90))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('2/20')
    // Saltar celda: ni mapea ni avanza el contador.
    await wrapper.find('[data-cy="keypad-wizard-skip"]').trigger('click')
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('2/20')
    // Guardar emite el mapa con el deviceId adoptado.
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    const saved = wrapper.emitted('saved')
    expect(saved).toBeTruthy()
    expect(saved![0][1]).toBe('kp-1')
    expect(Object.keys(saved![0][0] as any)).toHaveLength(2)
    wrapper.unmount()
  })

  it('la plantilla rellena 17 teclas y avisa', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad' })
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-template"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('17/20')
    expect(wrapper.find('[data-cy="keypad-wizard-notice"]').text()).toContain('keypad.templateFilled')
    wrapper.unmount()
  })

  it('re-grabar abre directo en la pantalla 2 con preselección del toast', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    // Compat: el antiguo paso 3 ahora es la pantalla 2.
    vm.show({ step: 3, deviceId: 'kp-1', deviceName: 'Numpad', map: {}, preselect: 89 })
    await flushPromises()
    // El mock de i18n devuelve claves: la preselección deja el aviso visible.
    expect(wrapper.find('[data-cy="keypad-wizard-notice"]').text()).toContain('keypad.preselected')
    // La preselección pide celda: el primer input.learn la enlaza al tocarla.
    await wrapper.find('[data-cy="keypad-wizard-cell-0"]').trigger('click')
    window.dispatchEvent(learnEvent(89))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('1/20')
    wrapper.unmount()
  })

  it('re-grabar abre directo en la pantalla 2 sin pasar por detectar', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: { '0x53': 0 } },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 3, deviceId: 'kp-1', deviceName: 'Numpad', map: { '0x53': 0 } })
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-grid"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('1/20')
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/input/detect/start'),
      expect.anything(),
    )
    wrapper.unmount()
  })

  it('input.learn con usage COMPLETO del helper (458841) bindea Numpad1', async () => {
    // El helper real envía 0x070059, no 89: antes se ignoraba (null → return)
    // y la grabación no detectaba nada aunque el daemon emitiera.
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad' })
    await flushPromises()
    window.dispatchEvent(learnEvent(458841))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('1/20')
    // Guardar emite el mapa con id corto (el PUT lo acepta: 1..1024).
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    const saved = wrapper.emitted('saved')
    expect(saved).toBeTruthy()
    expect(saved![0][0]).toEqual({ '0x59': 0 })
    wrapper.unmount()
  })

  it('si learn/start falla, no entra al grid y muestra learnError', async () => {
    // Fila huérfana sin hw: el daemon responde 400. Antes se avanzaba igual
    // a una pantalla muda (sin sesión no hay input.learn) que autoguardaba vacío.
    failLearnStart = true
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1, keyboard: kbExt })
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-next"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-step-1"].is-active').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-grid"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="keypad-wizard-notice"]').text()).toContain('keypad.learnError')
    expect(wrapper.emitted('error')).toBeTruthy()
    wrapper.unmount()
  })

  it('Guardar persiste con PUT inline y emite saved (claves 0x59 en mayúsculas)', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad' })
    await flushPromises()
    window.dispatchEvent(learnEvent(89))
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    // El wizard ya hizo el PUT (antes lo hacía el padre tras cerrarse).
    expect(lastPut.layout_map).toEqual({ '0x59': 0 })
    expect(wrapper.emitted('saved')).toBeTruthy()
    wrapper.unmount()
  })

  it('si el PUT falla, NO se cierra: error inline y lo bindeado se conserva', async () => {
    failPutLayout = true
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad' })
    await flushPromises()
    window.dispatchEvent(learnEvent(89))
    window.dispatchEvent(learnEvent(90))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('2/20')
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    // Sin `saved` ni cierre: sigue en la pantalla 2 con el mapa intacto.
    expect(wrapper.emitted('saved')).toBeFalsy()
    expect(wrapper.find('[data-cy="keypad-wizard-grid"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('2/20')
    expect(wrapper.find('[data-cy="keypad-wizard-notice"]').text()).toContain('HTTP 400')
    expect(wrapper.emitted('error')).toBeTruthy()
    wrapper.unmount()
  })

  it('Guardar con mapa vacío no hace PUT (no pisa el mapa bueno con vacío)', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad' })
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    expect(lastPut).toBeNull()
    expect(wrapper.emitted('saved')).toBeFalsy()
    wrapper.unmount()
  })

  it('primer bind cae en la celda 0 y el auto-next ilumina la 1 (no al revés)', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad' })
    await flushPromises()
    // Inicial: la 0 seleccionada y siguiente.
    expect(wrapper.find('[data-cy="keypad-wizard-cell-0"]').classes()).toContain('is-selected')
    window.dispatchEvent(learnEvent(89))
    await flushPromises()
    // La tecla queda en la 0…
    const cell0 = wrapper.find('[data-cy="keypad-wizard-cell-0"]')
    const cell1 = wrapper.find('[data-cy="keypad-wizard-cell-1"]')
    expect(cell0.classes()).toContain('is-mapped')
    expect(cell1.classes()).not.toContain('is-mapped')
    // …y el auto-next mueve la selección a la 1.
    expect(cell1.classes()).toContain('is-selected')
    expect(cell1.classes()).toContain('is-next')
    // Segunda tecla distinta → celda 1 (0 intacta).
    window.dispatchEvent(learnEvent(90))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-cell-0"]').classes()).toContain('is-mapped')
    expect(wrapper.find('[data-cy="keypad-wizard-cell-1"]').classes()).toContain('is-mapped')
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    expect(lastPut.layout_map).toEqual({ '0x59': 0, '0x5A': 1 })
    wrapper.unmount()
  })

  it('click-asignar del pending + learn de la misma tecla NO la mueve a la 1', async () => {
    // Flujo del toast "tecla sin asignar → asignar ahora": preselect 89,
    // click en la celda 0 (bindea el pending) y learn posterior de la misma
    // tecla. Antes el learn la movía de la 0 a la 1.
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 3, deviceId: 'kp-1', deviceName: 'Numpad', map: {}, preselect: 89 })
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-cell-0"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('1/20')
    window.dispatchEvent(learnEvent(89))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('1/20')
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    expect(lastPut.layout_map).toEqual({ '0x59': 0 })
    wrapper.unmount()
  })

  it('repetir la misma tecla en auto no la desplaza a la siguiente libre', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: {} },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad' })
    await flushPromises()
    window.dispatchEvent(learnEvent(89))
    await flushPromises()
    // Repetición (retrasmisión / doble flanco) de la misma tecla.
    window.dispatchEvent(learnEvent(89))
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    // Sigue en la 0, sin duplicar ni mover a la 1.
    expect(lastPut.layout_map).toEqual({ '0x59': 0 })
    wrapper.unmount()
  })

  it('re-grab explícito en auto sí mueve (tocar otra celda + misma tecla)', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: { '0x59': 0 } },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad', map: { '0x59': 0 } })
    await flushPromises()
    // La siguiente libre es la 1; el usuario toca explícitamente la 2.
    await wrapper.find('[data-cy="keypad-wizard-cell-2"]').trigger('click')
    await flushPromises()
    window.dispatchEvent(learnEvent(89))
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    expect(lastPut.layout_map).toEqual({ '0x59': 2 })
    wrapper.unmount()
  })

  it('click en celda MAPEADA la enfoca y permite re-grabar (sobrescribe su usage)', async () => {
    // Dos últimas pendientes: celdas 0 y 1 mapeadas, next libre = 2.
    // El usuario clica la 0 para re-grabarla con una tecla nueva.
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: { '0x59': 0, '0x5A': 1 } },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad', map: { '0x59': 0, '0x5A': 1 } })
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-cell-0"]').trigger('click')
    await flushPromises()
    // Enfoca: queda iluminada como objetivo…
    expect(wrapper.find('[data-cy="keypad-wizard-cell-0"]').classes()).toContain('is-selected')
    // …y la siguiente tecla cae en la 0 (no en la siguiente libre 2).
    window.dispatchEvent(learnEvent(90, 'learn-1'))
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    // La 0 queda con la tecla nueva (desaloja la anterior) y la 1 intacta.
    expect(lastPut.layout_map).toEqual({ '0x5A': 0 })
    wrapper.unmount()
  })

  it('click en celda mapeada + MISMA tecla: flash sin duplicar ni mover', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: { '0x59': 0, '0x5A': 1 } },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad', map: { '0x59': 0, '0x5A': 1 } })
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-cell-0"]').trigger('click')
    await flushPromises()
    window.dispatchEvent(learnEvent(89, 'learn-1'))
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    expect(lastPut.layout_map).toEqual({ '0x59': 0, '0x5A': 1 })
    wrapper.unmount()
  })

  it('sin click manual el auto-next sigue mandando (no regresión)', async () => {
    const wrapper = mount(KeyLearnWizard, {
      props: { ...baseProps, deviceId: 'kp-1', deviceName: 'Numpad', initialMap: { '0x59': 0, '0x5A': 1 } },
    })
    const vm = wrapper.vm as any
    vm.show({ step: 2, deviceId: 'kp-1', deviceName: 'Numpad', map: { '0x59': 0, '0x5A': 1 } })
    await flushPromises()
    // Sin tocar nada: la tecla nueva cae en la siguiente libre (2).
    window.dispatchEvent(learnEvent(91, 'learn-1'))
    await flushPromises()
    await wrapper.find('[data-cy="keypad-wizard-save"]').trigger('click')
    await flushPromises()
    expect(lastPut.layout_map).toEqual({ '0x59': 0, '0x5A': 1, '0x5B': 2 })
    wrapper.unmount()
  })
})
