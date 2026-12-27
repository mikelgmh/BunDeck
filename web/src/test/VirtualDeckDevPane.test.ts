import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import VirtualDeckDevPane from '../components/bundeck/VirtualDeckDevPane.vue'
import esLocale from '../i18n/locales/es.json'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      const parts = String(key).split('.')
      let cur: unknown = esLocale
      for (const p of parts) cur = (cur as any)?.[p]
      let s = typeof cur === 'string' ? cur : String(key)
      if (params) for (const [k, v] of Object.entries(params)) s = s.replace(`{${k}}`, String(v))
      return s
    },
  }),
}))

const PLUS_STATE: any = {
  enabled: true,
  connected: true,
  deviceId: 'virtual-plus-1',
  modelId: 'plus',
  models: ['plus', 'plus-xl'],
  brightness: 100,
  grid: { cols: 4, rows: 2 },
  numEncoders: 4,
  strip: { windowWidth: 800, windowHeight: 100, segmentWidth: 200, segmentHeight: 100, numEncoders: 4 },
  keys: Array.from({ length: 8 }, (_, i) => ({ index: i, sig: `sig${i}`, color: null, len: 43200, width: 120, height: 120, format: 'rgb', writes: 1 })),
  segments: Array.from({ length: 4 }, (_, i) => ({ index: i, sig: `segsig${i}`, x: i * 200, y: 0, width: 200, height: 100, len: 60000, writes: 1 })),
  fullWindow: null,
  events: [
    { seq: 1, ts: 1, type: 'rotate', controlType: 'encoder', encoderIndex: 0, amount: 2 },
    { seq: 2, ts: 2, type: 'lcdShortPress', controlType: 'lcd-segment', position: { x: 250, y: 40 } },
  ],
  resolved: [
    { seq: 3, ts: 3, control: 'encoder', index: 0, trigger: 'cw', ticks: 2, deviceId: 'virtual-plus-1' },
  ],
}

let posts: Array<{ url: string; body: any }> = []
let paneState: any = PLUS_STATE

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const u = String(url)
  if ((init?.method ?? 'GET') === 'POST') {
    let body: any = null
    try { body = JSON.parse(String((init as any)?.body ?? 'null')) } catch { body = null }
    posts.push({ url: u, body })
    return { ok: true, status: 200, json: async () => ({ success: true, state: paneState }) } as any
  }
  if (u.includes('/keys/') || u.includes('/segments/')) {
    const isSeg = u.includes('/segments/')
    return {
      ok: true, status: 200,
      json: async () => isSeg
        ? { index: 0, sig: 'x', format: 'rgb', width: 200, height: 100, data: btoa(''), fullWindow: false }
        : { index: 0, sig: 'x', format: 'rgb', width: 120, height: 120, color: null, data: btoa('') },
    } as any
  }
  return { ok: true, status: 200, json: async () => paneState } as any
})

const mountPane = () => mount(VirtualDeckDevPane, {
  props: { apiBase: 'http://localhost:3001/api/v1' },
})

beforeEach(() => {
  posts = []
  paneState = PLUS_STATE
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  // jsdom does not implement 2d canvas: the panel degrades with no image (no breakage).
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null as any)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('VirtualDeckDevPane (simulador dev, item 234)', () => {
  it('con la feature activa: placa 4×2 pulsable, 4 diales, tira por zonas y deviceId visible', async () => {
    const w = mountPane()
    await flushPromises()
    expect(w.find('[data-cy="bd-virtual-deck-pane"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-virtual-deck-id"]').text()).toBe('virtual-plus-1')
    expect(w.findAll('[data-cy^="bd-virtual-deck-key-"]')).toHaveLength(8)
    const dialContainers = w.findAll('[data-cy^="bd-virtual-deck-dial-"]')
      .filter((n) => /^bd-virtual-deck-dial-\d+$/.test(n.attributes('data-cy') ?? ''))
    expect(dialContainers).toHaveLength(4)
    expect(w.findAll('[data-cy^="bd-virtual-deck-strip-seg-"]')).toHaveLength(4)
    // Live log: emitted + resolved (cw trigger with ticks).
    const logText = w.find('[data-cy="bd-virtual-deck-log"]').text()
    expect(logText).toContain('rotate')
    expect(logText).toContain('cw')
    expect(logText).toContain('ticks=2')
    w.unmount()
  })

  it('sin la feature (enabled:false) el panel no renderiza nada', async () => {
    paneState = { ...PLUS_STATE, enabled: false, connected: false, deviceId: null }
    const w = mountPane()
    await flushPromises()
    expect(w.find('[data-cy="bd-virtual-deck-pane"]').exists()).toBe(false)
    w.unmount()
  })

  it('pulsar una tecla inyecta buttonDown/buttonUp; +1 de un dial inyecta rotate +1; el centro inyecta encoderDown', async () => {
    const w = mountPane()
    await flushPromises()
    await w.find('[data-cy="bd-virtual-deck-key-3"]').trigger('pointerdown')
    await flushPromises()
    await w.find('[data-cy="bd-virtual-deck-key-3"]').trigger('pointerup')
    await flushPromises()
    await w.find('[data-cy="bd-virtual-deck-dial-1-p1"]').trigger('click')
    await flushPromises()
    await w.find('[data-cy="bd-virtual-deck-dial-2-push"]').trigger('pointerdown')
    await flushPromises()
    const injected = posts.filter((p) => p.url.includes('/inject')).map((p) => p.body.event)
    expect(injected).toContainEqual({ type: 'buttonDown', index: 3 })
    expect(injected).toContainEqual({ type: 'buttonUp', index: 3 })
    expect(injected).toContainEqual({ type: 'rotate', encoderIndex: 1, amount: 1 })
    expect(injected).toContainEqual({ type: 'encoderDown', encoderIndex: 2 })
    w.unmount()
  })

  it('rueda hacia arriba sobre un dial = rotate horario (+1 por cada 100 uds. acumuladas)', async () => {
    const w = mountPane()
    await flushPromises()
    const dial = w.find('[data-cy="bd-virtual-deck-dial-0"]')
    await dial.trigger('wheel', { deltaY: -100 })
    await flushPromises()
    const injected = posts.filter((p) => p.url.includes('/inject')).map((p) => p.body.event)
    expect(injected).toContainEqual({ type: 'rotate', encoderIndex: 0, amount: 1 })
    w.unmount()
  })

  it('toque corto en la tira inyecta lcdShortPress con posición de ventana', async () => {
    const w = mountPane()
    await flushPromises()
    const seg = w.find('[data-cy="bd-virtual-deck-strip-seg-1"]')
    // jsdom: getBoundingClientRect at zero → position at the segment start (200,50).
    await seg.trigger('pointerdown')
    await seg.trigger('pointerup')
    await flushPromises()
    const injected = posts.filter((p) => p.url.includes('/inject')).map((p) => p.body.event)
    expect(injected).toContainEqual({ type: 'lcdShortPress', x: 200, y: 50 })
    w.unmount()
  })

  it('selector de modelo +XL recarga la conexión con el modelo elegido', async () => {
    const w = mountPane()
    await flushPromises()
    const sel = w.find('[data-cy="bd-virtual-deck-model"]')
    await sel.setValue('plus-xl')
    await flushPromises()
    const conn = posts.find((p) => p.url.includes('/connect'))
    expect(conn?.body).toEqual({ modelId: 'plus-xl' })
    w.unmount()
  })
})
