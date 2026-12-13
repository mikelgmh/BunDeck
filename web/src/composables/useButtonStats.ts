/**
 * Estadísticas de uso por tecla (ayuda, no telemetría).
 *
 * Lee el historial existente (`GET /api/v1/buttons/:id/logs`) y resume:
 * pulsaciones, última ejecución, tasa de error global y por acción. La UI
 * lo muestra como ayuda ("esta tecla falla el 30%") junto al enlace a
 * Registros. Sin press logs, devuelve null (sin ruido en teclas nuevas).
 */

export interface PressLogItem {
  ts?: number
  actionType?: string | null
  success?: boolean | null
  error?: string | null
}

export interface ActionStat {
  type: string
  presses: number
  errors: number
  errorRate: number
}

export interface ButtonStatSummary {
  presses: number
  errors: number
  errorRate: number
  lastRun: number | null
  /** Peor acción por tasa de error (para el aviso). */
  worst: ActionStat | null
  byAction: ActionStat[]
}

export async function fetchButtonLogs(
  apiBase: string,
  buttonId: string,
  limit = 200,
): Promise<PressLogItem[]> {
  const res = await fetch(
    `${apiBase}/buttons/${encodeURIComponent(buttonId)}/logs?limit=${limit}`,
  )
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
  const body = await res.json()
  return Array.isArray(body?.items) ? body.items : []
}

/** Resume press logs en una ayuda legible. Null sin datos. */
export function summarizeButtonStats(items: PressLogItem[]): ButtonStatSummary | null {
  const list = Array.isArray(items) ? items : []
  if (!list.length) return null
  const byAction = new Map<string, { presses: number; errors: number }>()
  let errors = 0
  let lastRun: number | null = null
  for (const l of list) {
    if (l?.success === false) errors++
    const type = typeof l?.actionType === 'string' && l.actionType ? l.actionType : '?'
    const cur = byAction.get(type) ?? { presses: 0, errors: 0 }
    cur.presses++
    if (l?.success === false) cur.errors++
    byAction.set(type, cur)
    if (typeof l?.ts === 'number' && (lastRun === null || l.ts > lastRun)) lastRun = l.ts
  }
  const rows: ActionStat[] = [...byAction.entries()].map(([type, v]) => ({
    type,
    presses: v.presses,
    errors: v.errors,
    errorRate: v.presses ? v.errors / v.presses : 0,
  }))
  rows.sort((a, b) => b.errorRate - a.errorRate || b.presses - a.presses)
  return {
    presses: list.length,
    errors,
    errorRate: list.length ? errors / list.length : 0,
    lastRun,
    worst: rows.length && rows[0].errors > 0 ? rows[0] : null,
    byAction: rows,
  }
}
