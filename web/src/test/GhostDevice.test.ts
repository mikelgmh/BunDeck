import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import DeviceSettingsDialog from '../components/bundeck/DeviceSettingsDialog.vue'
import KeypadsPane from '../components/bundeck/KeypadsPane.vue'
import { useDevices } from '../composables/useDevices'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const displayState = { brightness: 80, dimAfterSec: 300, idleMinutes: 15, idleAction: 'dim' }

let mockKeyboards: any[] = []
let mockDevices: any[] = []

const fetchMock = vi.fn(async (url: string, init?: any) => {
  const u = String(url)
  if (u.includes('/input/keyboards')) {
    return { ok: true, status: 200, json: async () => ({ keyboards: mockKeyboards, helper: { alive: true, version: '1', caps: [] }, permissions: {} }) } as any
  }
  if (u.includes('/input/detect/start')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'd1' }) } as any
  }
  if (u.includes('/input/detect/stop')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, stopped: true }) } as any
  }
  if (u.includes('/input/learn/start')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'l1' }) } as any
  }
  if (u.includes('/input/learn/stop')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, stopped: true }) } as any
  }
  if (u.includes('/input/status')) {
    return { ok: true, status: 200, json: async () => ({ permissions: {} }) } as any
  }
  if (u.includes('/devices/streamdeck/status')) {
    return { ok: true, status: 200, json: async () => ({ isConnected: false, connectedDevice: '' }) } as any
  }
  if (u.includes('/devices/streamdeck/display')) {
    return { ok: true, status: 200, json: async () => ({ ...displayState }) } as any
  }
  if (u.includes('/devices/streamdeck') && !(init?.method && init.method !== 'GET')) {
    return { ok: true, status: 200, json: async () => [] } as any
  }
  if (u.endsWith('/devices')) {
    return { ok: true, status: 200, json: async () => mockDevices } as any
  }
  return { ok: true, status: 200, json: async () => ({}) } as any
})

beforeEach(() => {
  mockKeyboards = []
  mockDevices = []
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  if (typeof HTMLDialogElement !== 'undefined') {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function (this: any) { this.open = true } as any
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function (this: any) { this.open = false } as any
    }
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Ghost device: DeviceSettingsDialog presence badge', () => {
  const kp = (patch?: any) => ({
    kind: 'keypad', id: 'kp1', name: 'Razer', cols: 4, rows: 5,
    capture_mode: 'exclusive', swallow: true, layout_map: {},
    ...patch,
  })

  it('bound + online renders Connected badge next to Linked', async () => {
    const wrapper = mount(DeviceSettingsDialog, { props: { apiBase: 'http://localhost:3001/api/v1' } })
    ;(wrapper.vm as any).show({ ...kp(), online: true, connected: true } as any)
    await flushPromises()
    const badge = wrapper.find('[data-cy="bd-device-keypad-presence"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toBe('bd.deviceConnected')
    expect(badge.classes()).toContain('bd-kp-tag--ok')
    expect(wrapper.text()).toContain('bd.deviceLinked')
    wrapper.unmount()
  })

  it('bound but unplugged renders Disconnected badge', async () => {
    const wrapper = mount(DeviceSettingsDialog, { props: { apiBase: 'http://localhost:3001/api/v1' } })
    // Logical row from GET /devices carries online:false when unplugged.
    ;(wrapper.vm as any).show({ ...kp(), online: false } as any)
    await flushPromises()
    const badge = wrapper.find('[data-cy="bd-device-keypad-presence"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toBe('bd.deviceDisconnected')
    expect(badge.classes()).not.toContain('bd-kp-tag--ok')
    wrapper.unmount()
  })
})

describe('Ghost device: KeypadsPane unplugged + orphan behavior', () => {
  it('unplugged bound row renders Disconnected (no Connected pill)', async () => {
    const kpLinked: any = {
      id: 'kp1', name: 'Razer', kind: 'keypad', cols: 4, rows: 5,
      hw_vid: 0x1532, hw_pid: 0x024e, hw_serial: null, hw_path: null,
    }
    mockKeyboards = []
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [kpLinked] },
      global: { stubs: { KeyLearnWizard: { template: '<div />' }, DeviceSettingsDialog: { template: '<div />' } } },
    })
    await flushPromises()
    await flushPromises()
    const row = wrapper.find('[data-cy="bd-device-row-kp1"]')
    expect(row.exists()).toBe(true)
    expect(row.text()).toContain('bd.deviceDisconnected')
    expect(row.find('.bd-kp-tag--ok').exists()).toBe(false)
    wrapper.unmount()
  })

  it('unlink orphan never renders a Linked row; the live group renders once', async () => {
    const orphan: any = {
      id: 'kp-orph', name: 'Old pad', kind: 'keypad', cols: 4, rows: 5,
      hw_vid: null, hw_pid: null, hw_serial: null, hw_path: null,
    }
    mockKeyboards = [
      { id: 'razer:mi0', vid: 0x1532, pid: 0x024e, serial: null, name: 'Razer BlackWidow', path: 'p0', transport: 'usb', usages: [], mi: 0, hasMouseSibling: false },
      { id: 'razer:mi1', vid: 0x1532, pid: 0x024e, serial: null, name: 'Razer BlackWidow', path: 'p1', transport: 'usb', usages: [], mi: 1, hasMouseSibling: false },
    ]
    const wrapper = mount(KeypadsPane, {
      props: { apiBase: 'http://localhost:3001/api/v1', devices: [orphan] },
      global: { stubs: { KeyLearnWizard: { template: '<div />' }, DeviceSettingsDialog: { template: '<div />' } } },
    })
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-device-row-kp-orph"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-cy^="keypad-kb-"]')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('Ghost device: undo restores locked screens', () => {
  it('restoreDevice re-creates device, locked page, buttons, then assignments', async () => {
    const calls: Array<{ url: string; init?: any }> = []
    const localFetch = vi.fn(async (url: string, init?: any) => {
      calls.push({ url: String(url), init })
      return { ok: true, status: 200, json: async () => ({}) } as any
    })
    vi.stubGlobal('fetch', localFetch)
    const store = useDevices(() => 'http://localhost:3001/api/v1')
    await store.restoreDevice({
      device: { id: 'kp1', name: 'Razer', kind: 'keypad', model: null, cols: 4, rows: 5, hw_path: null } as any,
      assignments: [{ profileId: 'prof1', pageId: 'page-locked' }],
      lockedPages: [{
        page: {
          id: 'page-locked', profile_id: 'prof1', name: 'Screen', order_idx: 0,
          is_folder: 0, parent_id: null, grid_cols: 4, grid_rows: 5,
          data: { layoutMode: 'gridstack', lockedByDevice: 'kp1' },
        },
        buttons: [
          { id: 'btn-12', position: 12, data: { actions: [{ type: 'local.toast' }] } },
          { id: 'w-1', position: 0, data: {}, widget_type: 'action_button', x: 0, y: 0, w: 1, h: 1 },
        ],
      }],
    })
    const posts = calls.filter((c) => (c.init as any)?.method === 'POST')
    const byUrl = (suffix: string) => posts.filter((c) => c.url.endsWith(suffix))
    expect(byUrl('/devices')).toHaveLength(1)
    expect(String(byUrl('/devices')[0].init.body)).toContain('kp1')
    expect(byUrl('/pages')).toHaveLength(1)
    expect(String(byUrl('/pages')[0].init.body)).toContain('page-locked')
    expect(byUrl('/buttons')).toHaveLength(2)
    // Order: device, then locked page, then buttons, then assignments (PUT).
    const order = calls.map((c) => `${c.init?.method ?? 'GET'} ${c.url.split('/api/v1')[1]}`)
    expect(order).toEqual([
      'POST /devices',
      'POST /pages',
      'POST /buttons',
      'POST /buttons',
      'PUT /profiles/prof1/assignments',
      'GET /devices',
    ])
    // Widget button keeps its geometry on the widget path.
    const widgetBody = String(byUrl('/buttons')[1].init.body)
    expect(widgetBody).toContain('action_button')
    vi.unstubAllGlobals()
  })

  it('restoreDevice without lockedPages keeps the old device+assignments flow', async () => {
    const calls: Array<{ url: string; init?: any }> = []
    const localFetch = vi.fn(async (url: string, init?: any) => {
      calls.push({ url: String(url), init })
      return { ok: true, status: 200, json: async () => ({}) } as any
    })
    vi.stubGlobal('fetch', localFetch)
    const store = useDevices(() => 'http://localhost:3001/api/v1')
    await store.restoreDevice({
      device: { id: 'br1', name: 'Browser', kind: 'browser', model: null, cols: null, rows: null, hw_path: null } as any,
      assignments: [{ profileId: 'prof1', pageId: 'p1' }],
    })
    const urls = calls.map((c) => `${c.init?.method ?? 'GET'} ${c.url.split('/api/v1')[1]}`)
    expect(urls).toEqual(['POST /devices', 'PUT /profiles/prof1/assignments', 'GET /devices'])
    vi.unstubAllGlobals()
  })
})
