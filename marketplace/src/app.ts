/**
 * HTTP del marketplace (patrón Bun.serve fino como site/server.ts): router por
 * segmentos sobre `Request`/`Response` de Bun, sin framework. La factoría
 * `createApp` recibe el repositorio por interfaz (tests con fake en memoria).
 */
import type { ExtensionRow, MarketplaceRepo, ReleaseRow } from './repo';
import { blockedReasonOf, isBlocked } from './repo';
import { archiveUrl, parseRepoUrl } from './repos';
import { compareSemver, parseSemver, semverInRange } from './semver';
import type { SyncSummary } from './sync';

export const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;

export interface AppOpts {
  repo: MarketplaceRepo;
  version: string;
  adminToken?: string;
  publicBaseUrl?: string;
  latestAppVersion?: string;
  /** Reloj inyectable para el throttle de descargas (tests). */
  now?: () => number;
  /** Runner de sync para POST /admin/sync (lo cablea server.ts). */
  syncRunner?: () => Promise<SyncSummary>;
}

type Break = { from: string; to: string; message: string };

function json(data: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60', ...(init?.headers ?? {}) },
  });
}

function fail(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, { status });
}

const notFound = () => fail(404, 'not_found', 'Extension not found');

function iso(v: Date | string): string {
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(+d) ? new Date(0).toISOString() : d.toISOString();
}

function sortReleasesDesc(releases: ReleaseRow[]): ReleaseRow[] {
  return [...releases].sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
}

export function buildInstallInfo(
  ext: ExtensionRow,
  releasesIn: ReleaseRow[],
  breaks: Break[],
  appVersion: string | null,
  publicBaseUrl: string,
) {
  const releases = sortReleasesDesc(releasesIn).map((r) => releaseToApi(ext, r, publicBaseUrl));
  const sorted = sortReleasesDesc(releasesIn);
  const latest = ext.builtin ? null : (releases[0] ?? null);
  let compatible = true;
  let warning: { level: 'info' | 'warning' | 'danger'; text: string } | null = null;
  let recommended = latest;

  const app = appVersion && parseSemver(appVersion) ? appVersion : null;
  if (app && !ext.builtin && sorted.length) {
    const broken = breaks.filter((b) => semverInRange(app, String(b.from), String(b.to)));
    if (broken.length) {
      compatible = false;
      warning = { level: 'danger', text: String(broken[0].message ?? 'Esta version de BunDeck tiene un problema conocido con esta extension.') };
      const minFrom = broken.map((b) => String(b.from)).sort((a, b) => (compareSemver(a, b) ?? 0))[0];
      const fitIdx = sorted.findIndex((r) => (compareSemver(r.version, minFrom) ?? 1) < 0);
      recommended = fitIdx >= 0 ? releases[fitIdx] : latest;
    }
  }

  return {
    slug: ext.slug,
    builtin: ext.builtin,
    blocked: isBlocked(ext) ? { reason: blockedReasonOf(ext) } : null,
    latest,
    recommended,
    compatible,
    warning,
    dependencies: (ext.dependencies ?? []).map((d) => ({
      slug: d.slug,
      installed: null,
      url: publicExtensionUrl(d.slug, publicBaseUrl),
    })),
    releases: ext.builtin ? [] : releases,
  };
}

function publicExtensionUrl(slug: string, publicBaseUrl: string): string {
  const base = publicBaseUrl.replace(/\/$/, '');
  return `${base}/extensions/${encodeURIComponent(slug)}`;
}

function releaseToApi(ext: ExtensionRow, r: ReleaseRow, publicBaseUrl: string) {
  const base = publicBaseUrl.replace(/\/$/, '');
  const source = r.sourceType === 'zip'
    ? {
        type: 'zip' as const,
        url: `${base}/api/v1/extensions/${encodeURIComponent(ext.slug)}/download/${encodeURIComponent(r.tag)}`,
        sha256: r.sha256,
      }
    : {
        type: 'git' as const,
        url: ext.repoUrl,
        ref: r.tag,
        commit: r.sha,
      };
  return {
    tag: r.tag, version: r.version, sha: r.sha, notes: r.notes,
    publishedAt: iso(r.publishedAt), source,
  };
}

function extensionCard(ext: ExtensionRow, releases: ReleaseRow[], publicBaseUrl: string) {
  const sorted = sortReleasesDesc(releases);
  const latest = sorted[0] ?? null;
  return {
    slug: ext.slug,
    title: ext.title,
    summary: ext.summary,
    logo: ext.logo,
    author: ext.authorName ?? ext.authorUsername ?? null,
    category: ext.category,
    tags: ext.tags ?? [],
    builtin: ext.builtin,
    version: latest?.version ?? null,
    downloads: ext.downloads,
    likes: ext.likes,
    updated_at: latest ? iso(latest.publishedAt) : iso(ext.updatedAt),
    url: publicExtensionUrl(ext.slug, publicBaseUrl),
  };
}

export function createApp(opts: AppOpts) {
  const { repo } = opts;
  const publicBaseUrl = opts.publicBaseUrl ?? '';
  const now = opts.now ?? (() => Date.now());
  // Throttle de descargas en memoria: max. 1 conteo/hora por (extension, IP).
  // En BD solo queda el agregado diario con ip_hash (nunca la IP en claro).
  const downloadThrottle = new Map<string, number>();

  async function health(): Promise<Response> {
    const db = await repo.health().catch(() => false);
    if (!db) return fail(503, 'db_unavailable', 'Database unavailable');
    return json({ ok: true, version: opts.version, db: true });
  }

  async function listExtensions(url: URL): Promise<Response> {
    const sp = url.searchParams;
    const page = Math.max(1, Number(sp.get('page')) || 1);
    const perPage = Math.min(100, Math.max(1, Number(sp.get('perPage')) || 24));
    const sourceRaw = sp.get('source');
    const source = sourceRaw === 'builtin' || sourceRaw === 'community' ? sourceRaw : 'all';
    const sortRaw = sp.get('sort');
    const sort = (['downloads', 'likes', 'updated', 'new'] as const).find((s) => s === sortRaw) ?? 'downloads';
    const { items, total } = await repo.listExtensions({
      q: sp.get('q')?.trim().slice(0, 80) || undefined,
      category: sp.get('category') || undefined,
      source,
      author: sp.get('author') || undefined,
      sort,
      page,
      perPage,
    });
    const latestById = await repo.latestReleasesByExtension(items.map((e) => e.id));
    const cards = items.map((ext) => {
      const latest = latestById.get(ext.id);
      return extensionCard(ext, ext.builtin ? [] : (latest ? [latest] : []), publicBaseUrl);
    });
    return json({ items: cards, total, page, perPage });
  }

  async function extensionDetail(slug: string): Promise<Response> {
    if (!SLUG_RE.test(slug)) return notFound();
    const found = await repo.getBySlug(slug);
    if (!found || found.ext.status !== 'published') return notFound();
    const { ext, releases } = found;
    return json({
      ...extensionCard(ext, releases, publicBaseUrl),
      description: ext.description,
      homepage: ext.homepage,
      repository: ext.repoUrl,
      license: ext.license,
      engine: ext.engine,
      os: ext.os ?? [],
      permissions: ext.permissions ?? [],
      images: ext.images ?? [],
      dependencies: (ext.dependencies ?? []).map((d) => ({ slug: d.slug })),
      releases: ext.builtin ? [] : sortReleasesDesc(releases).map((r) => releaseToApi(ext, r, publicBaseUrl)),
      // T3 (aditivo): preview viva de ficha; null si no hay nada presentable.
      preview: ext.previewData ?? null,
      blocked: isBlocked(ext) ? { reason: blockedReasonOf(ext) } : null,
      notice: ext.notice ? { level: ext.noticeLevel, text: ext.notice } : null,
    });
  }

  async function installInfo(slug: string, url: URL): Promise<Response> {
    if (!SLUG_RE.test(slug)) return notFound();
    const found = await repo.getBySlug(slug);
    if (!found || found.ext.status !== 'published') return notFound();
    const breaksRaw = await repo.getSetting('api_breaks').catch(() => null);
    const breaks: Break[] = Array.isArray(breaksRaw) ? (breaksRaw as Break[]) : [];
    const appVersion = url.searchParams.get('appVersion');
    return json(buildInstallInfo(found.ext, found.releases, breaks, appVersion, publicBaseUrl));
  }

  async function download(slug: string, tag: string, req: Request): Promise<Response> {
    if (!SLUG_RE.test(slug)) return notFound();
    const found = await repo.getRelease(slug, tag);
    if (!found || found.ext.status !== 'published') return notFound();
    const { ext, release } = found;
    if (isBlocked(ext)) {
      return fail(403, 'blocked', `Downloads are paused: ${blockedReasonOf(ext) ?? 'blocked'}`);
    }
    let target: string | null = null;
    if (release.sourceType === 'zip') {
      target = release.sourceUrl;
    } else {
      const parsed = parseRepoUrl(ext.repoUrl);
      target = parsed ? archiveUrl(parsed, release.tag, release.sha) : null;
    }
    if (!target) return notFound();

    const ip = (req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown');
    const ipHash = new Bun.CryptoHasher('sha256').update(ip).digest('hex');
    const throttleKey = `${ext.id}:${ipHash}`;
    const t = now();
    const last = downloadThrottle.get(throttleKey);
    if (last === undefined || t - last >= 3_600_000) {
      downloadThrottle.set(throttleKey, t);
      const day = new Date(t).toISOString().slice(0, 10);
      await repo.recordDownload(ext.id, ipHash, day).catch(() => {});
    }
    return new Response(null, { status: 302, headers: { location: target, 'cache-control': 'no-store' } });
  }

  async function latestJson(): Promise<Response> {
    const fromSetting = await repo.getSetting('latest_app_version').catch(() => null);
    const version = opts.latestAppVersion ?? (typeof fromSetting === 'string' ? fromSetting : null);
    const base = publicBaseUrl.replace(/\/$/, '');
    return json({ version, url: `${base}/download` });
  }

  async function adminSync(req: Request): Promise<Response> {
    if (!opts.adminToken || !opts.syncRunner) {
      return fail(503, 'admin_not_configured', 'Admin sync is not configured (ADMIN_TOKEN missing)');
    }
    if (req.headers.get('authorization') !== `Bearer ${opts.adminToken}`) {
      return fail(401, 'unauthorized', 'Invalid admin token');
    }
    const summary = await opts.syncRunner();
    return json(summary);
  }

  return async function fetchHandler(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (path === '/health' || path === '/') return await health();
      if (path === '/api/v1/latest.json' && req.method === 'GET') return await latestJson();
      if (path === '/admin/sync' && req.method === 'POST') return await adminSync(req);

      const seg = path.split('/').filter(Boolean).map((s) => {
        try { return decodeURIComponent(s); } catch { return s; }
      });
      // /api/v1/extensions[/:slug[/install-info|/download/:tag]]
      if (seg[0] === 'api' && seg[1] === 'v1' && seg[2] === 'extensions') {
        if (seg.length === 3 && req.method === 'GET') return await listExtensions(url);
        if (seg.length === 4 && req.method === 'GET') return await extensionDetail(seg[3]);
        if (seg.length === 5 && seg[4] === 'install-info' && req.method === 'GET') return await installInfo(seg[3], url);
        if (seg.length === 6 && seg[4] === 'download' && req.method === 'GET') return await download(seg[3], seg[5], req);
      }
      return notFound();
    } catch (e) {
      return fail(500, 'internal', e instanceof Error ? e.message : 'Internal error');
    }
  };
}
