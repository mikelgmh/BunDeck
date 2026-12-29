/**
 * Job de sincronización: lee los tags de cada repo community (GitHub/GitLab),
 * valida `manifest.json` en el SHA del tag y registra releases con el SHA
 * PINNED de la primera vista (mover un tag no cambia lo instalado; se avisa).
 * Un error por extensión nunca tumba el ciclo.
 */
import type { MarketplaceRepo } from './repo';
import { parseRepoUrl, rawFileUrl, type ParsedRepo } from './repos';
import { compareSemver, isSemver, stripTagV } from './semver';
import { previewFromManifest } from './preview';

export interface SyncSummary {
  checked: number;
  added: number;
  skipped: number;
  blocked: number;
  /** Avisos no fatales (tag movido, release retirada…). Aditivo sobre el contrato. */
  warnings: string[];
  errors: string[];
}

export interface SyncOpts {
  fetchFn?: typeof fetch;
  githubToken?: string;
  gitlabToken?: string;
}

const REPO_CHANGED = 'repository changed';

interface TagInfo { name: string; sha: string | null; date?: string; notes?: string }

async function getJson(fetchFn: typeof fetch, url: string, token?: string, host?: string): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'bundeck-marketplace' };
  if (token && host === 'github') headers.authorization = `Bearer ${token}`;
  if (token && host === 'gitlab') headers['private-token'] = token;
  const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} al leer ${url}`);
  return res.json();
}

async function describeRepo(fetchFn: typeof fetch, repo: ParsedRepo, opts: SyncOpts): Promise<{ id: string }> {
  if (repo.host === 'github') {
    const data = await getJson(fetchFn, `https://api.github.com/repos/${repo.path}`, opts.githubToken, 'github');
    if (data.private) throw new Error('repository is private');
    return { id: `github:${data.id}` };
  }
  const data = await getJson(fetchFn, `https://gitlab.com/api/v4/projects/${encodeURIComponent(repo.path)}`, opts.gitlabToken, 'gitlab');
  if (data.visibility && data.visibility !== 'public') throw new Error('repository is not public');
  return { id: `gitlab:${data.id}` };
}

async function listTags(fetchFn: typeof fetch, repo: ParsedRepo, opts: SyncOpts): Promise<TagInfo[]> {
  if (repo.host === 'github') {
    const [raw, rels] = await Promise.all([
      getJson(fetchFn, `https://api.github.com/repos/${repo.path}/tags?per_page=100`, opts.githubToken, 'github'),
      getJson(fetchFn, `https://api.github.com/repos/${repo.path}/releases?per_page=100`, opts.githubToken, 'github').catch(() => []),
    ]);
    const notes = new Map<string, { body?: string; published_at?: string }>();
    for (const r of rels as any[]) if (!r.draft) notes.set(r.tag_name, r);
    return (raw as any[]).map((t) => ({
      name: String(t.name),
      sha: typeof t.commit?.sha === 'string' ? t.commit.sha : null,
      date: notes.get(String(t.name))?.published_at,
      notes: (notes.get(String(t.name))?.body ?? '').slice(0, 20_000),
    }));
  }
  const raw = await getJson(fetchFn, `https://gitlab.com/api/v4/projects/${encodeURIComponent(repo.path)}/repository/tags?per_page=100`, opts.gitlabToken, 'gitlab');
  return (raw as any[]).map((t) => ({
    name: String(t.name),
    sha: typeof t.commit?.id === 'string' ? t.commit.id : null,
    date: typeof t.commit?.committed_date === 'string' ? t.commit.committed_date : undefined,
  }));
}

async function readManifestAt(fetchFn: typeof fetch, repo: ParsedRepo, sha: string): Promise<any> {
  const res = await fetchFn(rawFileUrl(repo, sha, 'manifest.json'), {
    headers: { 'user-agent': 'bundeck-marketplace' }, signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`manifest.json no encontrado en ${sha} (HTTP ${res.status})`);
  return res.json();
}

export async function runSync(repo: MarketplaceRepo, opts: SyncOpts = {}): Promise<SyncSummary> {
  const fetchFn = opts.fetchFn ?? fetch;
  const summary: SyncSummary = { checked: 0, added: 0, skipped: 0, blocked: 0, warnings: [], errors: [] };
  const targets = await repo.listSyncTargets();

  for (const ext of targets) {
    summary.checked++;
    try {
      const parsed = parseRepoUrl(ext.repoUrl);
      if (!parsed) {
        summary.skipped++;
        summary.errors.push(`${ext.slug}: repo_url no es un repo publico de GitHub/GitLab`);
        continue;
      }
      const described = await describeRepo(fetchFn, parsed, opts);
      if (!ext.repoId) {
        await repo.setRepoId(ext.id, described.id);
      } else if (ext.repoId !== described.id) {
        await repo.setBlockedReason(ext.id, REPO_CHANGED);
        summary.blocked++;
        summary.errors.push(`${ext.slug}: ${REPO_CHANGED}; descargas y sync pausados hasta revision manual`);
        continue;
      }

      const detail = await repo.getBySlug(ext.slug);
      const known = new Map((detail?.releases ?? []).map((r) => [r.tag, r.sha]));
      const tags = (await listTags(fetchFn, parsed, opts)).filter((t) => isSemver(t.name));
      const insertedManifests: Array<{ version: string; manifest: any }> = [];

      for (const tag of tags) {
        const existingSha = known.get(tag.name);
        if (existingSha !== undefined) {
          if (tag.sha && existingSha && tag.sha !== existingSha) {
            summary.warnings.push(`${ext.slug}@${tag.name}: el tag se movio a otro commit; se mantiene el SHA fijado ${existingSha}`);
          }
          continue;
        }
        if (!tag.sha) {
          summary.skipped++;
          summary.errors.push(`${ext.slug}@${tag.name}: sin SHA de commit, se salta`);
          continue;
        }
        let manifest: any;
        try {
          manifest = await readManifestAt(fetchFn, parsed, tag.sha);
        } catch (e) {
          summary.skipped++;
          summary.errors.push(`${ext.slug}@${tag.name}: ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        const problems = validateManifestForTag(manifest, ext.slug, tag.name);
        if (problems.length) {
          summary.skipped++;
          summary.errors.push(...problems.map((p) => `${ext.slug}@${tag.name}: ${p}`));
          continue;
        }
        const inserted = await repo.insertRelease({
          extensionId: ext.id,
          tag: tag.name,
          version: stripTagV(tag.name),
          sha: tag.sha,
          notes: tag.notes ?? '',
          sourceType: 'git',
          sourceUrl: null,
          sha256: null,
          publishedAt: tag.date ? new Date(tag.date) : new Date(),
        });
        if (inserted === 'inserted') {
          summary.added++;
          insertedManifests.push({ version: stripTagV(tag.name), manifest });
        }
      }

      // Preview de ficha (T3): desde el manifest recién insertado de mayor
      // versión; si no hubo inserciones y falta, backfill desde el release
      // existente más alto (best-effort, nunca tumba el ciclo).
      const bestInserted = insertedManifests.sort((a, b) => (compareSemver(b.version, a.version) ?? 0))[0];
      if (bestInserted) {
        await repo.setPreviewData(ext.id, previewFromManifest(bestInserted.manifest, ext.slug));
      } else if (!ext.previewData) {
        try {
          const rels = (await repo.getBySlug(ext.slug))?.releases ?? [];
          const best = rels.filter((r) => r.sha)
            .sort((a, b) => (compareSemver(b.version, a.version) ?? 0))[0];
          if (best?.sha) {
            const m = await readManifestAt(fetchFn, parsed, best.sha);
            await repo.setPreviewData(ext.id, previewFromManifest(m, ext.slug));
          }
        } catch { /* backfill best-effort */ }
      }

      // Regla de retirada (patron DashHub): si un tag desaparece del repo, su
      // release se borra fisicamente. Solo si quedan tags vivos: una respuesta
      // vacia (rate-limit, repo vacio) no debe vaciar el catalogo.
      const live = tags.map((t) => t.name);
      if (live.length) {
        const deleted = await repo.deleteReleasesNotIn(ext.id, live);
        if (deleted) summary.warnings.push(`${ext.slug}: ${deleted} release(s) retirada(s) porque el tag ya no esta en el repo`);
      }
    } catch (e) {
      summary.errors.push(`${ext.slug}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return summary;
}

/** Validación mínima del manifest en el SHA: id == slug y versión == tag (si declara). */
export function validateManifestForTag(manifest: any, slug: string, tag: string): string[] {
  const problems: string[] = [];
  if (!manifest || typeof manifest !== 'object') return ['manifest.json no es un objeto'];
  if (manifest.id !== slug) problems.push(`manifest.id "${manifest.id ?? ''}" no coincide con el slug "${slug}"`);
  if (manifest.version !== undefined) {
    if (!isSemver(manifest.version)) problems.push(`manifest.version "${manifest.version}" no es semver`);
    else if (stripTagV(String(manifest.version)) !== stripTagV(tag)) {
      problems.push(`manifest.version "${manifest.version}" no coincide con el tag "${tag}"`);
    }
  }
  return problems;
}
