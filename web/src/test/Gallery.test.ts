import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fetchGalleryTemplates, installGalleryTemplate } from '../composables/useGallery'

const tpl = {
  id: 'work',
  name: 'work',
  description: 'Oficina',
  locale: 'es',
  gridCols: 5,
  gridRows: 3,
  pages: [{ name: 'Deck 5x3', cols: 5, rows: 3, layoutMode: 'classic', buttons: 15 }],
  counts: { pages: 5, buttons: 60 },
}

describe('useGallery', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('lista plantillas del daemon', async () => {
    vi.stubGlobal(
      'fetch',
      async (url: string) => {
        expect(url).toBe('http://localhost:3001/api/v1/gallery')
        return { ok: true, json: async () => ({ templates: [tpl], locale: 'es' }) }
      },
    )
    const list = await fetchGalleryTemplates('http://localhost:3001/api/v1')
    expect(list).toEqual([tpl])
  })

  it('instala una plantilla y propaga el error del daemon', async () => {
    vi.stubGlobal('fetch', async (url: string, init: any) => {
      expect(url).toBe('http://localhost:3001/api/v1/gallery/install')
      expect(JSON.parse(init.body)).toEqual({ templateId: 'work' })
      return {
        ok: true,
        json: async () => ({ profileId: 'prof-1', profileName: 'work', templateId: 'work', locale: 'es', pages: [] }),
      }
    })
    const res = await installGalleryTemplate('http://localhost:3001/api/v1', 'work')
    expect(res.profileId).toBe('prof-1')

    vi.stubGlobal('fetch', async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'Plantilla desconocida' }),
    }))
    await expect(installGalleryTemplate('http://localhost:3001/api/v1', 'nope')).rejects.toThrow(
      'Plantilla desconocida',
    )
  })
})
