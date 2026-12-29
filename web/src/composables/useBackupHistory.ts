/**
 * Historial de instantáneas versionadas de backups.
 *
 * El daemon expone:
 * - GET    /api/v1/backups → { snapshots: [...] }
 * - POST   /api/v1/backups/snapshot { name? } → meta (201)
 * - GET    /api/v1/backups/:id/diff → { sections, pages }
 * - POST   /api/v1/backups/:id/restore { sections?, pages?, mode? } → resultado
 * - DELETE /api/v1/backups/:id → { deleted }
 *
 * El diff compara la instantánea con el estado actual (conteos por sección
 * + páginas added/removed/same/modified); el restore acepta alcance por
 * páginas (`pages: [ids]`) y modo merge/clean.
 */

export interface SnapshotMeta {
  id: string
  name: string
  createdAt: number
  appVersion?: string
  sections: string[]
  counts: Record<string, number>
  bytes: number
}

export interface PageDiff {
  id: string
  profileId: string | null
  name: string
  status: 'added' | 'removed' | 'same' | 'modified'
}

export interface BackupDiff {
  snapshotId: string
  createdAt?: number
  sections: Array<{ section: string; current: number; snapshot: number }>
  pages: PageDiff[]
}

export interface RestoreResult {
  success: boolean
  mode: string
  sections: string[]
  restored: Record<string, number>
  warnings: string[]
}

async function readError(res: Response): Promise<string> {
  const body = await res.json().catch(() => null)
  return body?.error || `HTTP ${res.status}`
}

export async function listSnapshots(apiBase: string): Promise<SnapshotMeta[]> {
  const res = await fetch(`${apiBase}/backups`)
  if (!res.ok) throw new Error(await readError(res))
  const body = await res.json()
  return Array.isArray(body?.snapshots) ? body.snapshots : []
}

export async function createSnapshot(apiBase: string, name?: string): Promise<SnapshotMeta> {
  const res = await fetch(`${apiBase}/backups/snapshot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(name ? { name } : {}),
  })
  if (!res.ok) throw new Error(await readError(res))
  return (await res.json()) as SnapshotMeta
}

export async function fetchSnapshotDiff(apiBase: string, id: string): Promise<BackupDiff> {
  const res = await fetch(`${apiBase}/backups/${encodeURIComponent(id)}/diff`)
  if (!res.ok) throw new Error(await readError(res))
  return (await res.json()) as BackupDiff
}

export async function restoreSnapshot(
  apiBase: string,
  id: string,
  opts?: { sections?: string[]; pages?: string[]; mode?: 'merge' | 'clean' },
): Promise<RestoreResult> {
  const res = await fetch(`${apiBase}/backups/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts ?? {}),
  })
  if (!res.ok) throw new Error(await readError(res))
  return (await res.json()) as RestoreResult
}

export async function deleteSnapshot(apiBase: string, id: string): Promise<void> {
  const res = await fetch(`${apiBase}/backups/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!res.ok) throw new Error(await readError(res))
}
