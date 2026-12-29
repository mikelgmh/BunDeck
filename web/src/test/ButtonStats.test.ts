import { describe, it, expect, vi, beforeEach } from 'vitest'
import { summarizeButtonStats, fetchButtonLogs } from '../composables/useButtonStats'

describe('summarizeButtonStats', () => {
  it('null sin datos', () => {
    expect(summarizeButtonStats([])).toBeNull()
  })

  it('resume pulsaciones, última ejecución y tasa de error', () => {
    const s = summarizeButtonStats([
      { ts: 100, actionType: 'a.b', success: true },
      { ts: 200, actionType: 'a.b', success: false },
      { ts: 300, actionType: 'c.d', success: false },
      { ts: 400, actionType: 'c.d', success: false },
    ])!
    expect(s.presses).toBe(4)
    expect(s.errors).toBe(3)
    expect(s.errorRate).toBeCloseTo(0.75)
    expect(s.lastRun).toBe(400)
    expect(s.worst?.type).toBe('c.d')
    expect(s.worst?.errorRate).toBe(1)
  })

  it('sin errores no hay peor acción', () => {
    const s = summarizeButtonStats([{ ts: 1, actionType: 'a.b', success: true }])!
    expect(s.errorRate).toBe(0)
    expect(s.worst).toBeNull()
  })

  it('tolera filas raras', () => {
    const s = summarizeButtonStats([{}, { ts: 'x' }, { actionType: 'a' }] as any)!
    expect(s.presses).toBe(3)
    expect(s.lastRun).toBeNull()
  })
})

describe('fetchButtonLogs', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('pide los logs de la tecla', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toBe('http://localhost:3001/api/v1/buttons/b1/logs?limit=200')
      return { ok: true, json: async () => ({ items: [{ ts: 1 }], total: 1 }) }
    })
    expect(await fetchButtonLogs('http://localhost:3001/api/v1', 'b1')).toEqual([{ ts: 1 }])
  })
})
