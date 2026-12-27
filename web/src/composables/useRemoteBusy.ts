import { ref } from 'vue'

/**
 * Remote key occupation (cross-device button-lock).
 *
 * The daemon emits `flow.started` / `flow.finished` / `flow.error` over WS to
 * ALL clients (topic-less broadcast) with the press `context`
 * (pageId + position). This store marks those positions as busy so
 * another device shows the same spinner and blocks re-pressing
 * while the flow runs on the daemon.
 *
 * Safety against lost events: each run arms a timeout of
 * `REMOTE_BUSY_MAX_MS` (the daemon's global flow timeout is 30 s) and
 * `reset()` is called on (re)connect.
 */
export const REMOTE_BUSY_MAX_MS = 35_000

export interface FlowWsMessage {
  type: string
  payload?: any
}

export function createRemoteBusy(getPageId: () => string | null) {
  /** Positions busy with remote flows on the current page. */
  const positions = ref<number[]>([])
  /** runId -> position (to release when each run ends). */
  const runPos = new Map<string, number>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const clearRun = (runId: string): void => {
    const timer = timers.get(runId)
    if (timer !== undefined) clearTimeout(timer)
    timers.delete(runId)
    const pos = runPos.get(runId)
    runPos.delete(runId)
    if (pos === undefined) return
    // Another run may keep the key busy: release only when no
    // run references it anymore.
    for (const p of runPos.values()) {
      if (p === pos) return
    }
    const i = positions.value.indexOf(pos)
    if (i > -1) positions.value.splice(i, 1)
  }

  const armTimeout = (runId: string): void => {
    const prev = timers.get(runId)
    if (prev !== undefined) clearTimeout(prev)
    timers.set(
      runId,
      setTimeout(() => clearRun(runId), REMOTE_BUSY_MAX_MS),
    )
  }

  /**
   * Processes a flow WS message. Returns true if it was a flow event
   * with a known or registrable runId (whether applied or not).
   */
  const onFlowEvent = (message: FlowWsMessage): boolean => {
    const { type, payload } = message ?? ({} as FlowWsMessage)
    if (type === 'flow.started') {
      const ctx = payload?.context ?? {}
      const pageId = ctx.pageId ?? ctx.page_id ?? null
      const pos = ctx.position
      const runId = typeof payload?.runId === 'string' ? payload.runId : null
      if (!runId || pageId !== getPageId() || !Number.isInteger(pos)) return false
      runPos.set(runId, pos)
      armTimeout(runId)
      if (!positions.value.includes(pos)) positions.value.push(pos)
      return true
    }
    if (type === 'flow.finished' || type === 'flow.error') {
      const runId = typeof payload?.runId === 'string' ? payload.runId : null
      if (!runId || !runPos.has(runId)) return false
      clearRun(runId)
      return true
    }
    return false
  }

  /** Clears all remote state (reconnection: previous runs are history). */
  const reset = (): void => {
    for (const t of timers.values()) clearTimeout(t)
    timers.clear()
    runPos.clear()
    positions.value = []
  }

  const isBusy = (pos: number): boolean => positions.value.includes(pos)

  return { positions, onFlowEvent, reset, isBusy }
}

export type RemoteBusy = ReturnType<typeof createRemoteBusy>
