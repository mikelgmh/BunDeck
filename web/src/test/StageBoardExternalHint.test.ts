import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import StageBoard from '../components/bundeck/StageBoard.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

vi.mock('../composables/useKeyShare', () => ({
  assetUrl: () => '',
  isAssetRef: () => false,
}))

const gridPage = { id: 'g1', profile_id: 'p', name: 'Inicio', order_idx: 0, is_folder: 0, data: {} }
const mobile = { id: 'm1', name: 'Móvil', kind: 'phone', model: null, cols: null, rows: null, hw_path: null, online: true, source: 'browser' }

const baseProps = {
  gridCols: 5,
  gridRows: 3,
  selectedButton: null,
  executingButtons: [],
  buttonConfig: {},
  getButton: () => undefined,
  allButtons: [],
  getButtonData: () => null,
  mode: 'edit',
  labelMode: 'a',
  currentPages: [gridPage],
  currentPage: gridPage,
  navTrail: [],
  profileName: 'Principal',
  busy: false,
  apiBase: 'http://127.0.0.1:3001/api/v1',
} as any

const kbG203 = {
  id: 'hid-g203',
  vid: '046d',
  pid: 'c092',
  serial: null,
  name: 'G203',
  path: '\\\\?\\hid#vid_046d&pid_c092&mi_01#handle:1',
  transport: 'usb',
  usages: [],
  parentName: null,
  mi: 1,
  hasMouseSibling: true,
}

const flush = () => new Promise((r) => setTimeout(r, 20))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('StageBoard: aviso de externos pendientes en Devices', () => {
  it('muestra el aviso y navega a Hardware cuando hay un grupo libre', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ keyboards: [kbG203] }) })) as any)
    const wrapper = mount(StageBoard, { props: { ...baseProps, devices: [mobile], assignments: {} } })
    await flush()
    await wrapper.find('[data-cy=bd-devices-btn]').trigger('click')
    expect(wrapper.find('[data-cy=bd-devices-external-hint]').exists()).toBe(true)
    await wrapper.find('[data-cy=bd-devices-add-external]').trigger('click')
    // Reutiliza la misma navegación que "Gestionar" (Settings > Hardware).
    expect(wrapper.emitted('manage-devices')).toBeTruthy()
    wrapper.unmount()
  })

  it('no muestra la sección cuando el grupo ya está vinculado', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ keyboards: [kbG203] }) })) as any)
    const keypad = {
      id: 'k1', name: 'Numpad', kind: 'keypad', cols: 4, rows: 5,
      hw_vid: '046d', hw_pid: 'c092', hw_serial: null, hw_path: null, online: true, source: 'hardware',
    }
    const wrapper = mount(StageBoard, { props: { ...baseProps, devices: [mobile, keypad], assignments: {} } })
    await flush()
    await wrapper.find('[data-cy=bd-devices-btn]').trigger('click')
    expect(wrapper.find('[data-cy=bd-devices-external-hint]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('sin helper no muestra la sección', async () => {
    const wrapper = mount(StageBoard, { props: { ...baseProps, apiBase: undefined, devices: [mobile], assignments: {} } })
    await flush()
    await wrapper.find('[data-cy=bd-devices-btn]').trigger('click')
    expect(wrapper.find('[data-cy=bd-devices-external-hint]').exists()).toBe(false)
    wrapper.unmount()
  })
})
