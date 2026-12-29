/**
 * Páginas públicas HTML (T3.2): catálogo, ficha con preview viva, raíz,
 * sitemap/robots, demo servida desde fixture dir y seguridad (escape XSS,
 * CSP, URLs no-https descartadas). Todo in-process contra el fake en memoria.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app';
import { FakeRepo } from '../src/repo-fake';
import { renderMarkdown } from '../src/markdown';

let demoDir = '';
beforeAll(() => {
  demoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundeck-demo-'));
  fs.mkdirSync(path.join(demoDir, 'demo'), { recursive: true });
  fs.mkdirSync(path.join(demoDir, '_astro'), { recursive: true });
  fs.writeFileSync(path.join(demoDir, 'demo', 'index.html'), '<!doctype html><title>demo fixture</title>');
  fs.writeFileSync(path.join(demoDir, '_astro', 'app.js'), 'console.log("demo");');
});
afterAll(() => {
  try { fs.rmSync(demoDir, { recursive: true, force: true }); } catch { /* noop */ }
});

function seededRepo() {
  const repo = new FakeRepo();
  const counter = repo.addExtension({
    slug: 'com.ejemplo.counter', title: 'Counter <script>alert(1)</script>',
    summary: 'Cuenta <b>cosas</b>', description: '# Hola\n\nTexto **negrita** y [x](javascript:alert(1)) y [ok](https://example.com)\n\n<script>alert(2)</script>',
    category: 'utility', tags: ['a<b>', 'util'], authorName: 'Alguien "x"',
    repoUrl: 'https://github.com/alguien/counter', repoHost: 'github',
    engine: '^1.5.0', os: ['win32'], permissions: ['network'],
    logo: 'javascript:alert(3)', images: ['https://example.com/shot.png', 'data:text/html;base64,PHNjcmlwdD4='],
    youtubeId: 'abcDEF123_-', downloads: 42,
    previewData: {
      kind: 'widget',
      widget: { id: 'preview-x', kind: 'action', x: 0, y: 0, w: 2, h: 1, label: 'Contador' },
      label: 'Contador', icon: null, size: { w: 2, h: 1 },
    },
  });
  repo.addRelease(counter.id, {
    tag: 'v1.0.0', version: '1.0.0', sha: 'a'.repeat(40), notes: 'Notas <img src=x onerror=alert(4)>',
    publishedAt: new Date('2024-01-01T00:00:00Z'),
  });
  repo.addExtension({
    slug: 'obs', title: 'OBS Studio', summary: 'Escenas', builtin: true, authorName: 'BunDeck',
    category: 'streaming', downloads: 100,
  });
  repo.addExtension({ slug: 'draft', title: 'Draft', summary: 'Pendiente', status: 'pending' });
  repo.settings.set('api_breaks', [{ from: '1.2.0', to: '1.5.0', message: 'API rota <b>aquí</b>' }]);
  return repo;
}

function appFor(repo: FakeRepo, extra: Record<string, unknown> = {}) {
  return createApp({
    repo, version: '0.1.0', publicBaseUrl: 'https://market.example',
    demoDistDir: demoDir, ...extra,
  } as any);
}

const get = (h: any, p: string, headers?: Record<string, string>) =>
  h(new Request(`https://market.example${p}`, { headers }));

describe('GET /extensions (página catálogo)', () => {
  it('rejilla con cards escapadas, chips de categoría con conteos y CSP', async () => {
    const res = await get(appFor(seededRepo()), '/extensions');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('content-security-policy')).toContain("frame-src 'self'");
    const html = await res.text();
    expect(html).toContain('Counter &lt;script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('utility (1)');
    expect(html).toContain('streaming (1)');
    expect(html).toContain('v1.0.0');
  });

  it('filtros ?q/?source compartimentales y paginación con rel prev/next', async () => {
    const repo = seededRepo();
    for (let i = 0; i < 30; i++) {
      repo.addExtension({ slug: `bulk-${i}`, title: `Bulk ${i}`, summary: 'x', category: 'utility', downloads: i });
    }
    const h = appFor(repo);
    const filtered = await (await get(h, '/extensions?q=bulk%203')).text();
    expect(filtered).toContain('Bulk 3"'.slice(0, 6));
    expect(filtered).not.toContain('OBS Studio');
    const builtin = await (await get(h, '/extensions?source=builtin')).text();
    expect(builtin).toContain('OBS Studio');
    expect(builtin).not.toContain('Counter');

    const page2 = await get(h, '/extensions?page=2&perPage=24');
    const html2 = await page2.text();
    expect(html2).toContain('rel="prev"');
  });

  it('BD caída: página 503 honesta sin stack trace', async () => {
    const repo = seededRepo();
    (repo as any).listExtensions = async () => { throw new Error('pg caído en secreto'); };
    const res = await get(appFor(repo), '/extensions');
    expect(res.status).toBe(503);
    const html = await res.text();
    expect(html).toContain('503');
    expect(html).not.toContain('pg caído');
    expect(html).not.toContain('at Object');
  });
});

describe('GET /extensions/:slug (ficha)', () => {
  it('escape XSS en título/resumen/notas, urls no-https descartadas, markdown seguro', async () => {
    const res = await get(appFor(seededRepo()), '/extensions/com.ejemplo.counter');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<script>alert(2)</script>');
    expect(html).not.toContain('javascript:alert(3)');
    expect(html).not.toContain('<img src=x'); // escapado como texto, nunca como etiqueta
    expect(html).toContain('https://example.com/shot.png');
    expect(html).not.toContain('data:text/html');
    // Markdown: heading + negrita + enlace https si; javascript: no.
    expect(html).toContain('<h1>Hola</h1>');
    expect(html).toContain('<strong>negrita</strong>');
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toContain('href="javascript:');
    // YouTube como enlace externo, sin iframe.
    expect(html).toContain('youtube.com/watch?v=abcDEF123_-');
    expect(html).not.toContain('youtube.com/embed');
  });

  it('preview viva: iframe sandbox sin allow-same-origin, payload JSON y still', async () => {
    const res = await get(appFor(seededRepo()), '/extensions/com.ejemplo.counter');
    const html = await res.text();
    expect(html).toContain('data-demo-frame');
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain('allow-same-origin');
    expect(html).toContain('/demo/?parent=https%3A%2F%2Fmarket.example');
    expect(html).toContain('id="demo-payload"');
    expect(html).toContain('share-preview.js');
    expect(html).toContain('aspect-ratio: 2 / 1');
    // Botón del protocolo + copiar URL con fallback visible.
    expect(html).toContain('href="bundeck://install/com.ejemplo.counter"');
    expect(html).toContain('data-copy=');
    expect(html).toContain('/download/v1.0.0');
  });

  it('compatibilidad por ?app= reutiliza install-info (warning escapado)', async () => {
    const h = appFor(seededRepo());
    const broken = await (await get(h, '/extensions/com.ejemplo.counter?app=1.3.0')).text();
    expect(broken).toContain('API rota &lt;b&gt;aquí&lt;/b&gt;');
    const ok = await (await get(h, '/extensions/com.ejemplo.counter?app=2.0.0')).text();
    expect(ok).not.toContain('API rota');
  });

  it('builtin sin releases: texto viene-con y sin botón de protocolo', async () => {
    const html = await (await get(appFor(seededRepo()), '/extensions/obs')).text();
    expect(html).toContain('Viene con BunDeck');
    expect(html).not.toContain('bundeck://install/obs');
    expect(html).not.toContain('/download/');
  });

  it('404 honesto para inexistente y pendiente', async () => {
    const h = appFor(seededRepo());
    expect((await get(h, '/extensions/no-existe')).status).toBe(404);
    expect((await get(h, '/extensions/draft')).status).toBe(404);
  });
});

describe('raíz, sitemap, robots, assets y demo', () => {
  it('GET / página mínima con enlace al catálogo y salud visible', async () => {
    const res = await get(appFor(seededRepo()), '/');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('/extensions');
    expect(html).toContain('BunDeck');
  });

  it('sitemap.xml lista publicadas con absolutas; robots disallow /admin/', async () => {
    const h = appFor(seededRepo());
    const sm = await get(h, '/sitemap.xml');
    expect(sm.headers.get('content-type')).toContain('application/xml');
    const xml = await sm.text();
    expect(xml).toContain('https://market.example/extensions/com.ejemplo.counter');
    expect(xml).not.toContain('/extensions/draft');
    const robots = await (await get(h, '/robots.txt')).text();
    expect(robots).toContain('Allow: /extensions');
    expect(robots).toContain('Disallow: /admin/');
    expect(robots).toContain('Sitemap: https://market.example/sitemap.xml');
  });

  it('sirve /assets propios y la demo desde DEMO_DIST_DIR; 404 sin configurar', async () => {
    const h = appFor(seededRepo());
    const css = await get(h, '/assets/marketplace.css');
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    const js = await get(h, '/assets/share-preview.js');
    expect(js.status).toBe(200);
    const demo = await get(h, '/demo/?parent=https%3A%2F%2Fmarket.example');
    expect(demo.status).toBe(200);
    expect(await demo.text()).toContain('demo fixture');
    expect(demo.headers.get('content-security-policy')).toContain("default-src 'self'");
    const astro = await get(h, '/_astro/app.js');
    expect(astro.status).toBe(200);
    // Traversal codificado fuera del dist: 404, nunca el fichero de fuera.
    expect((await get(h, '/_astro/%2e%2e%2fsecret.txt')).status).toBe(404);

    const noDemo = appFor(seededRepo(), { demoDistDir: undefined });
    expect((await get(noDemo, '/demo/')).status).toBe(404);
  });
});

describe('renderMarkdown (conversor propio)', () => {
  it('bloques de código y listas sin ejecutar nada', () => {
    const html = renderMarkdown('```\nconst x = "<script>";\n```\n\n- uno\n- dos **b**');
    expect(html).toContain('<pre><code>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('<li>uno</li>');
    expect(html).toContain('<strong>b</strong>');
  });

  it('enlaces solo https y código inline protegido del resto de marcas', () => {
    const html = renderMarkdown('Mira `**no-negrita**` aquí');
    expect(html).toContain('<code>**no-negrita**</code>');
    expect(html).not.toContain('<strong>');
  });
});
