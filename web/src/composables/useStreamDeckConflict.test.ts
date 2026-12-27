import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  shouldShowConflictDialog,
  shouldShowHidBusyNotice,
  conflictKind,
  requestReconnectDevice,
} from './useStreamDeckConflict'

describe('useStreamDeckConflict', () => {
  it('muestra el diálogo solo cuando hay proceso oficial vivo', () => {
    expect(shouldShowConflictDialog(null)).toBe(false)
    expect(shouldShowConflictDialog({})).toBe(false)
    expect(
      shouldShowConflictDialog({ conflict: { detected: false, processes: [], hidBusyHint: false, reason: 'none' } })
    ).toBe(false)
    // Only the HID hint (no process) does not block: it also passes with no device.
    expect(
      shouldShowConflictDialog({ conflict: { detected: false, processes: [], hidBusyHint: true, reason: 'hid-busy' } })
    ).toBe(false)
    expect(
      shouldShowConflictDialog({
        conflict: {
          detected: true,
          processes: [{ name: 'StreamDeck.exe', pid: 28708 }],
          hidBusyHint: true,
          reason: 'both',
        },
      })
    ).toBe(true)
  })

  it('tolera payload parcial del daemon', () => {
    expect(
      shouldShowConflictDialog({
        conflict: { processes: [{ name: 'Stream Deck', pid: null }] } as any,
      })
    ).toBe(true)
  })

  it('aviso HID solo sin proceso oficial (mutuamente excluyente con el diálogo)', () => {
    expect(shouldShowHidBusyNotice(null)).toBe(false)
    expect(shouldShowHidBusyNotice({})).toBe(false)
    expect(
      shouldShowHidBusyNotice({ conflict: { detected: false, processes: [], hidBusyHint: false, reason: 'none' } })
    ).toBe(false)
    // Busy HID with no process → non-blocking notice.
    expect(
      shouldShowHidBusyNotice({ conflict: { detected: false, processes: [], hidBusyHint: true, reason: 'hid-busy' } })
    ).toBe(true)
    // The reason alone suffices even if the hint is missing (partial payload).
    expect(shouldShowHidBusyNotice({ conflict: { reason: 'hid-busy' } } as any)).toBe(true)
    // With an official process there is no HID notice (the blocking dialog rules).
    expect(
      shouldShowHidBusyNotice({
        conflict: {
          detected: true,
          processes: [{ name: 'StreamDeck.exe', pid: 1 }],
          hidBusyHint: true,
          reason: 'both',
        },
      })
    ).toBe(false)
    expect(
      shouldShowHidBusyNotice({ conflict: { processes: [{ name: 'Stream Deck', pid: null }] } } as any)
    ).toBe(false)
  })

  it('conflictKind clasifica para la UI', () => {
    expect(conflictKind(null)).toBe('none')
    expect(conflictKind({ conflict: { detected: false, processes: [], hidBusyHint: false, reason: 'none' } })).toBe(
      'none'
    )
    expect(
      conflictKind({ conflict: { detected: false, processes: [], hidBusyHint: true, reason: 'hid-busy' } })
    ).toBe('hid-busy')
    expect(
      conflictKind({ conflict: { detected: true, processes: [{ name: 'StreamDeck.exe', pid: 7 }] } } as any)
    ).toBe('process')
    expect(
      conflictKind({
        conflict: {
          detected: true,
          processes: [{ name: 'StreamDeck.exe', pid: 7 }],
          hidBusyHint: true,
          reason: 'both',
        },
      })
    ).toBe('both')
  })

  describe('requestReconnectDevice', () => {
    const fetchMock = vi.fn()
    beforeEach(() => {
      fetchMock.mockReset()
      vi.stubGlobal('fetch', fetchMock)
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('hace POST /connect y devuelve el estado', async () => {
      fetchMock.mockImplementation(async (url: string) => {
        const u = String(url)
        if (u.endsWith('/config')) return { ok: false, status: 404, json: async () => ({}) } as any
        if (u.endsWith('/devices/streamdeck/connect')) {
          return { ok: true, status: 200, json: async () => ({ success: true, connectedDevice: 'hid-1' }) } as any
        }
        throw new Error(`fetch inesperado: ${u}`)
      })
      // Fresh module so other tests' cachedApiBase is not inherited.
      vi.resetModules()
      const mod = await import('./useStreamDeckConflict')
      const res = await mod.requestReconnectDevice()
      expect(res).toEqual({ success: true, connectedDevice: 'hid-1' })
      const connectCall = fetchMock.mock.calls.find(([u, init]: any[]) =>
        String(u).endsWith('/devices/streamdeck/connect')
      )
      expect(connectCall).toBeDefined()
      expect(connectCall![1]?.method).toBe('POST')
    })
  })
})
