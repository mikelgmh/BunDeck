/**
 * Per-key usage statistics (help, not telemetry).
 *
 * Reads the existing history (`GET /api/v1/buttons/:id/logs`) and summarizes:
 * presses, last run, global and per-action error rate. The UI
 * shows it as help ("this key fails 30% of the time") next to the link to
 * Logs. With no press logs, returns null (no noise on new keys).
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
  /** Worst action by error rate (for the warning). */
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

/** Summarizes press logs into a readable hint. Null with no data. */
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
