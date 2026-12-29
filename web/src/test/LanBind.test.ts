import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  LAN_ENABLED_KEY,
  parseLanEnabledSetting,
  formatLanEnabledSetting,
  loadLanEnabled,
  saveLanEnabled,
  useLanBindSetting,
} from '../composables/useLanBind'

describe('useLanBind: parseo', () => {
  it('apagado por defecto (nunca abrir LAN sin opt-in)', () => {
    expect(parseLanEnabledSetting(null)).toBe(false)
    expect(parseLanEnabledSetting(undefined)).toBe(false)
    expect(parseLanEnabledSetting('')).toBe(false)
    expect(parseLanEnabledSetting('0')).toBe(false)
    expect(parseLanEnabledSetting('false')).toBe(false)
  })

  it('acepta 1/true/on', () => {
    expect(parseLanEnabledSetting('1')).toBe(true)
    expect(parseLanEnabledSetting('true')).toBe(true)
    expect(parseLanEnabledSetting('on')).toBe(true)
    expect(parseLanEnabledSetting(true)).toBe(true)
    expect(parseLanEnabledSetting(1)).toBe(true)
  })

  it('clave canónica', () => {
    expect(LAN_ENABLED_KEY).toBe('network.lan_enabled')
  })

  it('format produce "1"/"0"', () => {
    expect(formatLanEnabledSetting(true)).toBe('1')
    expect(formatLanEnabledSetting(false)).toBe('0')
  })
})

describe('useLanBind: fetch settings (mock)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  it('loadLanEnabled pide GET settings?key=network.lan_enabled', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ key: LAN_ENABLED_KEY, value: '1' }),
    })
    await expect(loadLanEnabled('http://localhost:3001/api/v1')).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      `http://localhost:3001/api/v1/settings?key=${LAN_ENABLED_KEY}`
    )
  })

  it('saveLanEnabled hace POST con key/value normalizados', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
    await saveLanEnabled('http://localhost:3001/api/v1', true)
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:3001/api/v1/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: LAN_ENABLED_KEY, value: '1' }),
    })
  })
})

describe('useLanBindSetting: fail-loud toggle state (no silent off)', () => {
  const api = () => 'http://localhost:3001/api/v1'

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  it('starts unknown (null), not off', () => {
    const s = useLanBindSetting(api)
    expect(s.enabled.value).toBeNull()
    expect(s.error.value).toBeNull()
    expect(s.loading.value).toBe(false)
  })

  it('refresh success adopts the daemon value', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ value: '1' }) })
    const s = useLanBindSetting(api)
    await s.refresh()
    expect(s.enabled.value).toBe(true)
    expect(s.error.value).toBeNull()
    expect(s.loading.value).toBe(false)
  })

  it('refresh failure keeps unknown + surfaces the error (never a lying off)', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>
    fetchMock.mockRejectedValueOnce(new Error('daemon down'))
    const s = useLanBindSetting(api)
    await s.refresh()
    expect(s.enabled.value).toBeNull()
    expect(s.error.value).toBe('daemon down')
    expect(s.loading.value).toBe(false)
  })

  it('setEnabled persists and adopts the new value', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
    const s = useLanBindSetting(api)
    await s.setEnabled(true)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3001/api/v1/settings',
      expect.objectContaining({
        body: JSON.stringify({ key: LAN_ENABLED_KEY, value: '1' }),
      }),
    )
    expect(s.enabled.value).toBe(true)
    expect(s.error.value).toBeNull()
  })

  it('setEnabled failure surfaces the error and leaves the value untouched', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ value: '0' }) })
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'boom' }) })
    const s = useLanBindSetting(api)
    await s.refresh()
    expect(s.enabled.value).toBe(false)
    await s.setEnabled(true)
    expect(s.error.value).toBe('boom')
    expect(s.enabled.value).toBe(false)
  })
})
