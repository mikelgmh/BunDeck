import { ref } from 'vue'

/**
 * Ocupación remota de teclas (button-lock cruzado entre dispositivos).
 *
 * El daemon emite `flow.started` / `flow.finished` / `flow.error` por WS a
 * TODOS los clientes (broadcast sin topic) con el `context` de la pulsación
 * (pageId + position). Este store marca esas posiciones como ocupadas para
 * que otro dispositivo muestre el mismo spinner y bloquee la re-pulsación
 * mientras el flujo corre en el daemon.
 *
 * Seguridad ante eventos perdidos: cada run arma un timeout de
 * `REMOTE_BUSY_MAX_MS` (el timeout global de flujos del daemon son 30 s) y
 * `reset()` se llama al (re)conectar.
 */
export const REMOTE_BUSY_MAX_MS = 35_000

export interface FlowWsMessage {
  type: string
  payload?: any
}

export function createRemoteBusy(getPageId: () => string | null) {
  /** Posiciones ocupadas por flujos remotos en la página actual. */
  const positions = ref<number[]>([])
  /** runId -> posición (para liberar al terminar cada run). */
  const runPos = new Map<string, number>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const clearRun = (runId: string): void => {
    const timer = timers.get(runId)
    if (timer !== undefined) clearTimeout(timer)
    timers.delete(runId)
    const pos = runPos.get(runId)
    runPos.delete(runId)
    if (pos === undefined) return
    // Otro run puede mantener la tecla ocupada: solo se libera cuando no
    // queda ningún run referenciándola.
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
   * Procesa un mensaje WS de flujo. Devuelve true si era un evento de flujo
   * con runId conocido o registrable (lo haya aplicado o no).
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

  /** Limpia todo el estado remoto (reconexión: los runs previos son historia). */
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
