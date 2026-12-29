/**
 * Páginas públicas del marketplace (T3.2): HTML renderizado en servidor, sin
 * framework. TODO valor dinámico pasa por escapeHtml; las URLs de imagen solo
 * se aceptan https. La crome va en es/en (?lang= o Accept-Language, defecto
 * es); el contenido de terceros se muestra en su idioma tal cual.
 */
import { escapeHtml, renderMarkdown } from './markdown';
import type { PreviewData } from './preview';

export const PAGES_CSP =
  "default-src 'self'; img-src https: data:; frame-src 'self'; script-src 'self'; " +
  "style-src 'self' 'unsafe-inline'; base-uri 'self'; form-action 'self'";

export type Lang = 'es' | 'en';

const STR = {
  es: {
    catalog: 'Extensiones', home: 'Inicio', search: 'Buscar extensiones…', searchBtn: 'Buscar',
    all: 'Todas', builtin: 'Incluidas', community: 'Comunidad',
    sortDownloads: 'Más descargadas', sortLikes: 'Más gustadas', sortUpdated: 'Actualizadas', sortNew: 'Nuevas',
    noResults: 'Sin resultados con esos filtros.', clear: 'Limpiar filtros',
    previous: 'Anterior', next: 'Siguiente', pageOf: 'Página {p} de {n}',
    downloads: 'descargas', by: 'de', preview: 'Vista previa',
    installTitle: 'Instalar en BunDeck', installHint: 'Requiere la app abierta en este equipo.',
    installStep1: 'Abre BunDeck en este equipo.',
    installStep2: 'En Ajustes → Plugins → GitHub/URL, pega la URL de descarga; o arrastra el archivo .zip a la pestaña de instalados.',
    installStep3: 'El plugin se valida y se activa en tu equipo; los permisos se confirman ahí.',
    copyDownload: 'Copiar URL de descarga', comesWith: 'Viene con BunDeck',
    versions: 'Versiones', download: 'Descargar', latest: 'última', recommended: 'recomendada',
    compatibility: 'Compatibilidad', appVersion: 'Tu versión de BunDeck', check: 'Comprobar',
    compatibleOk: 'Compatible con tu versión.', incompatible: 'Incompatible con tu versión.',
    dependencies: 'Necesita también', facts: 'Detalles', version: 'Versión', engine: 'Motor (engine)',
    os: 'Sistemas', permissions: 'Permisos', license: 'Licencia', repo: 'Repositorio', author: 'Autor',
    updated: 'Actualizada', category: 'Categoría', source: 'Fuente', video: 'Vídeo',
    homeTitle: 'Extensiones para BunDeck', homeLede: 'Catálogo público de plugins para BunDeck.',
    healthOk: 'Servidor operativo', healthBad: 'Base de datos no disponible ahora mismo.',
    notFound: 'No encontrado', notFoundDetail: 'Esta página no existe o ya no está publicada.',
    dbDown: 'Servicio no disponible', dbDownDetail: 'La base de datos no responde ahora mismo. Inténtalo de nuevo en unos minutos.',
    spotlight: 'Destacada', totalCount: '{n} extensiones',
  },
  en: {
    catalog: 'Extensions', home: 'Home', search: 'Search extensions…', searchBtn: 'Search',
    all: 'All', builtin: 'Built in', community: 'Community',
    sortDownloads: 'Most downloaded', sortLikes: 'Most liked', sortUpdated: 'Recently updated', sortNew: 'Newest',
    noResults: 'No results with those filters.', clear: 'Clear filters',
    previous: 'Previous', next: 'Next', pageOf: 'Page {p} of {n}',
    downloads: 'downloads', by: 'by', preview: 'Preview',
    installTitle: 'Install in BunDeck', installHint: 'Requires the app open on this computer.',
    installStep1: 'Open BunDeck on this computer.',
    installStep2: 'In Settings → Plugins → GitHub/URL, paste the download URL; or drop the .zip file on the Installed tab.',
    installStep3: 'The plugin is validated and activated on your computer; permissions are confirmed there.',
    copyDownload: 'Copy download URL', comesWith: 'Comes with BunDeck',
    versions: 'Versions', download: 'Download', latest: 'latest', recommended: 'recommended',
    compatibility: 'Compatibility', appVersion: 'Your BunDeck version', check: 'Check',
    compatibleOk: 'Compatible with your version.', incompatible: 'Not compatible with your version.',
    dependencies: 'Also needs', facts: 'Details', version: 'Version', engine: 'Engine',
    os: 'Systems', permissions: 'Permissions', license: 'License', repo: 'Repository', author: 'Author',
    updated: 'Updated', category: 'Category', source: 'Source', video: 'Video',
    homeTitle: 'Extensions for BunDeck', homeLede: 'Public plugin catalog for BunDeck.',
    healthOk: 'Server operational', healthBad: 'Database unavailable right now.',
    notFound: 'Not found', notFoundDetail: 'This page does not exist or is no longer published.',
    dbDown: 'Unavailable', dbDownDetail: 'The database is not responding right now. Try again in a few minutes.',
    spotlight: 'Featured', totalCount: '{n} extensions',
  },
} as const;

export function pickLang(url: URL, req: Request): Lang {
  const q = url.searchParams.get('lang');
  if (q === 'en' || q === 'es') return q;
  const accept = req.headers.get('accept-language') ?? '';
  return accept.toLowerCase().startsWith('en') ? 'en' : 'es';
}

function httpsUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' ? v : null;
  } catch { return null; }
}

interface ShellOpts {
  lang: Lang;
  title: string;
  description?: string;
  base: string;
  /** Ruta actual sin `lang` para los enlaces de idioma. */
  selfPath: string;
}

function shell(opts: ShellOpts, body: string): string {
  const t = STR[opts.lang];
  const canonical = opts.base ? `${opts.base.replace(/\/$/, '')}${opts.selfPath}` : null;
  const langParam = (l: Lang) => {
    const sep = opts.selfPath.includes('?') ? '&' : '?';
    return `${opts.selfPath}${sep}lang=${l}`;
  };
  return `<!doctype html>
<html lang="${opts.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
${opts.description ? `<meta name="description" content="${escapeHtml(opts.description)}">` : ''}
${canonical ? `<link rel="canonical" href="${escapeHtml(canonical)}">` : ''}
${canonical ? `<meta property="og:url" content="${escapeHtml(canonical)}">` : ''}
<meta property="og:title" content="${escapeHtml(opts.title)}">
<meta property="og:type" content="website">
<link rel="stylesheet" href="/assets/marketplace.css">
</head>
<body>
<div class="mk-wrap">
<header class="mk-header">
  <a class="mk-brand" href="/">Bun<span>Deck</span> Marketplace</a>
  <nav class="mk-nav" aria-label="Marketplace">
    <a href="/extensions">${escapeHtml(t.catalog)}</a>
    <a href="${escapeHtml(langParam('es'))}" hreflang="es">ES</a>
    <a href="${escapeHtml(langParam('en'))}" hreflang="en">EN</a>
  </nav>
</header>
${body}
</div>
</body>
</html>`;
}

export interface CardVM {
  slug: string; title: string; summary: string; logo: string | null;
  author: string | null; category: string; tags: string[]; builtin: boolean;
  version: string | null; downloads: number; likes: number; updatedAt: string;
  url: string;
}

function cardHtml(t: (typeof STR)[Lang], c: CardVM): string {
  const logo = httpsUrl(c.logo);
  const initial = escapeHtml((c.title || '?').trim().charAt(0).toUpperCase() || '?');
  return `<a class="mk-card" href="${escapeHtml(c.url)}">
    <div class="mk-card-head">
      <span class="mk-logo" aria-hidden="true">${logo ? `<img src="${escapeHtml(logo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : initial}</span>
      <h3>${escapeHtml(c.title)}</h3>
    </div>
    ${c.summary ? `<p>${escapeHtml(c.summary)}</p>` : ''}
    <div class="mk-meta">
      ${c.builtin ? `<span class="mk-badge">${escapeHtml(t.builtin)}</span>` : ''}
      ${c.version ? `<span class="mk-badge">v${escapeHtml(c.version)}</span>` : ''}
      <span class="mk-badge">${escapeHtml(String(c.downloads))} ${escapeHtml(t.downloads)}</span>
      ${c.author ? `<span>${escapeHtml(t.by)} ${escapeHtml(c.author)}</span>` : ''}
    </div>
  </a>`;
}

export interface CatalogVM {
  cards: CardVM[];
  total: number; page: number; perPage: number; pages: number;
  q: string; category: string; source: string; sort: string;
  categories: Array<{ id: string; count: number }>;
  spotlight: CardVM | null;
}

export function renderCatalogPage(vm: CatalogVM, shellOpts: ShellOpts): string {
  const t = STR[shellOpts.lang];
  const hrefFor = (change: Record<string, string>) => {
    const params = new URLSearchParams();
    const merged = { q: vm.q, category: vm.category, source: vm.source === 'all' ? '' : vm.source, sort: vm.sort === 'downloads' ? '' : vm.sort, lang: shellOpts.lang === 'es' ? '' : 'en', ...change };
    for (const [k, v] of Object.entries(merged)) if (v) params.set(k, v);
    const qs = params.toString();
    return `/extensions${qs ? `?${qs}` : ''}`;
  };
  const spotlight = vm.spotlight && vm.page === 1 && !vm.q && !vm.category
    ? `<section class="mk-spotlight">
        <span class="mk-badge">${escapeHtml(t.spotlight)}</span>
        <h2><a href="${escapeHtml(vm.spotlight.url)}">${escapeHtml(vm.spotlight.title)}</a></h2>
        ${vm.spotlight.summary ? `<p>${escapeHtml(vm.spotlight.summary)}</p>` : ''}
      </section>`
    : '';
  const cards = vm.cards.length
    ? `<div class="mk-grid">${vm.cards.map((c) => cardHtml(t, c)).join('')}</div>`
    : `<p class="mk-empty">${escapeHtml(t.noResults)} <a href="/extensions">${escapeHtml(t.clear)}</a></p>`;
  const pager = vm.pages > 1
    ? `<nav class="mk-pager">
        ${vm.page > 1 ? `<a class="mk-btn" rel="prev" href="${escapeHtml(hrefFor({ page: String(vm.page - 1) }))}">${escapeHtml(t.previous)}</a>` : ''}
        <span>${escapeHtml(t.pageOf.replace('{p}', String(vm.page)).replace('{n}', String(vm.pages)))}</span>
        ${vm.page < vm.pages ? `<a class="mk-btn" rel="next" href="${escapeHtml(hrefFor({ page: String(vm.page + 1) }))}">${escapeHtml(t.next)}</a>` : ''}
      </nav>`
    : '';
  const body = `
<h1 class="mk-title">${escapeHtml(t.catalog)}</h1>
<p class="mk-lede">${escapeHtml(t.totalCount.replace('{n}', String(vm.total)))}</p>
${spotlight}
<form class="mk-search" method="get" action="/extensions" role="search">
  <input type="search" name="q" value="${escapeHtml(vm.q)}" placeholder="${escapeHtml(t.search)}" aria-label="${escapeHtml(t.search)}">
  ${vm.category ? `<input type="hidden" name="category" value="${escapeHtml(vm.category)}">` : ''}
  ${vm.source !== 'all' ? `<input type="hidden" name="source" value="${escapeHtml(vm.source)}">` : ''}
  <select name="sort" aria-label="Sort">
    ${[['downloads', t.sortDownloads], ['likes', t.sortLikes], ['updated', t.sortUpdated], ['new', t.sortNew]]
      .map(([v, l]) => `<option value="${v}"${vm.sort === v ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('')}
  </select>
  <button class="mk-btn" type="submit">${escapeHtml(t.searchBtn)}</button>
</form>
<div class="mk-chip-row" aria-label="${escapeHtml(t.category)}">
  <a class="mk-chip" href="${escapeHtml(hrefFor({ category: '' }))}"${!vm.category ? ' aria-current="true"' : ''}>${escapeHtml(t.all)}</a>
  ${vm.categories.map((c) => `<a class="mk-chip" href="${escapeHtml(hrefFor({ category: c.id }))}"${vm.category === c.id ? ' aria-current="true"' : ''}>${escapeHtml(c.id)} (${c.count})</a>`).join('')}
</div>
<div class="mk-chip-row" aria-label="${escapeHtml(t.source)}">
  ${[['all', t.all], ['builtin', t.builtin], ['community', t.community]]
    .map(([v, l]) => `<a class="mk-chip" href="${escapeHtml(hrefFor({ source: v === 'all' ? '' : v }))}"${vm.source === v ? ' aria-current="true"' : ''}>${escapeHtml(l)}</a>`).join('')}
</div>
${cards}
${pager}`;
  return shell({ ...shellOpts, title: `${t.catalog} — BunDeck Marketplace` }, body);
}

export interface ReleaseVM {
  tag: string; version: string; sha: string | null; notes: string;
  publishedAt: string; downloadUrl: string | null;
}

export interface ExtensionVM {
  slug: string; title: string; summary: string; description: string;
  logo: string | null; author: string | null; category: string; tags: string[];
  builtin: boolean; homepage: string | null; repoUrl: string; license: string | null;
  engine: string | null; os: string[]; permissions: string[]; images: string[];
  youtubeId: string | null; downloads: number;
  latestVersion: string | null; updatedAt: string;
  releases: ReleaseVM[];
  dependencies: Array<{ slug: string; title?: string | null }>;
  preview: PreviewData | null;
  parentOrigin: string;
  recommendedDownloadUrl: string | null;
  appVersion: string | null;
  installInfo: {
    compatible: boolean;
    warning: { level: string; text: string } | null;
    latestTag: string | null; recommendedTag: string | null;
  };
  blockedReason: string | null;
  notice: { level: string; text: string } | null;
  siteUrl: string | null;
}

function previewHtml(t: (typeof STR)[Lang], vm: ExtensionVM): string {
  const p = vm.preview;
  if (!p) return '';
  const size = p.size;
  const initial = escapeHtml((p.label || '?').trim().charAt(0).toUpperCase() || '?');
  const payload = p.kind === 'control'
    ? { kind: 'control', action: p.action, label: p.label }
    : { kind: 'widget', widget: p.widget };
  const payloadJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const demoSrc = `/demo/?parent=${encodeURIComponent(vm.parentOrigin)}`;
  return `<section aria-labelledby="preview-title">
    <h2 id="preview-title">${escapeHtml(t.preview)}</h2>
    <div class="mk-preview-stage" data-demo-stage style="aspect-ratio: ${size.w} / ${size.h}">
      <div class="mk-preview-still" aria-hidden="true">
        <span class="glyph">${initial}</span>
        <span>${escapeHtml(p.label)}</span>
        <span>${size.w}×${size.h}</span>
      </div>
      <iframe class="mk-preview-frame" data-demo-frame sandbox="allow-scripts" src="${escapeHtml(demoSrc)}" title="${escapeHtml(t.preview)}" loading="lazy"></iframe>
    </div>
    <script type="application/json" id="demo-payload">${payloadJson}</script>
    <script src="/assets/share-preview.js" defer></script>
  </section>`;
}

export function renderExtensionPage(vm: ExtensionVM, shellOpts: ShellOpts): string {
  const t = STR[shellOpts.lang];
  const logo = httpsUrl(vm.logo);
  const initial = escapeHtml((vm.title || '?').trim().charAt(0).toUpperCase() || '?');
  const gallery = vm.images.map(httpsUrl).filter((u): u is string => !!u)
    .map((u) => `<img src="${escapeHtml(u)}" alt="" loading="lazy" referrerpolicy="no-referrer">`).join('');
  const youtube = vm.youtubeId && /^[A-Za-z0-9_-]{6,}$/.test(vm.youtubeId)
    ? `<p><a href="https://www.youtube.com/watch?v=${escapeHtml(vm.youtubeId)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.video)}</a></p>`
    : '';
  const repoHref = httpsUrl(vm.repoUrl);
  const desc = vm.description.trim() ? renderMarkdown(vm.description) : (vm.summary ? `<p>${escapeHtml(vm.summary)}</p>` : '');
  const releases = vm.releases.length
    ? vm.releases.map((r, idx) => `<details${idx === 0 ? ' open' : ''}>
        <summary>v${escapeHtml(r.version)} <span class="mk-badge">${escapeHtml(r.tag)}</span> <time datetime="${escapeHtml(r.publishedAt)}">${escapeHtml(r.publishedAt.slice(0, 10))}</time>
        ${vm.installInfo.latestTag === r.tag ? `<span class="mk-badge">${escapeHtml(t.latest)}</span>` : ''}
        ${vm.installInfo.recommendedTag === r.tag ? `<span class="mk-badge">${escapeHtml(t.recommended)}</span>` : ''}</summary>
        ${r.notes.trim() ? `<div class="mk-prose">${renderMarkdown(r.notes)}</div>` : ''}
        ${r.downloadUrl ? `<p><a class="mk-btn" href="${escapeHtml(r.downloadUrl)}">${escapeHtml(t.download)} v${escapeHtml(r.version)}</a></p>` : ''}
      </details>`).join('')
    : '';
  const compat = `<div class="${vm.installInfo.compatible ? '' : 'mk-warn danger'}" data-cy="compat">
    <p>${escapeHtml(vm.installInfo.compatible ? t.compatibleOk : t.incompatible)}</p>
    ${vm.installInfo.warning ? `<p>${escapeHtml(vm.installInfo.warning.text)}</p>` : ''}
    <form method="get" action="">
      <label>${escapeHtml(t.appVersion)} <input type="text" name="app" value="${escapeHtml(vm.appVersion ?? '')}" placeholder="1.5.0" size="10"></label>
      <button class="mk-btn" type="submit">${escapeHtml(t.check)}</button>
    </form>
  </div>`;
  const deps = vm.dependencies.length
    ? `<section><h2>${escapeHtml(t.dependencies)}</h2><ul>${vm.dependencies.map((d) =>
        `<li><a href="/extensions/${escapeHtml(encodeURIComponent(d.slug))}">${escapeHtml(d.title || d.slug)}</a></li>`).join('')}</ul></section>`
    : '';
  const installBox = vm.builtin
    ? `<div class="mk-install-box"><b>${escapeHtml(t.comesWith)}</b>${vm.siteUrl ? `<p><a href="${escapeHtml(vm.siteUrl)}">${escapeHtml(vm.siteUrl)}</a></p>` : ''}</div>`
    : `<div class="mk-install-box">
        <b>${escapeHtml(t.installTitle)}</b>
        <p>${escapeHtml(t.installHint)}</p>
        <p><a class="mk-btn primary" href="bundeck://install/${escapeHtml(encodeURIComponent(vm.slug))}" title="${escapeHtml(t.installHint)}">${escapeHtml(t.installTitle)}</a></p>
        <ol><li>${escapeHtml(t.installStep1)}</li><li>${escapeHtml(t.installStep2)}</li><li>${escapeHtml(t.installStep3)}</li></ol>
        ${vm.recommendedDownloadUrl ? `<p><button type="button" class="mk-btn" data-copy="${escapeHtml(vm.recommendedDownloadUrl)}">${escapeHtml(t.copyDownload)}</button>
        <noscript><a href="${escapeHtml(vm.recommendedDownloadUrl)}">${escapeHtml(vm.recommendedDownloadUrl)}</a></noscript>
        <code class="mk-copy-url">${escapeHtml(vm.recommendedDownloadUrl)}</code></p>` : ''}
      </div>`;
  const facts: Array<[string, string]> = [
    [t.version, vm.latestVersion ?? '—'],
    [t.engine, vm.engine ?? '—'],
    [t.os, vm.os.length ? vm.os.join(', ') : '—'],
    [t.permissions, vm.permissions.length ? vm.permissions.join(', ') : '—'],
    [t.license, vm.license ?? '—'],
    [t.category, vm.category],
    [t.updated, vm.updatedAt.slice(0, 10)],
  ];
  const body = `
<p><a href="/extensions">${escapeHtml(t.catalog)}</a></p>
<div class="mk-card-head">
  <span class="mk-logo" aria-hidden="true">${logo ? `<img src="${escapeHtml(logo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : initial}</span>
  <div><h1 class="mk-title">${escapeHtml(vm.title)}</h1>
  ${vm.summary ? `<p class="mk-lede">${escapeHtml(vm.summary)}</p>` : ''}</div>
</div>
${vm.blockedReason ? `<div class="mk-warn danger" role="alert">${escapeHtml(vm.blockedReason)}</div>` : ''}
${vm.notice ? `<div class="mk-warn">${escapeHtml(vm.notice.text)}</div>` : ''}
${gallery ? `<div class="mk-gallery">${gallery}</div>` : ''}
${youtube}
${previewHtml(t, vm)}
${installBox}
<section><h2>${escapeHtml(t.compatibility)}</h2>${compat}</section>
${desc ? `<section class="mk-prose">${desc}</section>` : ''}
<section><h2>${escapeHtml(t.facts)}</h2>
  <dl class="mk-facts">
    ${facts.map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join('')}
    <div><dt>${escapeHtml(t.author)}</dt><dd>${escapeHtml(vm.author ?? '—')}</dd></div>
    <div><dt>${escapeHtml(t.repo)}</dt><dd>${repoHref ? `<a href="${escapeHtml(repoHref)}" rel="noopener noreferrer" target="_blank">${escapeHtml(vm.repoUrl)}</a>` : escapeHtml(vm.repoUrl || '—')}</dd></div>
    ${vm.homepage && httpsUrl(vm.homepage) ? `<div><dt>Homepage</dt><dd><a href="${escapeHtml(vm.homepage)}" rel="noopener noreferrer" target="_blank">${escapeHtml(vm.homepage)}</a></dd></div>` : ''}
  </dl>
  ${vm.tags.length ? `<p class="mk-meta">${vm.tags.map((tag) => `<a class="mk-chip" href="/extensions?q=${escapeHtml(encodeURIComponent(tag))}">${escapeHtml(tag)}</a>`).join('')}</p>` : ''}
</section>
${deps}
${releases ? `<section class="mk-releases"><h2>${escapeHtml(t.versions)}</h2>${releases}</section>` : ''}`;
  return shell({ ...shellOpts, title: `${vm.title} — BunDeck Marketplace`, description: vm.summary || undefined }, body);
}

export function renderHomePage(vm: { dbOk: boolean; total: number }, shellOpts: ShellOpts): string {
  const t = STR[shellOpts.lang];
  const body = `<h1 class="mk-title">${escapeHtml(t.homeTitle)}</h1>
<p class="mk-lede">${escapeHtml(t.homeLede)} ${escapeHtml(t.totalCount.replace('{n}', String(vm.total)))}</p>
<p><a class="mk-btn primary" href="/extensions">${escapeHtml(t.catalog)}</a></p>
<p class="${vm.dbOk ? '' : 'mk-warn danger'}">${escapeHtml(vm.dbOk ? t.healthOk : t.healthBad)}</p>`;
  return shell({ ...shellOpts, title: 'BunDeck Marketplace' }, body);
}

export function renderErrorPage(status: number, shellOpts: ShellOpts, detail?: string): string {
  const t = STR[shellOpts.lang];
  const title = status === 503 ? t.dbDown : t.notFound;
  const text = detail ?? (status === 503 ? t.dbDownDetail : t.notFoundDetail);
  const body = `<div class="mk-error-page"><h1>${status}</h1><p>${escapeHtml(title)}</p><p>${escapeHtml(text)}</p>
<p><a class="mk-btn" href="/extensions">${escapeHtml(t.catalog)}</a></p></div>`;
  return shell({ ...shellOpts, title: `${status} — BunDeck Marketplace` }, body);
}

export function sitemapXml(entries: Array<{ loc: string; lastmod?: string }>): string {
  const urls = entries.map((e) =>
    `  <url><loc>${escapeHtml(e.loc)}</loc>${e.lastmod ? `<lastmod>${escapeHtml(e.lastmod)}</lastmod>` : ''}</url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export function robotsTxt(absoluteBase: string): string {
  const lines = [
    'User-agent: *',
    'Allow: /extensions',
    'Disallow: /admin/',
    'Disallow: /demo/',
    '',
  ];
  if (absoluteBase) lines.push(`Sitemap: ${absoluteBase.replace(/\/$/, '')}/sitemap.xml`);
  return lines.join('\n');
}
