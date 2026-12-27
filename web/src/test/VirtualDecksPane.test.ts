import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import VirtualDecksPane from '../components/bundeck/VirtualDecksPane.vue'
import { isVirtualDeckDeviceId } from '../composables/useDevices'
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

const baseDef = (over: Record<string, any>): any => ({
  id: 'virtual-deck-aa241',
  deviceId: 'virtual-deck-aa241',
  name: 'Virtual Deck 1',
  kind: 'deck',
  model: 'mk2',
  virtualModel: 'keys',
  cols: 5,
  rows: 3,
  enabled: true,
  paused: false,
  opacityRest: 40,
  alwaysOnTop: true,
  scale: 'M',
  scaleFactor: 1,
  autostart: false,
  online: true,
  ...over,
})

let decks: any[] = []
let calls: Array<{ method: string; url: string; body: any }> = []
let testOnline = true

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const u = String(url)
  const method = init?.method ?? 'GET'
  let body: any = null
  try { body = JSON.parse(String((init as any)?.body ?? 'null')) } catch { body = null }
  calls.push({ method, url: u, body })
  const json = (payload: any, status = 200) => ({ ok: status < 400, status, json: async () => payload }) as any

  if (u.endsWith('/virtual-decks') && method === 'GET') return json(decks)
  if (u.endsWith('/virtual-decks') && method === 'POST') {
    const def = baseDef({
      id: `virtual-deck-new${decks.length}`,
      deviceId: `virtual-deck-new${decks.length}`,
      name: body?.name || `Virtual Deck ${decks.length + 1}`,
      model: body?.model === 'plus' ? 'plus' : 'mk2',
      virtualModel: body?.model === 'plus' ? 'plus' : 'keys',
      cols: body?.model === 'plus' ? 4 : 5,
      rows: body?.model === 'plus' ? 2 : 3,
      online: false,
    })
    decks = [...decks, def]
    return json(def, 201)
  }
  const one = u.match(/\/virtual-decks\/([^/]+)(\/(test|reset-position))?$/)
  if (one) {
    const id = decodeURIComponent(one[1])
    const row = decks.find((d) => d.id === id)
    if (!row) return json({ error: 'Virtual Deck not found' }, 404)
    if (one[3] === 'reset-position' && method === 'POST') {
      return json({ success: true, deviceId: id, resetRequestedAt: '2026-01-01T00:00:00.000Z' })
    }
    if (one[2] && method === 'POST') {
      if (row.paused) return json({ error: 'Virtual Deck pausado', code: 'VIRTUAL_DECK_PAUSED' }, 409)
      return json(testOnline
        ? { success: true, online: true, flashed: true }
        : { success: true, online: false, pending: true })
    }
    if (method === 'PUT') {
      const updated = { ...row, ...body, paused: body?.enabled !== undefined ? !body.enabled : row.paused }
      decks = decks.map((d) => (d.id === id ? updated : d))
      return json(updated)
    }
    if (method === 'DELETE') {
      decks = decks.filter((d) => d.id !== id)
      return json({ success: true, deviceId: id, releasedAssignments: [] })
    }
  }
  return json({}, 404)
})

const mountPane = () => mount(VirtualDecksPane, {
  props: { apiBase: 'http://localhost:3001/api/v1' },
})

beforeEach(() => {
  decks = [
    baseDef({}),
    baseDef({ id: 'virtual-deck-bb241', deviceId: 'virtual-deck-bb241', name: 'Pausado', virtualModel: 'plus', model: 'plus', cols: 4, rows: 2, enabled: false, paused: true, online: false }),
  ]
  calls = []
  testOnline = true
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('VirtualDecksPane (item 241)', () => {
  it('lists definitions with real state; paused row test disabled with reason', async () => {
    const w = mountPane()
    await flushPromises()
    expect(w.find('[data-cy="bd-virtual-deck-row-virtual-deck-aa241"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-virtual-deck-row-virtual-deck-bb241"]').exists()).toBe(true)
    const testBtn = w.find('[data-cy="bd-virtual-deck-test-virtual-deck-bb241"]')
    expect((testBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(testBtn.attributes('title')).toBeTruthy()
    w.unmount()
  })

  it('renders one settings block per deck even if the API repeats an id', async () => {
    decks = [
      baseDef({}),
      baseDef({}), // duplicate id: must collapse to a single block
      baseDef({ id: 'virtual-deck-bb241', deviceId: 'virtual-deck-bb241', name: 'Segundo' }),
    ]
    const w = mountPane()
    await flushPromises()
    expect(w.findAll('[data-cy="bd-virtual-deck-enabled-virtual-deck-aa241"]')).toHaveLength(1)
    expect(w.findAll('[data-cy^="bd-virtual-deck-row-"]')).toHaveLength(2)
    // Creating adds exactly one more block (no duplicated sections).
    await w.find('[data-cy="bd-virtual-deck-create-btn"]').trigger('click')
    await w.find('[data-cy="bd-virtual-deck-create-form"]').trigger('submit')
    await flushPromises()
    expect(w.findAll('[data-cy^="bd-virtual-deck-row-"]')).toHaveLength(3)
    w.unmount()
  })

  it('creates from the short form (name + model) and reloads the list', async () => {
    const w = mountPane()
    await flushPromises()
    await w.find('[data-cy="bd-virtual-deck-create-btn"]').trigger('click')
    await w.find('[data-cy="bd-virtual-deck-name-input"]').setValue('Deck Oficina')
    await w.find('[data-cy="bd-virtual-deck-model-select"]').setValue('plus')
    await w.find('[data-cy="bd-virtual-deck-create-form"]').trigger('submit')
    await flushPromises()
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/virtual-decks'))
    expect(post?.body).toEqual({ name: 'Deck Oficina', model: 'plus' })
    expect(w.find('[data-cy^="bd-virtual-deck-row-virtual-deck-new"]').exists()).toBe(true)
    w.unmount()
  })

  it('toggles and settings save via PUT (enabled, opacity range)', async () => {
    const w = mountPane()
    await flushPromises()
    const enabled = w.find('[data-cy="bd-virtual-deck-enabled-virtual-deck-aa241"]')
    await enabled.setValue(false)
    await flushPromises()
    const opacity = w.find('[data-cy="bd-virtual-deck-opacity-virtual-deck-aa241"]')
    await opacity.setValue(70)
    await opacity.trigger('change')
    await flushPromises()
    const puts = calls.filter((c) => c.method === 'PUT')
    expect(puts.some((c) => c.body?.enabled === false)).toBe(true)
    expect(puts.some((c) => c.body?.opacityRest === 70)).toBe(true)
    w.unmount()
  })

  it('renames inline via PUT {name}', async () => {
    const w = mountPane()
    await flushPromises()
    const input = w.find('[data-cy="bd-virtual-deck-rename-virtual-deck-aa241"]')
    await input.setValue('Renombrado')
    await input.trigger('change')
    await flushPromises()
    expect(calls.some((c) => c.method === 'PUT' && c.body?.name === 'Renombrado')).toBe(true)
    expect(w.text()).toContain('Renombrado')
    w.unmount()
  })

  it('Probar on a live deck posts to /test', async () => {
    const w = mountPane()
    await flushPromises()
    await w.find('[data-cy="bd-virtual-deck-test-virtual-deck-aa241"]').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/test'))).toBe(true)
    w.unmount()
  })

  it('reset position posts to /reset-position', async () => {
    const w = mountPane()
    await flushPromises()
    await w.find('[data-cy="bd-virtual-deck-reset-virtual-deck-aa241"]').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/reset-position'))).toBe(true)
    w.unmount()
  })

  it('delete requires the inline confirmation warning that pages are kept', async () => {
    const w = mountPane()
    await flushPromises()
    await w.find('[data-cy="bd-virtual-deck-delete-virtual-deck-aa241"]').trigger('click')
    expect(w.find('[data-cy="bd-virtual-deck-delete-confirm-virtual-deck-aa241"]').exists()).toBe(true)
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    await w.find('[data-cy="bd-virtual-deck-delete-yes-virtual-deck-aa241"]').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true)
    expect(w.find('[data-cy="bd-virtual-deck-row-virtual-deck-aa241"]').exists()).toBe(false)
    w.unmount()
  })

  it('isVirtualDeckDeviceId matches only the product namespace', () => {
    expect(isVirtualDeckDeviceId('virtual-deck-abc-123')).toBe(true)
    expect(isVirtualDeckDeviceId('virtual-plus-1')).toBe(false)
    expect(isVirtualDeckDeviceId('streamdeck-local')).toBe(false)
    expect(isVirtualDeckDeviceId(null)).toBe(false)
  })
})
