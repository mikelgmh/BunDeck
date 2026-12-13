import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  listSnapshots,
  createSnapshot,
  fetchSnapshotDiff,
  restoreSnapshot,
  deleteSnapshot,
} from '../composables/useBackupHistory'

const meta = {
  id: 'instantanea-20240101-120000.json',
  name: 'instantanea-20240101-120000',
  createdAt: 1704110400000,
  sections: ['profiles', 'pages', 'buttons'],
  counts: { profiles: 1, pages: 2, buttons: 10 },
  bytes: 1234,
}

describe('useBackupHistory', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('lista instantáneas', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toBe('http://localhost:3001/api/v1/backups')
      return { ok: true, json: async () => ({ snapshots: [meta] }) }
    })
    expect(await listSnapshots('http://localhost:3001/api/v1')).toEqual([meta])
  })

  it('crea, difunde, restaura por páginas y borra', async () => {
    const calls: Array<{ url: string; init?: any }> = []
    vi.stubGlobal('fetch', async (url: string, init?: any) => {
      calls.push({ url, init })
      if (url.endsWith('/backups/snapshot')) return { ok: true, json: async () => meta }
      if (url.endsWith('/diff'))
        return {
          ok: true,
          json: async () => ({
            snapshotId: meta.id,
            sections: [{ section: 'pages', current: 3, snapshot: 2 }],
            pages: [{ id: 'p1', profileId: 'pv', name: 'P1', status: 'same' }],
          }),
        }
      if (url.endsWith('/restore')) return { ok: true, json: async () => ({ success: true, mode: 'merge', sections: ['profiles', 'pages', 'buttons'], restored: { pages: 1 }, warnings: [] }) }
      return { ok: true, json: async () => ({ deleted: true }) }
    })
    const base = 'http://localhost:3001/api/v1'
    expect(await createSnapshot(base)).toEqual(meta)
    const diff = await fetchSnapshotDiff(base, meta.id)
    expect(diff.pages).toHaveLength(1)
    const res = await restoreSnapshot(base, meta.id, { sections: ['profiles', 'pages', 'buttons'], pages: ['p1'], mode: 'merge' })
    expect(res.success).toBe(true)
    const restoreCall = calls.find((c) => c.url.endsWith('/restore'))!
    expect(JSON.parse(restoreCall.init.body)).toEqual({
      sections: ['profiles', 'pages', 'buttons'],
      pages: ['p1'],
      mode: 'merge',
    })
    await deleteSnapshot(base, meta.id)
    expect(calls.some((c) => c.init?.method === 'DELETE')).toBe(true)
  })

  it('propaga el error del daemon', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: 'nope' }),
    }))
    await expect(listSnapshots('http://localhost:3001/api/v1')).rejects.toThrow('nope')
  })
})
