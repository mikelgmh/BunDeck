import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import KeypadsPane from '../components/bundeck/KeypadsPane.vue'
import KeyLearnWizard from '../components/bundeck/KeyLearnWizard.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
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

const kp1: any = {
  id: 'kp1',
  name: 'Mi pad',
  kind: 'keypad',
  cols: 4,
  rows: 5,
  capture_mode: 'exclusive',
  swallow: true,
  layout_map: { '0x53': 0 },
  // Vinculado a OTRO aparato (no a kbExt): la fila linked coexiste con
  // el grupo libre de kbExt. Sin enlace HW la fila sería huérfana
  // (post-unlink) y no debe mostrarse como Linked.
  hw_vid: 0x1111,
  hw_pid: 0x2222,
  hw_serial: null,
  hw_path: null,
}

let mockSdList = [{ path: 'sd-path-1', model: 'MK.2', cols: 5, rows: 3 }]
let mockPermissions: Record<string, string> = {}
let mockLogicalDevices: any[] | null = null

let mockKeyboards: any[] = []

const fetchMock = vi.fn(async (url: string, init?: any) => {
  const u = String(url)
  if (u.includes('/input/keyboards')) {
    return { ok: true, status: 200, json: async () => ({ keyboards: mockKeyboards, helper: { alive: true, version: '1', caps: [] }, permissions: mockPermissions }) } as any
  }
  if (u.includes('/input/detect/start')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'detect-1' }) } as any
  }
  if (u.includes('/input/detect/stop')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, stopped: true }) } as any
  }
  if (u.includes('/input/learn/start')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'learn-1' }) } as any
  }
  if (u.includes('/input/learn/stop')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, stopped: true }) } as any
  }
  if (u.includes('/input/status')) {
    return { ok: true, status: 200, json: async () => ({ permissions: mockPermissions }) } as any
  }
  if (u.includes('/devices/streamdeck/status')) {
    return { ok: true, status: 200, json: async () => ({ isConnected: true, connectedDevice: 'sd-path-1' }) } as any
  }
  if (u.includes('/devices/streamdeck') && !(init?.method && init.method !== 'GET')) {
    return { ok: true, status: 200, json: async () => mockSdList } as any
  }
  if (u.endsWith('/devices')) {
    return { ok: true, status: 200, json: async () => mockLogicalDevices ?? ({ id: 'kp-1', name: 'Pad' }) } as any
  }
  return { ok: true, status: 200, json: async () => ({}) } as any
})

beforeEach(() => {
  mockKeyboards = [kbExt]
  mockSdList = [{ path: 'sd-path-1', model: 'MK.2', cols: 5, rows: 3 }]
  mockPermissions = {}
  mockLogicalDevices = null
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

describe('KeypadsPane: lista unificada sin dos estilos', () => {
  it('héroe sin badge + CTA primario BLANCO (bd-pri, no índigo)', async () => {
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-badge"]').exists()).toBe(false)
    const cta = wrapper.find('[data-cy="keypad-start-wizard"]')
    expect(cta.exists()).toBe(true)
    expect(cta.classes()).toContain('bd-pri')
    wrapper.unmount()
  })

  it('una sola lista: deck físico + keypad vinculado + detectado, mismo sistema de filas', async () => {
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [kp1] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    // UNA sola lista para todo.
    expect(wrapper.findAll('[data-cy="keypad-list"]')).toHaveLength(1)
    // Deck físico como fila con su rueda de ajustes.
    expect(wrapper.find('[data-cy="bd-device-row-sd-0"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-settings-sd-0"]').exists()).toBe(true)
    // Keypad vinculado como fila con su rueda (los ajustes viven en el diálogo).
    expect(wrapper.find('[data-cy="bd-device-row-kp1"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-settings-kp1"]').exists()).toBe(true)
    // Sin tarjetas separadas ni controles inline duplicados.
    expect(wrapper.find('[data-cy="keypad-card-kp1"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="keypad-capture-kp1"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="keypad-swallow-kp1"]').exists()).toBe(false)
    // Sin "Usar como BunDeck": la fila detectada abre el wizard (paso 1).
    expect(wrapper.find('[data-cy="keypad-use-ext:1"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="keypad-kb-ext:1"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-refresh"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-unassigned-toggle"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('la fila detectada abre el wizard en paso 1 con ese dispositivo preseleccionado', async () => {    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [] },
    })
    await flushPromises()
    await flushPromises()
    const row = wrapper.find('[data-cy="keypad-kb-ext:1"]')
    expect(row.exists()).toBe(true)
    await row.trigger('click')
    await flushPromises()
    // Preselección: el paso 1 muestra el dispositivo fijado y avanza al 2.
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-step-2"].is-active').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-locked"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-locked"]').text()).toContain('Numpad externo')
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/input/detect/start'),
      expect.anything(),
    )
    wrapper.unmount()
  })

  it('dos interfaces del mismo aparato = UNA fila con pill de interfaces; adopta igual', async () => {
    mockKeyboards = [
      { ...kbExt, id: 'razer-mi0', name: 'Razer Numpad', vid: '1532', pid: '024e', serial: 'RS1', path: 'p0' },
      { ...kbExt, id: 'razer-mi1', name: 'Razer Numpad', vid: '1532', pid: '024e', serial: 'RS1', path: 'p1' },
    ]
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    // UNA sola fila (representante), sin duplicados.
    expect(wrapper.find('[data-cy="keypad-kb-razer-mi0"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-kb-razer-mi1"]').exists()).toBe(false)
    // Pill de interfaces (el mock de i18n devuelve la clave sin interpolar).
    expect(wrapper.find('[data-cy="keypad-ifaces-razer-mi0"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-cy^="keypad-kb-"]')).toHaveLength(1)
    wrapper.unmount()
  })

  it('re-grabar una fila huérfana avisa en vez de abrir un paso 3 muerto', async () => {
    const orphan: any = {
      id: 'keypad-huerfana',
      name: 'Teclado HID (1532:024e)',
      kind: 'keypad',
      cols: 4,
      rows: 5,
      hw_vid: null,
      hw_pid: null,
      hw_serial: null,
      hw_path: null,
    }
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [orphan] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openById('keypad-huerfana')
    await flushPromises()
    const notes = (wrapper.emitted('notify') ?? []).map((n) => String(n[0]))
    expect(notes.some((m) => m.includes('keypad.noBinding'))).toBe(true)
    wrapper.unmount()
  })
})

describe('KeypadsPane: icono ratón/teclado por fila', () => {
  const g203 = {
    id: 'g203:1', vid: 0x046d, pid: 0xc092, serial: null,
    name: 'G203 LIGHTSYNC Gaming Mouse',
    parentName: 'G203 LIGHTSYNC',
    path: 'p-g203', transport: 'usb', usages: [],
    mi: 1, hasMouseSibling: true,
  }
  const razer = {
    id: 'razer:1', vid: 0x1532, pid: 0x024e, serial: null,
    name: 'Razer BlackWidow',
    parentName: 'Razer BlackWidow',
    path: 'p-razer', transport: 'usb', usages: [],
    mi: 0, hasMouseSibling: false,
  }

  it('icono de ratón para el G203 y de teclado para el Razer (misma heurística)', async () => {
    mockKeyboards = [g203, razer]
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-ico-mouse-g203:1"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-ico-kb-g203:1"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="keypad-ico-kb-razer:1"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-ico-mouse-razer:1"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('sin parentName ni MI: icono de teclado por defecto', async () => {
    mockKeyboards = [{ ...kbExt, parentName: null, mi: null, hasMouseSibling: false }]
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-ico-kb-ext:1"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('KeypadsPane: fila deck sin estado duplicado + fila vinculada con nombre vivo', () => {
  it('la fila del deck muestra la pill pero no repite el texto de estado', async () => {
    mockKeyboards = []
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    const row = wrapper.find('[data-cy="bd-device-row-sd-0"]')
    expect(row.exists()).toBe(true)
    expect(row.find('.bd-kp-tag--ok').exists()).toBe(true)
    // Sin segunda línea de estado (el "Connected" duplicado).
    expect(row.find('.bd-kp-row__sub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('la fila vinculada con fallback muestra el nombre vivo del helper', async () => {
    const kpLinked: any = {
      id: 'kp1', name: 'Teclado HID (1532:024e)', kind: 'keypad',
      cols: 4, rows: 5, hw_vid: 0x1532, hw_pid: 0x024e, hw_serial: null,
    }
    mockKeyboards = [{
      id: 'razer:1', vid: 0x1532, pid: 0x024e, serial: null,
      name: 'Razer BlackWidow', parentName: 'Dispositivo de entrada USB',
      path: 'p', transport: 'usb', usages: [],
      mi: 0, hasMouseSibling: true,
    }]
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [kpLinked] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    const row = wrapper.find('[data-cy="bd-device-row-kp1"]')
    expect(row.exists()).toBe(true)
    expect(row.text()).toContain('Razer BlackWidow')
    expect(row.text()).not.toContain('Teclado HID (1532:024e)')
    // Y no aparece como detectada (ya vinculada).
    expect(wrapper.find('[data-cy="keypad-kb-razer:1"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('la fila vinculada con nombre propio conserva su nombre', async () => {
    const kpLinked: any = {
      id: 'kp1', name: 'Mi pad', kind: 'keypad',
      cols: 4, rows: 5, hw_vid: 0x1532, hw_pid: 0x024e, hw_serial: null,
    }
    mockKeyboards = [{
      id: 'razer:1', vid: 0x1532, pid: 0x024e, serial: null,
      name: 'Razer BlackWidow', parentName: 'Dispositivo de entrada USB',
      path: 'p', transport: 'usb', usages: [],
      mi: 0, hasMouseSibling: true,
    }]
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [kpLinked] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-device-row-kp1"]').text()).toContain('Mi pad')
    wrapper.unmount()
  })

  it('huérfana tras unlink no duplica: sin fila Linked y el grupo sale libre UNA vez', async () => {
    // Réplica del caso Razer: fila con hw_* nulos (PUT unlink) + grupo vivo.
    const orphan: any = {
      id: 'kp-orph', name: 'Teclado HID (1532:024e)', kind: 'keypad',
      cols: 4, rows: 5, hw_vid: null, hw_pid: null, hw_serial: null, hw_path: null,
    }
    mockKeyboards = [
      {
        id: 'razer:mi0', vid: 0x1532, pid: 0x024e, serial: null,
        name: 'Razer BlackWidow', parentName: 'Dispositivo de entrada USB',
        path: 'p0', transport: 'usb', usages: [],
        mi: 0, hasMouseSibling: true,
      },
      {
        id: 'razer:mi1', vid: 0x1532, pid: 0x024e, serial: null,
        name: 'Razer BlackWidow', parentName: 'Dispositivo de entrada USB',
        path: 'p1', transport: 'usb', usages: [],
        mi: 1, hasMouseSibling: true,
      },
    ]
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [orphan] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    // Sin fila Linked fantasma…
    expect(wrapper.find('[data-cy="bd-device-row-kp-orph"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Teclado HID (1532:024e)')
    // …y el grupo físico como UNA fila libre (no dos).
    expect(wrapper.find('[data-cy="keypad-kb-razer:mi0"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-kb-razer:mi1"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-cy^="keypad-kb-"]')).toHaveLength(1)
    wrapper.unmount()
  })

  it('vinculada desenchufada sale como Desconectada (no siempre Conectada)', async () => {
    const kpLinked: any = {
      id: 'kp1', name: 'Mi pad', kind: 'keypad',
      cols: 4, rows: 5, hw_vid: 0x1111, hw_pid: 0x2222, hw_serial: null, hw_path: null,
    }
    mockKeyboards = []
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [kpLinked] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    const row = wrapper.find('[data-cy="bd-device-row-kp1"]')
    expect(row.exists()).toBe(true)
    expect(row.find('.bd-kp-tag--ok').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('KeyLearnWizard: paso 1 contra el backend real + iconos', () => {
  const baseProps = {
    apiBase: 'http://localhost:3001/api/v1',
    deviceId: '',
    deviceName: '',
    cols: 4,
    rows: 5,
    initialMap: {},
  }
  const g203 = {
    id: 'g203:1', vid: 0x046d, pid: 0xc092, serial: null,
    name: 'G203 LIGHTSYNC Gaming Mouse', parentName: 'G203 LIGHTSYNC',
    path: 'p', transport: 'usb', usages: [],
    mi: 1, hasMouseSibling: true,
  }

  it('la lista manual muestra icono de ratón/teclado', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [g203, kbExt] } })
    const vm = wrapper.vm as any
    void vm.show({ step: 1 })
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-manual-ico-mouse-g203:1"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-manual-ico-kb-ext:1"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('detect/start real y avance con el primer input.key (sin simulación)', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt] } })
    const vm = wrapper.vm as any
    void vm.show({ step: 1 })
    await flushPromises()
    // Sesión real contra el backend (no simulada).
    const detectCalls = fetchMock.mock.calls.filter(([u, init]: any[]) =>
      String(u).includes('/input/detect/start') && init?.method === 'POST')
    expect(detectCalls.length).toBeGreaterThanOrEqual(1)
    expect(wrapper.find('[data-cy="keypad-wizard-step-1"].is-active').exists()).toBe(true)
    // Llega la tecla física por WS: fija el dispositivo y avanza al paso 2.
    window.dispatchEvent(new CustomEvent('bundeck:input-key', {
      detail: { dev: 'ext:1', usage: 4, code: 'a', down: true },
    }))
    await new Promise((r) => setTimeout(r, 600))
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-step-2"].is-active').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-locked"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-locked"]').text()).toContain('Numpad externo')
    wrapper.unmount()
  })
})

describe('KeyLearnWizard: primarios blancos + flujo de pasos', () => {
  const baseProps = {
    apiBase: 'http://localhost:3001/api/v1',
    deviceId: '',
    deviceName: '',
    cols: 4,
    rows: 5,
    initialMap: {},
  }

  it('Continuar y Guardar son bd-pri (blancos, no índigo)', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1, keyboard: kbExt })
    await flushPromises()
    const next = wrapper.find('[data-cy="keypad-wizard-next"]')
    expect(next.exists()).toBe(true)
    expect(next.classes()).toContain('bd-pri')
    await next.trigger('click')
    await flushPromises()
    const save = wrapper.find('[data-cy="keypad-wizard-save"]')
    expect(save.exists()).toBe(true)
    expect(save.classes()).toContain('bd-pri')
    expect(wrapper.find('[data-cy="keypad-wizard-count"]').text()).toBe('0/20')
    wrapper.unmount()
  })

  it('stepper de 2 pasos con data-cy y paso activo', async () => {
    const wrapper = mount(KeyLearnWizard, { props: { ...baseProps, keyboards: [kbExt] } })
    const vm = wrapper.vm as any
    vm.show({ step: 1 })
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-wizard-step-1"]').classes()).toContain('is-active')
    expect(wrapper.find('[data-cy="keypad-wizard-step-2"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-wizard-step-3"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="keypad-wizard-detect"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('KeypadsPane: sin chip input-monitoring ni párrafo permHelp', () => {
  it('oculta el chip input-monitoring y el párrafo de ayuda; otros permisos y Actualizar quedan', async () => {
    mockPermissions = { 'input-monitoring': 'unknown', 'evdev-open': 'denied' }
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [] },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="keypad-perm-input-monitoring"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('input-monitoring')
    expect(wrapper.find('[data-cy="keypad-perm-evdev-open"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="keypad-perm-help"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('keypad.permHelp')
    expect(wrapper.find('[data-cy="keypad-refresh"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('KeypadsPane: dispositivos fantasma nunca conectados', () => {
  const seedDeck: any = {
    id: 'streamdeck-local', name: 'Stream Deck', kind: 'deck',
    model: null, cols: null, rows: null, hw_path: null, online: false,
  }
  const previouslyConnectedDeck: any = {
    ...seedDeck, model: 'mk2', cols: 5, rows: 3, hw_path: '/dev/hidraw9',
  }
  const mountPane = async (devices: any[]) => {
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices },
      global: {
        stubs: {
          KeyLearnWizard: { template: '<div />' },
          DeviceSettingsDialog: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    await flushPromises()
    return wrapper
  }

  it('registro semilla sin conexión previa: oculto aunque llegue por props y por GET /devices', async () => {
    mockKeyboards = []
    mockSdList = []
    mockLogicalDevices = [seedDeck]
    const wrapper = await mountPane([seedDeck])
    expect(wrapper.find('[data-cy="bd-device-row-streamdeck-local"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-cy^="bd-device-row-"]')).toHaveLength(0)
    expect(wrapper.find('[data-cy="keypad-empty"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('registro con conexión previa ahora desconectado: visible una sola vez como Sin conexión', async () => {
    mockKeyboards = []
    mockSdList = []
    mockLogicalDevices = [previouslyConnectedDeck]
    const wrapper = await mountPane([previouslyConnectedDeck])
    const rows = wrapper.findAll('[data-cy="bd-device-row-streamdeck-local"]')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('bd.deviceDisconnected')
    expect(wrapper.findAll('[data-cy^="bd-device-row-"]')).toHaveLength(1)
    wrapper.unmount()
  })

  it('enumeración viva + fila lógica semilla del mismo deck: una sola fila (sin duplicado)', async () => {
    mockKeyboards = []
    mockSdList = [{ path: 'sd-path-1', model: 'MK.2', cols: 5, rows: 3 }]
    mockLogicalDevices = [seedDeck]
    const wrapper = await mountPane([seedDeck])
    expect(wrapper.findAll('[data-cy^="bd-device-row-"]')).toHaveLength(1)
    expect(wrapper.find('[data-cy="bd-device-row-streamdeck-local"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-device-row-sd-0"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
