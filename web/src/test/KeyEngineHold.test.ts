import { describe, it, expect } from 'vitest'
import { createKeyEngine } from '../composables/useKeyEngine'

const act = (type: string) => ({ id: `a-${type}`, type, parameters: {} })

function makeEngine(dataByPos: Record<number, any>) {
  const remote: any[] = []
  const toasts: string[] = []
  const engine = createKeyEngine({
    getButton: (pos: number) => (dataByPos[pos] ? { id: `b${pos}` } : undefined) as any,
    getExecData: (pos: number) => dataByPos[pos] ?? null,
    execRemote: async (action: any) => {
      remote.push(action.type)
    },
    toast: (msg: string) => {
      toasts.push(msg)
    },
    noActionsToast: () => {
      toasts.push('__empty__')
    },
    profileName: () => 'P',
    pageName: () => 'Pg',
    pageId: () => 'pg',
    executing: { value: [] },
  })
  return { engine, remote, toasts }
}

describe('useKeyEngine press/release físico (hold-to-mute)', () => {
  it('touch-start ejecuta la lista press; touch-end la release', async () => {
    const { engine, remote } = makeEngine({
      0: {
        actions: [act('click-act')],
        pressActions: { press: [act('mute-on')], release: [act('mute-off')] },
        mode: 'seq',
        rules: [],
      },
    })
    await engine.execKey(0, 'touch-start')
    expect(remote).toEqual(['mute-on'])
    await engine.execKey(0, 'touch-end')
    expect(remote).toEqual(['mute-on', 'mute-off'])
  })

  it('sin contenido press/release no hace nada (sin toast)', async () => {
    const { engine, remote, toasts } = makeEngine({
      0: { actions: [act('click-act')], mode: 'seq', rules: [] },
    })
    await engine.execKey(0, 'touch-start')
    await engine.execKey(0, 'touch-end')
    expect(remote).toEqual([])
    expect(toasts).toEqual([])
  })

  it('las reglas touch-start/touch-end se ejecutan tras la lista', async () => {
    const { engine, remote } = makeEngine({
      0: {
        actions: [],
        pressActions: { press: [act('down')] },
        mode: 'seq',
        rules: [{ id: 'r1', on: true, when: 'touch-start', cond: '', then: [act('extra')], else: [] }],
      },
    })
    await engine.execKey(0, 'touch-start')
    expect(remote).toEqual(['down', 'extra'])
  })

  it('el press en curso no bloquea su release (como el daemon)', async () => {
    let releaseGate: (() => void) | null = null
    const gate = new Promise<void>((res) => {
      releaseGate = res
    })
    const remote: string[] = []
    const engine = createKeyEngine({
      getButton: () => ({ id: 'b0' }) as any,
      getExecData: () => ({
        actions: [],
        pressActions: { press: [act('slow')], release: [act('fast')] },
        mode: 'seq',
        rules: [],
      }),
      execRemote: async (action: any) => {
        remote.push(action.type)
        if (action.type === 'slow') await gate
      },
      toast: () => {},
      noActionsToast: () => {},
      profileName: () => 'P',
      pageName: () => 'Pg',
      pageId: () => 'pg',
      executing: { value: [] },
    })
    const p = engine.execKey(0, 'touch-start')
    await engine.execKey(0, 'touch-end')
    expect(remote).toEqual(['slow', 'fast'])
    releaseGate!()
    await p
  })

  it('regla wait-until espera la condición y sigue', async () => {
    const { engine, remote } = makeEngine({
      0: {
        actions: [],
        mode: 'seq',
        rules: [{ id: 'r1', on: true, when: 'press', op: 'wait-until', cond: '1 == 1', timeoutMs: 500, then: [act('go')], else: [] }],
      },
    })
    await engine.execKey(0, 'press')
    expect(remote).toEqual(['go'])
  })

  it('regla loop con count repite N veces', async () => {
    const { engine, remote } = makeEngine({
      0: {
        actions: [],
        mode: 'seq',
        rules: [{ id: 'r1', on: true, when: 'press', op: 'loop', count: 3, then: [act('tick')], else: [] }],
      },
    })
    await engine.execKey(0, 'press')
    expect(remote).toEqual(['tick', 'tick', 'tick'])
  })

  it('filas apagadas (enabled:false) se omiten en listas y reglas', async () => {
    const { engine, remote } = makeEngine({
      0: {
        actions: [{ ...act('off'), enabled: false }, act('on')],
        mode: 'seq',
        rules: [
          { id: 'r1', on: true, when: 'press', cond: '', then: [{ ...act('rule-off'), enabled: false }, act('rule-on')], else: [] },
        ],
      },
    })
    await engine.execKey(0, 'press')
    expect(remote).toEqual(['on', 'rule-on'])
  })
})
