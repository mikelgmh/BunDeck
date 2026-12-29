/**
 * Implementación Postgres del repositorio con Bun.SQL (Bun 1.5+ verificado en
 * el entorno: constructor `Bun.SQL` y `unsafe()` disponibles). Es la ÚNICA
 * pieza que habla con la BD; el resto depende de `MarketplaceRepo`.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ExtensionRow, InsertReleaseInput, ListExtensionsOpts, MarketplaceRepo,
  ReleaseRow, SeedExtensionRow,
} from './repo';

type Sql = InstanceType<typeof Bun.SQL>;

const EXT_COLS = `
  e.id, e.slug, e.title, e.summary, e.description, e.category, e.tags, e.images,
  e.logo, e.youtube_id, e.homepage, e.license, e.engine, e.os, e.permissions,
  e.dependencies, e.repo_url, e.repo_host, e.repo_id, e.builtin, e.author_id,
  e.author_name, u.username AS author_username, e.status, e.blocked_reason,
  e.notice, e.notice_level, e.downloads, e.likes, e.preview_data, e.created_at, e.updated_at`;

function asArray<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; }
  }
  return [];
}

function previewFromDb(v: unknown): ExtensionRow['previewData'] {
  let data: any = v;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return null; }
  }
  if (!data || typeof data !== 'object') return null;
  if (data.kind === 'control' && typeof data.action?.type === 'string') return data;
  if (data.kind === 'widget' && data.widget && typeof data.widget === 'object') return data;
  return null;
}

function extFromRow(r: any): ExtensionRow {
  return {
    id: r.id, slug: r.slug, title: r.title, summary: r.summary ?? '', description: r.description ?? '',
    category: r.category ?? 'other', tags: asArray<string>(r.tags), images: asArray<string>(r.images),
    logo: r.logo ?? null, youtubeId: r.youtube_id ?? null, homepage: r.homepage ?? null,
    license: r.license ?? null, engine: r.engine ?? null, os: asArray<string>(r.os),
    permissions: asArray<string>(r.permissions),
    dependencies: asArray<{ slug: string }>(r.dependencies),
    repoUrl: r.repo_url ?? '', repoHost: r.repo_host ?? null, repoId: r.repo_id ?? null,
    builtin: !!r.builtin, authorId: r.author_id ?? null, authorName: r.author_name ?? null,
    authorUsername: r.author_username ?? null, status: r.status,
    blockedReason: r.blocked_reason ?? null, notice: r.notice ?? null,
    noticeLevel: r.notice_level ?? 'info', downloads: Number(r.downloads ?? 0),
    likes: Number(r.likes ?? 0), previewData: previewFromDb(r.preview_data),
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function releaseFromRow(r: any): ReleaseRow {
  return {
    id: r.id, extensionId: r.extension_id, tag: r.tag, version: r.version,
    sha: r.sha ?? null, notes: r.notes ?? '', sourceType: r.source_type === 'zip' ? 'zip' : 'git',
    sourceUrl: r.source_url ?? null, sha256: r.sha256 ?? null,
    publishedAt: r.published_at, firstSeenAt: r.first_seen_at,
  };
}

const SORTS: Record<string, string> = {
  downloads: 'e.downloads DESC, e.likes DESC, e.title ASC',
  likes: 'e.likes DESC, e.downloads DESC, e.title ASC',
  updated: 'e.updated_at DESC NULLS LAST, e.title ASC',
  new: 'e.created_at DESC NULLS LAST, e.title ASC',
};

export class PgRepo implements MarketplaceRepo {
  private sql: Sql;

  constructor(databaseUrl: string) {
    this.sql = new Bun.SQL(databaseUrl);
  }

  async close(): Promise<void> {
    try { await (this.sql as any).close?.(); } catch { /* Bun.SQL sin close en algunas versiones */ }
  }

  async health(): Promise<boolean> {
    try {
      await this.sql.unsafe('SELECT 1');
      return true;
    } catch { return false; }
  }

  async applyMigrations(): Promise<string[]> {
    const dir = join(import.meta.dir, '..', 'migrations');
    await this.sql.unsafe(
      'CREATE TABLE IF NOT EXISTS schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const done = new Set<string>(
      ((await this.sql.unsafe('SELECT filename FROM schema_migrations')) as any[]).map((r) => String(r.filename)),
    );
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    const applied: string[] = [];
    for (const file of files) {
      if (done.has(file)) continue;
      const content = await readFile(join(dir, file), 'utf8');
      await this.sql.unsafe(content);
      await this.sql.unsafe('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
      applied.push(file);
    }
    return applied;
  }

  async listExtensions(opts: ListExtensionsOpts): Promise<{ items: ExtensionRow[]; total: number }> {
    const where: string[] = [`e.status = 'published'`];
    const params: unknown[] = [];
    const add = (clause: string, value: unknown) => { params.push(value); where.push(clause.replace('?', `$${params.length}`)); };
    if (opts.category) add('e.category = ?', opts.category);
    if (opts.source === 'builtin') where.push('e.builtin = true');
    if (opts.source === 'community') where.push('e.builtin = false');
    if (opts.author) {
      const n = params.length + 1;
      params.push(opts.author, opts.author, opts.author);
      where.push(`(e.author_name = $${n} OR e.author_id::text = $${n + 1} OR u.username = $${n + 2})`);
    }
    if (opts.q) {
      const like = `%${opts.q}%`;
      params.push(like);
      where.push(`(e.title ILIKE $${params.length} OR e.summary ILIKE $${params.length} OR e.slug ILIKE $${params.length} OR e.tags::text ILIKE $${params.length})`);
    }
    const whereSql = where.join(' AND ');
    const countRows = (await this.sql.unsafe(
      `SELECT count(*)::int AS total FROM extensions e LEFT JOIN users u ON u.id = e.author_id WHERE ${whereSql}`,
      params,
    )) as any[];
    const total = Number(countRows[0]?.total ?? 0);
    const order = SORTS[opts.sort ?? 'downloads'] ?? SORTS.downloads;
    const offset = (opts.page - 1) * opts.perPage;
    const rows = (await this.sql.unsafe(
      `SELECT ${EXT_COLS} FROM extensions e LEFT JOIN users u ON u.id = e.author_id WHERE ${whereSql} ORDER BY ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, opts.perPage, offset],
    )) as any[];
    return { items: rows.map(extFromRow), total };
  }

  async latestReleasesByExtension(extensionIds: string[]) {
    const out = new Map<string, ReleaseRow>();
    if (!extensionIds.length) return out;
    const rows = (await this.sql.unsafe(
      `SELECT DISTINCT ON (extension_id) * FROM releases
       WHERE extension_id = ANY($1::uuid[]) ORDER BY extension_id, published_at DESC`,
      [extensionIds],
    )) as any[];
    for (const r of rows) {
      const rel = releaseFromRow(r);
      out.set(rel.extensionId, rel);
    }
    return out;
  }

  async getBySlug(slug: string) {
    const rows = (await this.sql.unsafe(
      `SELECT ${EXT_COLS} FROM extensions e LEFT JOIN users u ON u.id = e.author_id WHERE e.slug = $1`, [slug],
    )) as any[];
    if (!rows.length) return null;
    const ext = extFromRow(rows[0]);
    const rels = (await this.sql.unsafe(
      'SELECT * FROM releases WHERE extension_id = $1 ORDER BY published_at DESC', [ext.id],
    )) as any[];
    return { ext, releases: rels.map(releaseFromRow) };
  }

  async getRelease(slug: string, tag: string) {
    const rows = (await this.sql.unsafe(
      `SELECT ${EXT_COLS} FROM extensions e LEFT JOIN users u ON u.id = e.author_id WHERE e.slug = $1`, [slug],
    )) as any[];
    if (!rows.length) return null;
    const ext = extFromRow(rows[0]);
    const rels = (await this.sql.unsafe(
      'SELECT * FROM releases WHERE extension_id = $1 AND tag = $2', [ext.id, tag],
    )) as any[];
    return rels.length ? { ext, release: releaseFromRow(rels[0]) } : null;
  }

  async recordDownload(extensionId: string, ipHash: string, day: string): Promise<void> {
    await this.sql.unsafe(
      `INSERT INTO downloads_daily (extension_id, day, ip_hash, count) VALUES ($1, $2::date, $3, 1)
       ON CONFLICT (extension_id, day, ip_hash) DO UPDATE SET count = downloads_daily.count + 1`,
      [extensionId, day, ipHash],
    );
    await this.sql.unsafe('UPDATE extensions SET downloads = downloads + 1 WHERE id = $1', [extensionId]);
  }

  async getSetting(key: string): Promise<unknown | null> {
    const rows = (await this.sql.unsafe('SELECT value FROM settings WHERE key = $1', [key])) as any[];
    return rows.length ? rows[0].value : null;
  }

  async listSyncTargets(): Promise<ExtensionRow[]> {
    const rows = (await this.sql.unsafe(
      `SELECT ${EXT_COLS} FROM extensions e LEFT JOIN users u ON u.id = e.author_id
       WHERE e.builtin = false AND e.status IN ('pending', 'published') AND e.blocked_reason IS NULL`,
    )) as any[];
    return rows.map(extFromRow);
  }

  async setRepoId(extensionId: string, repoId: string): Promise<void> {
    await this.sql.unsafe('UPDATE extensions SET repo_id = $2 WHERE id = $1', [extensionId, repoId]);
  }

  async setBlockedReason(extensionId: string, reason: string | null): Promise<void> {
    await this.sql.unsafe('UPDATE extensions SET blocked_reason = $2 WHERE id = $1', [extensionId, reason]);
  }

  async insertRelease(input: InsertReleaseInput): Promise<'inserted' | 'exists'> {
    const published = input.publishedAt instanceof Date ? input.publishedAt.toISOString() : String(input.publishedAt);
    const rows = (await this.sql.unsafe(
      `INSERT INTO releases (id, extension_id, tag, version, sha, notes, source_type, source_url, sha256, published_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz)
       ON CONFLICT (extension_id, tag) DO NOTHING RETURNING id`,
      [crypto.randomUUID(), input.extensionId, input.tag, input.version, input.sha, input.notes,
       input.sourceType, input.sourceUrl, input.sha256, published],
    )) as any[];
    return rows.length ? 'inserted' : 'exists';
  }

  async setPreviewData(extensionId: string, data: ExtensionRow['previewData']): Promise<void> {
    await this.sql.unsafe(
      'UPDATE extensions SET preview_data = $2::jsonb WHERE id = $1',
      [extensionId, data ? JSON.stringify(data) : null],
    );
  }

  async categoryCounts(): Promise<Map<string, number>> {
    const rows = (await this.sql.unsafe(
      `SELECT category, count(*)::int AS n FROM extensions WHERE status = 'published' GROUP BY category`,
    )) as any[];
    return new Map(rows.map((r) => [String(r.category), Number(r.n)]));
  }

  async deleteReleasesNotIn(extensionId: string, tags: string[]): Promise<number> {
    if (!tags.length) return 0;
    const rows = (await this.sql.unsafe(
      'DELETE FROM releases WHERE extension_id = $1 AND tag <> ALL($2::text[]) RETURNING id',
      [extensionId, tags],
    )) as any[];
    return rows.length;
  }

  async upsertBuiltin(row: SeedExtensionRow): Promise<void> {
    await this.sql.unsafe(
      `INSERT INTO extensions (id, slug, title, summary, description, category, tags, author_name,
         homepage, license, engine, os, permissions, repo_url, repo_host, preview_data, builtin, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16::jsonb,true,'published',now())
       ON CONFLICT (slug) DO UPDATE SET
         title = EXCLUDED.title, summary = EXCLUDED.summary, description = EXCLUDED.description,
         category = EXCLUDED.category, tags = EXCLUDED.tags, author_name = EXCLUDED.author_name,
         homepage = EXCLUDED.homepage, license = EXCLUDED.license, engine = EXCLUDED.engine,
         os = EXCLUDED.os, permissions = EXCLUDED.permissions, repo_url = EXCLUDED.repo_url,
         repo_host = EXCLUDED.repo_host, preview_data = EXCLUDED.preview_data,
         builtin = true, status = 'published', updated_at = now()`,
      [crypto.randomUUID(), row.slug, row.title, row.summary, row.description, row.category,
       JSON.stringify(row.tags), row.authorName, row.homepage, row.license, row.engine,
       JSON.stringify(row.os), JSON.stringify(row.permissions), row.repoUrl, row.repoHost,
       row.previewData ? JSON.stringify(row.previewData) : null],
    );
  }
}
