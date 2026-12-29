import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  describeTrigger, describeAutomation, isTriggerReady, autoName, actionLabelOf, agoLabel,
} from '../utils/automationText'
import { nodesToRows, rowsToNodes, newActionRow } from '../utils/flowNodes'
import { scanApiPollSources } from '../composables/useAutomations'

const t = (key: string, params?: Record<string, unknown>) =>
  params ? `${key}:${Object.values(params).join('|')}` : key

describe('describeTrigger', () => {
  it('time diario y con días ISO', () => {
    expect(describeTrigger({ kind: 'time', at: '09:00' }, t)).toContain('09:00')
    expect(describeTrigger({ kind: 'time', at: '09:00', days: [] }, t)).toContain('bd.studioEveryDayAt')
    const withDays = describeTrigger({ kind: 'time', at: '09:00', days: [1, 7] }, t)
    expect(withDays).toContain('bd.studioDayMon')
    expect(withDays).toContain('bd.studioDaySun')
  })

  it('interval/timer/change/when/start/event/load', () => {
    expect(describeTrigger({ kind: 'interval', everyMin: 30 }, t)).toContain('30')
    expect(describeTrigger({ kind: 'timer', everySec: 5 }, t)).toContain('bd.studioEverySeconds')
    expect(describeTrigger({ kind: 'change', varName: 'temp' }, t)).toContain('temp')
    expect(describeTrigger({ kind: 'when', cond: 'x > 3', holdSec: 10 }, t)).toContain('x > 3')
    expect(describeTrigger({ kind: 'start' }, t)).toBe('bd.studioAtStart')
    expect(describeTrigger({ kind: 'event', event: 'media.play' }, t)).toContain('media.play')
    expect(describeTrigger({ kind: 'load' }, t)).toBe('bd.studioOnPageLoad')
  })

  it('describeAutomation une also con OR', () => {
    const s = describeAutomation(
      { trigger: { kind: 'start' }, also: [{ kind: 'interval', everyMin: 15 }] },
      t,
    )
    expect(s).toContain('bd.studioOr')
    expect(s).toContain('15')
  })

  it('isTriggerReady por kind', () => {
    expect(isTriggerReady({ kind: 'time', at: '09:00' })).toBe(true)
    expect(isTriggerReady({ kind: 'time', at: '9' })).toBe(false)
    expect(isTriggerReady({ kind: 'interval', everyMin: 5 })).toBe(true)
    expect(isTriggerReady({ kind: 'change', varName: '' })).toBe(false)
    expect(isTriggerReady({ kind: 'when', cond: 'x' })).toBe(true)
    expect(isTriggerReady({ kind: 'when', cond: ' ' })).toBe(false)
    expect(isTriggerReady({ kind: 'start' })).toBe(true)
    expect(isTriggerReady(null)).toBe(false)
  })

  it('autoName: trigger + primera acción, máx 80', () => {
    const plugins: any = [['local', { actions: new Map([['toast', { name: 'Aviso' }]]) }]]
    const a: any = {
      trigger: { kind: 'interval', everyMin: 60 },
      nodes: [{ kind: 'action', type: 'local.toast', parameters: {} }],
    }
    const name = autoName(a, t, (ty) => actionLabelOf(ty, plugins))
    expect(name).toContain('Aviso')
    expect(name.length).toBeLessThanOrEqual(80)
  })

  it('agoLabel por rangos', () => {
    const now = 1_700_000_000_000
    expect(agoLabel(now - 1000, t, now)).toBe('bd.studioAgoNow')
    expect(agoLabel(now - 30_000, t, now)).toContain('30')
    expect(agoLabel(now - 5 * 60_000, t, now)).toContain('bd.studioAgoMinutes')
    expect(agoLabel(now - 3 * 3600_000, t, now)).toContain('bd.studioAgoHours')
    expect(agoLabel(now - 2 * 86400_000, t, now)).toContain('bd.studioAgoDays')
  })
})

describe('adaptador de nodos (roundtrip)', () => {
  it('conserva nodos de control verbatim y acciones editables', () => {
    const nodes = [
      { kind: 'action', type: 'local.toast', parameters: { text: 'hola' } },
      { kind: 'if', cond: 'x > 1', then: [{ kind: 'log', message: 'si' }], else: [] },
      { kind: 'wait', ms: 0, until: 'x == 1', timeoutMs: 5000, pollMs: 100 },
      { kind: 'script', scriptId: 'scr-1', inputs: {} },
      { kind: 'try', try: [{ kind: 'log', message: 't' }], catch: [{ kind: 'log', message: 'c' }] },
    ]
    const rows = nodesToRows(nodes)
    expect(rows.map((r) => r.rowKind)).toEqual(['action', 'readonly', 'readonly', 'readonly', 'readonly'])
    expect(rowsToNodes(rows)).toEqual(nodes)
  })

  it('una fila de acción apagada se omite al guardar; una nueva se añade', () => {
    const rows = nodesToRows([{ kind: 'action', type: 'local.toast', parameters: {} }])
    const [row] = rows as any[]
    row.action.enabled = false
    rows.push(newActionRow('notify.show'))
    const out = rowsToNodes(rows)
    expect(out).toEqual([{ kind: 'action', type: 'notify.show', parameters: {} }])
  })
})

describe('scanApiPollSources (B7)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url)
      if (u.endsWith('/profiles')) return { ok: true, json: async () => [{ id: 'p1', name: 'Perfil 1' }] }
      if (u.includes('/pages')) return { ok: true, json: async () => [{ id: 'pg1', name: 'Página 1' }] }
      if (u.includes('/buttons')) {
        return {
          ok: true,
          json: async () => [{
            id: 'b1',
            position: 2,
            data: {
              label: 'Temperatura',
              actions: [
                { type: 'local.toast', parameters: { text: 'x' } },
                {
                  type: 'http.api-poll',
                  parameters: {
                    url: 'https://api.example.com/temp',
                    method: 'GET',
                    intervalMs: 30000,
                    headers: JSON.stringify({ Authorization: 'Bearer sekret', Accept: 'application/json' }),
                    mappings: [{ path: 'tempC', varName: 'temp', type: 'numeric' }],
                  },
                },
                { type: 'http.http', parameters: { url: 'https://sin-mappings.example.com' } },
              ],
            },
          }],
        }
      }
      return { ok: true, json: async () => ({}) }
    }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('encuentra la acción api-poll, enmascara secretos y deja el resto visible', async () => {
    const hits = await scanApiPollSources('http://localhost:3001/api/v1')
    expect(hits.length).toBe(1)
    const hit = hits[0]
    expect(hit.label).toBe('Temperatura')
    expect(hit.actionType).toBe('http.api-poll')
    expect(hit.mappings).toEqual([{ path: 'tempC', varName: 'temp', type: 'numeric' }])
    const auth = hit.headers.find((h) => h.key === 'Authorization')!
    expect(auth.secret).toBe(true)
    expect(auth.value).not.toContain('sekret')
    const accept = hit.headers.find((h) => h.key === 'Accept')!
    expect(accept.value).toBe('application/json')
    expect(hit.profileName).toBe('Perfil 1')
    expect(hit.pageName).toBe('Página 1')
    expect(hit.position).toBe(2)
  })
})
