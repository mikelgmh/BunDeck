import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRemoteBusy, REMOTE_BUSY_MAX_MS } from '../composables/useRemoteBusy'

const started = (runId: string, pageId: string | null, position: unknown) => ({
  type: 'flow.started',
  payload: { runId, label: `button:b:${position}`, context: { pageId, position } },
})
const finished = (runId: string) => ({
  type: 'flow.finished',
  payload: { runId, label: 'button:b:0', results: [], duration: 10 },
})
const failed = (runId: string) => ({
  type: 'flow.error',
  payload: { runId, label: 'button:b:0', error: 'boom' },
})

describe('useRemoteBusy (spinner cruzado)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('marca la tecla ocupada en flow.started y la libera en flow.finished', () => {
    const rb = createRemoteBusy(() => 'pg1')
    expect(rb.onFlowEvent(started('r1', 'pg1', 3))).toBe(true)
    expect(rb.positions.value).toEqual([3])
    expect(rb.isBusy(3)).toBe(true)
    expect(rb.onFlowEvent(finished('r1'))).toBe(true)
    expect(rb.positions.value).toEqual([])
    expect(rb.isBusy(3)).toBe(false)
  })

  it('flow.error también libera la tecla', () => {
    const rb = createRemoteBusy(() => 'pg1')
    rb.onFlowEvent(started('r1', 'pg1', 0))
    expect(rb.positions.value).toEqual([0])
    rb.onFlowEvent(failed('r1'))
    expect(rb.positions.value).toEqual([])
  })

  it('ignora eventos de otra página o sin posición válida', () => {
    const rb = createRemoteBusy(() => 'pg1')
    expect(rb.onFlowEvent(started('r1', 'pg-other', 2))).toBe(false)
    expect(rb.onFlowEvent(started('r2', 'pg1', null))).toBe(false)
    expect(rb.onFlowEvent(started('r3', 'pg1', 1.5))).toBe(false)
    expect(rb.positions.value).toEqual([])
  })

  it('ignora finished/error de runs desconocidos', () => {
    const rb = createRemoteBusy(() => 'pg1')
    expect(rb.onFlowEvent(finished('ghost'))).toBe(false)
    expect(rb.onFlowEvent(failed('ghost'))).toBe(false)
  })

  it('dos runs sobre la misma tecla: se libera al terminar el último', () => {
    const rb = createRemoteBusy(() => 'pg1')
    rb.onFlowEvent(started('r1', 'pg1', 5))
    rb.onFlowEvent(started('r2', 'pg1', 5))
    rb.onFlowEvent(finished('r1'))
    expect(rb.positions.value).toEqual([5])
    rb.onFlowEvent(finished('r2'))
    expect(rb.positions.value).toEqual([])
  })

  it('timeout de seguridad libera runs cuyo finished se perdió', () => {
    const rb = createRemoteBusy(() => 'pg1')
    rb.onFlowEvent(started('r1', 'pg1', 7))
    expect(rb.positions.value).toEqual([7])
    vi.advanceTimersByTime(REMOTE_BUSY_MAX_MS)
    expect(rb.positions.value).toEqual([])
    // The late finished does nothing anymore (does not even fail).
    expect(rb.onFlowEvent(finished('r1'))).toBe(false)
  })

  it('reset limpia todo (reconexión)', () => {
    const rb = createRemoteBusy(() => 'pg1')
    rb.onFlowEvent(started('r1', 'pg1', 1))
    rb.onFlowEvent(started('r2', 'pg1', 2))
    rb.reset()
    expect(rb.positions.value).toEqual([])
    expect(rb.onFlowEvent(finished('r1'))).toBe(false)
  })
})
