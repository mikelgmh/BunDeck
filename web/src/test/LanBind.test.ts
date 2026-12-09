import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  LAN_ENABLED_KEY,
  parseLanEnabledSetting,
  formatLanEnabledSetting,
  loadLanEnabled,
  saveLanEnabled,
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
