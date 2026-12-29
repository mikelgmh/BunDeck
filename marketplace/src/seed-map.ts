/**
 * Mapeo puro respuesta de `GET /api/v1/catalog` del daemon → filas builtin.
 * Sin red ni BD: testeable con una fixture (seed T2a).
 */
import type { SeedExtensionRow } from './repo';
import { parseRepoUrl } from './repos';
import { previewFromCatalogEntry } from './preview';

const MAX_TAGS = 20;

export function mapCatalogToSeedRows(payload: any): SeedExtensionRow[] {
  const plugins: any[] = Array.isArray(payload) ? payload : (Array.isArray(payload?.plugins) ? payload.plugins : []);
  const rows: SeedExtensionRow[] = [];
  for (const p of plugins) {
    const slug = typeof p?.id === 'string' && p.id.trim() ? p.id.trim() : null;
    if (!slug) continue;
    const repoRaw = typeof p.repository === 'string'
      ? p.repository
      : (p.repository && typeof p.repository === 'object' ? p.repository.url : undefined);
    const repoUrl = typeof repoRaw === 'string' && repoRaw ? repoRaw : (typeof p.homepage === 'string' ? p.homepage : '');
    const parsed = repoUrl ? parseRepoUrl(repoUrl) : null;
    rows.push({
      slug,
      title: typeof p.name === 'string' && p.name ? p.name : slug,
      summary: typeof p.description === 'string' ? p.description : '',
      description: typeof p.description === 'string' ? p.description : '',
      category: typeof p.category === 'string' && p.category ? p.category : 'other',
      tags: (Array.isArray(p.keywords) ? p.keywords.filter((k: unknown) => typeof k === 'string') : []).slice(0, MAX_TAGS),
      authorName: typeof p.author === 'string' && p.author ? p.author : null,
      homepage: typeof p.homepage === 'string' ? p.homepage : null,
      license: typeof p.license === 'string' ? p.license : null,
      engine: typeof p.engine === 'string' ? p.engine : null,
      os: Array.isArray(p.compatibility?.os) ? p.compatibility.os.filter((o: unknown) => typeof o === 'string') : [],
      permissions: Array.isArray(p.permissions) ? p.permissions.filter((x: unknown) => typeof x === 'string') : [],
      repoUrl,
      repoHost: parsed?.host ?? null,
      previewData: previewFromCatalogEntry(p, slug),
    });
  }
  return rows;
}
