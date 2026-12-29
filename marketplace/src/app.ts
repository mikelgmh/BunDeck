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
import {
  PAGES_CSP, pickLang, renderCatalogPage, renderErrorPage, renderExtensionPage,
  renderHomePage, robotsTxt, sitemapXml, type CardVM,
} from './web-pages';
import { extname, join, resolve, sep } from 'node:path';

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
  /** Directorio con el build de web/ para servir /demo y /_astro (T3). */
  demoDistDir?: string;
  /** URL del sitio público (site/) para el enlace de builtins en la ficha. */
  siteUrl?: string;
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

  // --- Páginas públicas (T3.2) -------------------------------------------------
  const htmlRes = (body: string, status = 200) => new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=60',
      'content-security-policy': PAGES_CSP,
    },
  });

  const selfPathOf = (url: URL) => {
    const u = new URL(url.toString());
    u.searchParams.delete('lang');
    const qs = u.searchParams.toString();
    return `${u.pathname}${qs ? `?${qs}` : ''}`;
  };

  const shellOptsFor = (req: Request, url: URL) => ({
    lang: pickLang(url, req),
    base: publicBaseUrl,
    selfPath: selfPathOf(url),
  });

  const toCard = (ext: ExtensionRow, latest: ReleaseRow | undefined): CardVM => ({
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
    updatedAt: latest ? iso(latest.publishedAt) : iso(ext.updatedAt),
    url: `/extensions/${encodeURIComponent(ext.slug)}`,
  });

  async function catalogPage(req: Request, url: URL): Promise<Response> {
    const sp = url.searchParams;
    const page = Math.max(1, Number(sp.get('page')) || 1);
    const perPage = 24;
    const sourceRaw = sp.get('source');
    const source = sourceRaw === 'builtin' || sourceRaw === 'community' ? sourceRaw : 'all';
    const sortRaw = sp.get('sort');
    const sort = (['downloads', 'likes', 'updated', 'new'] as const).find((s) => s === sortRaw) ?? 'downloads';
    let data: Awaited<ReturnType<typeof repo.listExtensions>>;
    let latestById: Map<string, ReleaseRow>;
    let counts: Map<string, number>;
    try {
      data = await repo.listExtensions({
        q: sp.get('q')?.trim().slice(0, 80) || undefined,
        category: sp.get('category') || undefined,
        source, sort, page, perPage,
      });
      latestById = await repo.latestReleasesByExtension(data.items.map((e) => e.id));
      counts = await repo.categoryCounts();
    } catch {
      return htmlRes(renderErrorPage(503, shellOptsFor(req, url)), 503);
    }
    const cards = data.items.map((e) => toCard(e, e.builtin ? undefined : latestById.get(e.id)));
    const spotlight = !sp.get('q') && !sp.get('category') && source === 'all' && sort === 'downloads' && page === 1 && cards[0]
      ? cards[0] : null;
    return htmlRes(renderCatalogPage({
      cards,
      total: data.total,
      page,
      perPage,
      pages: Math.max(1, Math.ceil(data.total / perPage)),
      q: sp.get('q')?.trim().slice(0, 80) ?? '',
      category: sp.get('category') ?? '',
      source,
      sort,
      categories: [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([id, count]) => ({ id, count })),
      spotlight,
    }, shellOptsFor(req, url)));
  }

  function parentOrigin(req: Request): string {
    try {
      return publicBaseUrl ? new URL(publicBaseUrl).origin : new URL(req.url).origin;
    } catch { return new URL(req.url).origin; }
  }

  async function extensionPage(slug: string, req: Request, url: URL): Promise<Response> {
    const shellOpts = shellOptsFor(req, url);
    if (!SLUG_RE.test(slug)) return htmlRes(renderErrorPage(404, shellOpts), 404);
    let found: Awaited<ReturnType<typeof repo.getBySlug>>;
    try {
      found = await repo.getBySlug(slug);
    } catch {
      return htmlRes(renderErrorPage(503, shellOpts), 503);
    }
    if (!found || found.ext.status !== 'published') return htmlRes(renderErrorPage(404, shellOpts), 404);
    const { ext, releases } = found;
    const appParam = url.searchParams.get('app');
    const appVersion = appParam && parseSemver(appParam) ? appParam : null;
    const breaksRaw = await repo.getSetting('api_breaks').catch(() => null);
    const breaks: Break[] = Array.isArray(breaksRaw) ? (breaksRaw as Break[]) : [];
    const info = buildInstallInfo(ext, releases, breaks, appVersion, publicBaseUrl);
    const encSlug = encodeURIComponent(ext.slug);
    const deps = [];
    for (const d of ext.dependencies ?? []) {
      const depFound = await repo.getBySlug(d.slug).catch(() => null);
      deps.push({ slug: d.slug, title: depFound && depFound.ext.status === 'published' ? depFound.ext.title : null });
    }
    const sorted = sortReleasesDesc(releases);
    const recommendedTag = (info.recommended as any)?.tag ?? null;
    return htmlRes(renderExtensionPage({
      slug: ext.slug, title: ext.title, summary: ext.summary, description: ext.description,
      logo: ext.logo, author: ext.authorName ?? ext.authorUsername ?? null,
      category: ext.category, tags: ext.tags ?? [], builtin: ext.builtin,
      homepage: ext.homepage, repoUrl: ext.repoUrl, license: ext.license, engine: ext.engine,
      os: ext.os ?? [], permissions: ext.permissions ?? [], images: ext.images ?? [],
      youtubeId: ext.youtubeId, downloads: ext.downloads,
      latestVersion: sorted[0]?.version ?? null,
      updatedAt: iso(sorted[0]?.publishedAt ?? ext.updatedAt),
      releases: ext.builtin ? [] : sorted.map((r) => ({
        tag: r.tag, version: r.version, sha: r.sha, notes: r.notes,
        publishedAt: iso(r.publishedAt),
        downloadUrl: `${publicBaseUrl.replace(/\/$/, '')}/api/v1/extensions/${encSlug}/download/${encodeURIComponent(r.tag)}`,
      })),
      dependencies: deps,
      preview: ext.previewData ?? null,
      parentOrigin: parentOrigin(req),
      recommendedDownloadUrl: recommendedTag && !ext.builtin
        ? `${publicBaseUrl.replace(/\/$/, '')}/api/v1/extensions/${encSlug}/download/${encodeURIComponent(recommendedTag)}`
        : null,
      appVersion,
      installInfo: {
        compatible: info.compatible,
        warning: info.warning,
        latestTag: (info.latest as any)?.tag ?? null,
        recommendedTag,
      },
      blockedReason: isBlocked(ext) ? blockedReasonOf(ext) : null,
      notice: ext.notice ? { level: ext.noticeLevel, text: ext.notice } : null,
      siteUrl: opts.siteUrl ?? null,
    }, shellOpts));
  }

  async function homePage(req: Request, url: URL): Promise<Response> {
    const dbOk = await repo.health().catch(() => false);
    let total = 0;
    if (dbOk) {
      try { total = (await repo.listExtensions({ page: 1, perPage: 1 })).total; } catch { /* total 0 honesto */ }
    }
    return htmlRes(renderHomePage({ dbOk, total }, shellOptsFor(req, url)));
  }

  const STATIC_MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
    '.json': 'application/json', '.map': 'application/json', '.woff2': 'font/woff2',
  };

  async function serveStatic(root: string, rel: string): Promise<Response | null> {
    const rootRes = resolve(root);
    const abs = resolve(rootRes, rel);
    if (abs !== rootRes && !abs.startsWith(rootRes + sep)) return null;
    const file = Bun.file(abs);
    if (!(await file.exists())) return null;
    return new Response(file, {
      headers: {
        'content-type': STATIC_MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream',
        'content-security-policy': PAGES_CSP,
        'cache-control': 'public, max-age=300',
      },
    });
  }

  async function demoRoute(path: string): Promise<Response> {
    if (!opts.demoDistDir) return fail(404, 'demo_not_available', 'La preview demo no esta configurada (DEMO_DIST_DIR)');
    const rel = path === '/demo' || path === '/demo/' ? 'demo/index.html' : path.slice(1);
    const res = await serveStatic(opts.demoDistDir, rel);
    return res ?? fail(404, 'not_found', 'Demo asset not found');
  }

  async function ownAssetRoute(path: string): Promise<Response> {
    const res = await serveStatic(join(import.meta.dir, '..', 'public'), path.slice('/assets/'.length));
    return res ?? fail(404, 'not_found', 'Asset not found');
  }

  async function sitemapPage(req: Request): Promise<Response> {
    const absoluteBase = (publicBaseUrl || new URL(req.url).origin).replace(/\/$/, '');
    const entries: Array<{ loc: string; lastmod?: string }> = [
      { loc: `${absoluteBase}/extensions` },
    ];
    try {
      for (let page = 1; entries.length <= 1001; page++) {
        const { items, total } = await repo.listExtensions({ sort: 'updated', page, perPage: 100 });
        for (const e of items) {
          entries.push({ loc: `${absoluteBase}/extensions/${encodeURIComponent(e.slug)}`, lastmod: iso(e.updatedAt).slice(0, 10) });
        }
        if (items.length < 100 || entries.length - 1 >= total) break;
      }
    } catch { /* sitemap parcial honesto sin la BD */ }
    return new Response(sitemapXml(entries), {
      headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=300' },
    });
  }

  return async function fetchHandler(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (path === '/health') return await health();
      if (path === '/' && req.method === 'GET') return await homePage(req, url);
      if (path === '/extensions' && req.method === 'GET') return await catalogPage(req, url);
      if (path === '/sitemap.xml' && req.method === 'GET') return await sitemapPage(req);
      if (path === '/robots.txt' && req.method === 'GET') {
        const absoluteBase = (publicBaseUrl || new URL(req.url).origin).replace(/\/$/, '');
        return new Response(robotsTxt(absoluteBase), {
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' },
        });
      }
      if ((path === '/demo' || path === '/demo/' || path.startsWith('/_astro/')) && req.method === 'GET') {
        return await demoRoute(path);
      }
      if (path.startsWith('/assets/') && req.method === 'GET') return await ownAssetRoute(path);
      if (path === '/api/v1/latest.json' && req.method === 'GET') return await latestJson();
      if (path === '/admin/sync' && req.method === 'POST') return await adminSync(req);

      const seg = path.split('/').filter(Boolean).map((s) => {
        try { return decodeURIComponent(s); } catch { return s; }
      });
      // Página pública de ficha: /extensions/:slug (la API vive en /api/v1/…)
      if (seg[0] === 'extensions' && seg.length === 2 && req.method === 'GET') {
        return await extensionPage(seg[1], req, url);
      }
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
