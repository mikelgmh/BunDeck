import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createKeyEngine } from '../composables/useKeyEngine'

const act = (type: string) => ({ id: `a-${type}`, type, parameters: {} })

/** Engine con una acción remota lenta (1 s con timers fake). */
function makeSlowEngine(dataByPos: Record<number, any>) {
  const remote: string[] = []
  const executing: number[] = []
  const engine = createKeyEngine({
    getButton: (pos: number) => (dataByPos[pos] ? { id: `b${pos}` } : undefined) as any,
    getExecData: (pos: number) => dataByPos[pos] ?? null,
    execRemote: async (action: any) => {
      await new Promise<void>((r) => setTimeout(r, 1000))
      remote.push(action.type)
    },
    toast: () => {},
    noActionsToast: () => {},
    profileName: () => 'P',
    pageName: () => 'Pg',
    pageId: () => 'pg',
    executing: { value: executing },
  })
  return { engine, remote, executing }
}

describe('button-lock: la re-pulsación se ignora hasta completar', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('segundo tap durante una ejecución en curso no lanza otro flujo', async () => {
    const { engine, remote, executing } = makeSlowEngine({
      0: { actions: [act('shell')], mode: 'seq', rules: [] },
    })
    engine.tapKey(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(executing).toEqual([0]) // spinner visible durante la ejecución
    engine.tapKey(0) // re-pulsación: debe ignorarse
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(remote).toEqual(['shell'])
    expect(executing).toEqual([]) // bloqueo liberado al terminar
  })

  it('tras completar, la tecla vuelve a responder', async () => {
    const { engine, remote } = makeSlowEngine({
      0: { actions: [act('shell')], mode: 'seq', rules: [] },
    })
    engine.tapKey(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(remote).toEqual(['shell'])
    engine.tapKey(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(remote).toEqual(['shell', 'shell'])
  })

  it('el bloqueo es por tecla: otra tecla sí ejecuta en paralelo', async () => {
    const { engine, remote } = makeSlowEngine({
      0: { actions: [act('shell')], mode: 'seq', rules: [] },
      1: { actions: [act('web')], mode: 'seq', rules: [] },
    })
    engine.tapKey(0)
    await vi.advanceTimersByTimeAsync(0)
    engine.tapKey(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(remote).toEqual(['shell', 'web'])
  })

  it('la ocupación remota (otro dispositivo) también bloquea la pulsación local', async () => {
    const remote: string[] = []
    const externallyBusy = [1]
    const engine = createKeyEngine({
      getButton: () => ({ id: 'b1' }) as any,
      getExecData: () => ({ actions: [act('shell')], mode: 'seq', rules: [] }),
      execRemote: async (action: any) => {
        remote.push(action.type)
      },
      toast: () => {},
      noActionsToast: () => {},
      profileName: () => 'P',
      pageName: () => 'Pg',
      pageId: () => 'pg',
      executing: { value: [] },
      isExternallyExecuting: (pos: number) => externallyBusy.includes(pos),
    })
    engine.tapKey(1) // ocupada en remoto: se ignora
    await vi.advanceTimersByTimeAsync(0)
    engine.tapKey(0) // libre: ejecuta
    await vi.advanceTimersByTimeAsync(0)
    expect(remote).toEqual(['shell'])
  })
})
