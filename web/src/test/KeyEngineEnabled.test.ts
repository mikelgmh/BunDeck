import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createKeyEngine } from '../composables/useKeyEngine'

const act = (type: string, enabled?: boolean) => ({
  id: `a-${type}-${String(enabled)}`,
  type,
  parameters: {},
  ...(enabled === undefined ? {} : { enabled }),
})

function makeEngine(dataByPos: Record<number, any>) {
  const remote: any[] = []
  const engine = createKeyEngine({
    getButton: (pos: number) => (dataByPos[pos] ? { id: `b${pos}` } : undefined) as any,
    getExecData: (pos: number) => dataByPos[pos] ?? null,
    execRemote: async (action: any) => {
      remote.push(action.type)
    },
    toast: () => {},
    noActionsToast: () => {},
    profileName: () => 'P',
    pageName: () => 'Pg',
    pageId: () => 'pg',
    executing: { value: [] },
  })
  return { engine, remote }
}

describe('useKeyEngine: filas apagadas no se ejecutan', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('omite enabled:false y ejecuta el resto', async () => {
    const { engine, remote } = makeEngine({
      0: { actions: [act('shell', false), act('web')], mode: 'seq', rules: [] },
    })
    engine.tapKey(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(remote).toEqual(['web'])
  })

  it('omite acciones apagadas en reglas', async () => {
    const { engine, remote } = makeEngine({
      0: {
        actions: [],
        mode: 'seq',
        rules: [{ on: true, when: 'press', cond: '', then: [act('shell', false)], else: [] }],
      },
    })
    await engine.execKey(0, 'press')
    expect(remote).toEqual([])
  })

  it('sin enabled todo sigue ejecutándose', async () => {
    const { engine, remote } = makeEngine({
      0: { actions: [act('shell')], mode: 'seq', rules: [] },
    })
    engine.tapKey(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(remote).toEqual(['shell'])
  })
})
