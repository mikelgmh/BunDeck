/**
 * Repositorio en memoria para tests (y desarrollo sin Postgres): implementa
 * la misma interfaz y semántica que `repo-pg.ts` sin tocar red ni disco.
 */
import type {
  ExtensionRow, InsertReleaseInput, ListExtensionsOpts, MarketplaceRepo,
  ReleaseRow, SeedExtensionRow,
} from './repo';

let seq = 0;
const uid = (prefix: string) => `${prefix}-${++seq}`;

export class FakeRepo implements MarketplaceRepo {
  extensions: ExtensionRow[] = [];
  releases: ReleaseRow[] = [];
  settings = new Map<string, unknown>();
  downloads = new Map<string, number>(); // `${extId}|${day}|${ipHash}` -> count
  healthy = true;
  appliedMigrations: string[] = [];

  constructor(seed?: { extensions?: ExtensionRow[]; releases?: ReleaseRow[]; settings?: Record<string, unknown> }) {
    this.extensions = [...(seed?.extensions ?? [])];
    this.releases = [...(seed?.releases ?? [])];
    for (const [k, v] of Object.entries(seed?.settings ?? {})) this.settings.set(k, v);
  }

  // --- helpers de tests -----------------------------------------------------
  addExtension(ext: Partial<ExtensionRow> & { slug: string }): ExtensionRow {
    const row = {
      id: uid('ext'), title: ext.slug, summary: '', description: '', category: 'other',
      tags: [], images: [], logo: null, youtubeId: null, homepage: null, license: null,
      engine: null, os: [], permissions: [], dependencies: [], repoUrl: '', repoHost: null,
      repoId: null, builtin: false, authorId: null, authorName: null, authorUsername: null,
      status: 'published' as const, blockedReason: null, notice: null, noticeLevel: 'info',
      downloads: 0, likes: 0, previewData: null, createdAt: new Date(), updatedAt: new Date(),
      ...ext,
    } satisfies ExtensionRow;
    this.extensions.push(row);
    return row;
  }

  addRelease(extId: string, rel: Partial<ReleaseRow> & { tag: string }): ReleaseRow {
    const row = {
      id: uid('rel'), extensionId: extId, version: rel.tag.replace(/^v/, ''), sha: null,
      notes: '', sourceType: 'git' as const, sourceUrl: null, sha256: null,
      publishedAt: new Date(), firstSeenAt: new Date(), ...rel,
    } satisfies ReleaseRow;
    this.releases.push(row);
    return row;
  }

  // --- MarketplaceRepo ------------------------------------------------------
  async health(): Promise<boolean> { return this.healthy; }

  async applyMigrations(): Promise<string[]> { return [...this.appliedMigrations]; }

  async listExtensions(opts: ListExtensionsOpts): Promise<{ items: ExtensionRow[]; total: number }> {
    let rows = this.extensions.filter((e) => e.status === 'published');
    if (opts.category) rows = rows.filter((e) => e.category === opts.category);
    if (opts.source === 'builtin') rows = rows.filter((e) => e.builtin);
    if (opts.source === 'community') rows = rows.filter((e) => !e.builtin);
    if (opts.author) {
      rows = rows.filter((e) => e.authorName === opts.author || e.authorUsername === opts.author || e.authorId === opts.author);
    }
    if (opts.q) {
      const needle = opts.q.toLowerCase();
      rows = rows.filter((e) =>
        `${e.title} ${e.summary} ${e.slug} ${e.tags.join(' ')}`.toLowerCase().includes(needle));
    }
    const byDate = (a: ExtensionRow, b: ExtensionRow) =>
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    rows.sort((a, b) => {
      switch (opts.sort) {
        case 'likes': return b.likes - a.likes || b.downloads - a.downloads;
        case 'updated': return byDate(a, b);
        case 'new': return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        default: return b.downloads - a.downloads || b.likes - a.likes;
      }
    });
    const total = rows.length;
    const start = (opts.page - 1) * opts.perPage;
    return { items: rows.slice(start, start + opts.perPage), total };
  }

  async latestReleasesByExtension(extensionIds: string[]) {
    const out = new Map<string, ReleaseRow>();
    for (const id of extensionIds) {
      const rels = this.releases.filter((r) => r.extensionId === id)
        .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
      if (rels[0]) out.set(id, rels[0]);
    }
    return out;
  }

  async getBySlug(slug: string) {
    const ext = this.extensions.find((e) => e.slug === slug);
    if (!ext) return null;
    const releases = this.releases
      .filter((r) => r.extensionId === ext.id)
      .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
    return { ext, releases };
  }

  async getRelease(slug: string, tag: string) {
    const ext = this.extensions.find((e) => e.slug === slug);
    if (!ext) return null;
    const release = this.releases.find((r) => r.extensionId === ext.id && r.tag === tag);
    return release ? { ext, release } : null;
  }

  async recordDownload(extensionId: string, ipHash: string, day: string): Promise<void> {
    const key = `${extensionId}|${day}|${ipHash}`;
    this.downloads.set(key, (this.downloads.get(key) ?? 0) + 1);
    const ext = this.extensions.find((e) => e.id === extensionId);
    if (ext) ext.downloads++;
  }

  downloadCount(extensionId: string, day: string, ipHash: string): number {
    return this.downloads.get(`${extensionId}|${day}|${ipHash}`) ?? 0;
  }

  async getSetting(key: string): Promise<unknown | null> {
    return this.settings.has(key) ? this.settings.get(key) : null;
  }

  async listSyncTargets(): Promise<ExtensionRow[]> {
    return this.extensions.filter((e) =>
      !e.builtin && (e.status === 'pending' || e.status === 'published') && !e.blockedReason);
  }

  async setRepoId(extensionId: string, repoId: string): Promise<void> {
    const ext = this.extensions.find((e) => e.id === extensionId);
    if (ext) ext.repoId = repoId;
  }

  async setBlockedReason(extensionId: string, reason: string | null): Promise<void> {
    const ext = this.extensions.find((e) => e.id === extensionId);
    if (ext) ext.blockedReason = reason;
  }

  async insertRelease(input: InsertReleaseInput): Promise<'inserted' | 'exists'> {
    if (this.releases.some((r) => r.extensionId === input.extensionId && r.tag === input.tag)) return 'exists';
    this.releases.push({
      id: uid('rel'), ...input, firstSeenAt: new Date(),
    });
    return 'inserted';
  }

  async setPreviewData(extensionId: string, data: ExtensionRow['previewData']): Promise<void> {
    const ext = this.extensions.find((e) => e.id === extensionId);
    if (ext) ext.previewData = data ?? null;
  }

  async categoryCounts(): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const e of this.extensions) {
      if (e.status !== 'published') continue;
      out.set(e.category, (out.get(e.category) ?? 0) + 1);
    }
    return out;
  }

  async deleteReleasesNotIn(extensionId: string, tags: string[]): Promise<number> {
    const keep = new Set(tags);
    const before = this.releases.length;
    this.releases = this.releases.filter((r) => !(r.extensionId === extensionId && !keep.has(r.tag)));
    return before - this.releases.length;
  }

  async upsertBuiltin(row: SeedExtensionRow): Promise<void> {
    const existing = this.extensions.find((e) => e.slug === row.slug);
    if (!existing) {
      this.addExtension({ ...row, builtin: true, status: 'published' });
      return;
    }
    Object.assign(existing, {
      title: row.title, summary: row.summary, description: row.description,
      category: row.category, tags: row.tags, authorName: row.authorName,
      homepage: row.homepage, license: row.license, engine: row.engine,
      os: row.os, permissions: row.permissions, repoUrl: row.repoUrl,
      repoHost: row.repoHost, builtin: true, status: 'published',
      previewData: row.previewData ?? null,
      updatedAt: new Date(),
    });
  }
}
