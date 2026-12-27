/**
 * Demo templates gallery (1 click).
 *
 * The daemon exposes:
 * - GET  /api/v1/gallery -> { templates: [...], locale }
 * - POST /api/v1/gallery/install { templateId } -> { profileId, profileName, pages }
 *
 * Templates come from the seed specs (`default-profile.ts`), in the
 * daemon's effective locale. Installation always creates a new profile
 * (never clobbers the seed or what is already installed).
 */

export interface GalleryPage {
  name: string
  cols: number
  rows: number
  layoutMode: string
  buttons: number
}

export interface GalleryTemplate {
  id: string
  name: string
  description: string
  locale: string
  gridCols: number
  gridRows: number
  pages: GalleryPage[]
  counts: { pages: number; buttons: number }
}

export interface GalleryInstallResult {
  profileId: string
  profileName: string
  templateId: string
  locale: string
  pages: Array<{ id: string; name: string }>
}

async function readError(res: Response): Promise<string> {
  const body = await res.json().catch(() => null)
  return body?.error || `HTTP ${res.status}`
}

export async function fetchGalleryTemplates(apiBase: string): Promise<GalleryTemplate[]> {
  const res = await fetch(`${apiBase}/gallery`)
  if (!res.ok) throw new Error(await readError(res))
  const body = await res.json()
  return Array.isArray(body?.templates) ? body.templates : []
}

export async function installGalleryTemplate(
  apiBase: string,
  templateId: string,
): Promise<GalleryInstallResult> {
  const res = await fetch(`${apiBase}/gallery/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ templateId }),
  })
  if (!res.ok) throw new Error(await readError(res))
  return (await res.json()) as GalleryInstallResult
}
