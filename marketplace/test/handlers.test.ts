/**
 * Handlers HTTP contra el repositorio fake en memoria (sin red ni Postgres).
 * El reloj del throttle de descargas se inyecta vía opts.now.
 */
import { describe, it, expect, beforeEach } from 'bun:test';
import { createApp } from '../src/app';
import { FakeRepo } from '../src/repo-fake';

function seededRepo() {
  const repo = new FakeRepo();
  const obs = repo.addExtension({
    slug: 'obs', title: 'OBS Studio', summary: 'Escenas', description: 'Descripcion OBS',
    category: 'streaming', tags: ['obs', 'streaming'], builtin: true, authorName: 'BunDeck',
    downloads: 50, likes: 5, repoUrl: 'https://github.com/alexistb2904/DashHub/tree/main/plugins/obs',
  });
  const counter = repo.addExtension({
    slug: 'com.ejemplo.counter', title: 'Counter', summary: 'Cuenta cosas', description: 'Cuenta',
    category: 'utility', tags: ['util'], authorName: 'Alguien', downloads: 10, likes: 1,
    repoUrl: 'https://github.com/alguien/counter', repoHost: 'github',
    dependencies: [{ slug: 'obs' }],
    engine: '^1.5.0', permissions: ['network'],
  });
  repo.addRelease(counter.id, {
    tag: 'v1.0.0', version: '1.0.0', sha: 'a'.repeat(40),
    publishedAt: new Date('2024-01-01T00:00:00Z'), notes: 'primera',
  });
  repo.addRelease(counter.id, {
    tag: 'v2.0.0', version: '2.0.0', sha: 'b'.repeat(40),
    publishedAt: new Date('2024-06-01T00:00:00Z'), notes: 'segunda',
  });
  repo.addRelease(counter.id, {
    tag: 'v1.4.0', version: '1.4.0', sha: 'c'.repeat(40),
    publishedAt: new Date('2024-03-01T00:00:00Z'),
  });
  const blocked = repo.addExtension({
    slug: 'blocked-one', title: 'Blocked', summary: 'Pausada', status: 'published',
    blockedReason: 'reportada', repoUrl: 'https://github.com/alguien/blocked', repoHost: 'github',
  });
  repo.addRelease(blocked.id, { tag: 'v0.1.0', version: '0.1.0', sha: 'd'.repeat(40) });
  repo.addExtension({ slug: 'draft-one', title: 'Draft', summary: 'Pendiente', status: 'pending' });
  repo.settings.set('api_breaks', [{ from: '1.2.0', to: '1.5.0', message: 'API rota entre 1.2 y 1.5' }]);
  void obs;
  return repo;
}

function app(repo: FakeRepo, extra: Record<string, unknown> = {}) {
  return createApp({ repo, version: '0.1.0', publicBaseUrl: 'https://market.example', ...extra } as any);
}

const get = (handler: any, path: string, headers?: Record<string, string>) =>
  handler(new Request(`https://market.example${path}`, { headers }));

describe('GET /health', () => {
  it('ok con db:true; 503 si la BD no responde', async () => {
    const h = app(seededRepo());
    const res = await get(h, '/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: '0.1.0', db: true });

    const repo = seededRepo();
    repo.healthy = false;
    const res2 = await get(app(repo), '/health');
    expect(res2.status).toBe(503);
    expect((await res2.json()).error.code).toBe('db_unavailable');
  });
});

describe('GET /api/v1/extensions (catalogo)', () => {
  it('lista publicadas con card completa y paginacion con topes', async () => {
    const h = app(seededRepo());
    const res = await get(h, '/api/v1/extensions?perPage=500');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.perPage).toBe(100);
    expect(body.total).toBe(3); // obs + counter + blocked (draft pending fuera)
    const counter = body.items.find((i: any) => i.slug === 'com.ejemplo.counter');
    expect(counter).toMatchObject({
      title: 'Counter', builtin: false, version: '2.0.0', downloads: 10,
      url: 'https://market.example/extensions/com.ejemplo.counter',
    });
  });

  it('filtros q, source y sort', async () => {
    const h = app(seededRepo());
    const byQ = await (await get(h, '/api/v1/extensions?q=escenas')).json();
    expect(byQ.items.map((i: any) => i.slug)).toEqual(['obs']);
    const builtin = await (await get(h, '/api/v1/extensions?source=builtin')).json();
    expect(builtin.items.map((i: any) => i.slug)).toEqual(['obs']);
    const community = await (await get(h, '/api/v1/extensions?source=community&sort=likes')).json();
    expect(community.items.map((i: any) => i.slug)).toEqual(['com.ejemplo.counter', 'blocked-one']);
  });
});

describe('GET /api/v1/extensions/:slug (detalle)', () => {
  it('404 indistinguible para inexistente y para no publicada', async () => {
    const h = app(seededRepo());
    for (const slug of ['no-existe', 'draft-one']) {
      const res = await get(h, `/api/v1/extensions/${slug}`);
      expect(res.status).toBe(404);
      expect((await res.json()).error.code).toBe('not_found');
    }
  });

  it('detalle publicado con releases y fuente git fijada al sha', async () => {
    const h = app(seededRepo());
    const res = await get(h, '/api/v1/extensions/com.ejemplo.counter');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ slug: 'com.ejemplo.counter', engine: '^1.5.0', permissions: ['network'] });
    expect(body.releases).toHaveLength(3);
    expect(body.releases[0].source).toEqual({
      type: 'git', url: 'https://github.com/alguien/counter', ref: 'v2.0.0', commit: 'b'.repeat(40),
    });
    expect(body.dependencies).toEqual([{ slug: 'obs' }]);
    expect(body.preview).toBeNull(); // la fixture no trae preview_data (aditivo T3)
  });
});

describe('install-info y compatibilidad', () => {
  it('sin appVersion: compatible y recommended = latest', async () => {
    const h = app(seededRepo());
    const body = await (await get(h, '/api/v1/extensions/com.ejemplo.counter/install-info')).json();
    expect(body.compatible).toBe(true);
    expect(body.latest.tag).toBe('v2.0.0');
    expect(body.recommended.tag).toBe('v2.0.0');
    expect(body.warning).toBeNull();
    expect(body.dependencies).toEqual([{
      slug: 'obs', installed: null, url: 'https://market.example/extensions/obs',
    }]);
  });

  it('con appVersion en rango roto: danger, compatible:false y recommended anterior al break', async () => {
    const h = app(seededRepo());
    const body = await (await get(h, '/api/v1/extensions/com.ejemplo.counter/install-info?appVersion=1.3.0')).json();
    expect(body.compatible).toBe(false);
    expect(body.warning.level).toBe('danger');
    expect(body.warning.text).toContain('API rota');
    expect(body.recommended.tag).toBe('v1.0.0');
    expect(body.latest.tag).toBe('v2.0.0');
  });

  it('blocked se refleja y builtin no tiene releases', async () => {
    const h = app(seededRepo());
    const blocked = await (await get(h, '/api/v1/extensions/blocked-one/install-info')).json();
    expect(blocked.blocked).toEqual({ reason: 'reportada' });
    const obs = await (await get(h, '/api/v1/extensions/obs/install-info')).json();
    expect(obs.builtin).toBe(true);
    expect(obs.latest).toBeNull();
    expect(obs.releases).toEqual([]);
  });
});

describe('GET download', () => {
  it('302 a codeload con el sha fijado y conteo max 1/hora/IP', async () => {
    const repo = seededRepo();
    let nowMs = Date.parse('2026-01-01T00:00:00Z');
    const h = app(repo, { now: () => nowMs });
    const headers = { 'x-forwarded-for': '1.2.3.4' };
    const res = await get(h, '/api/v1/extensions/com.ejemplo.counter/download/v1.0.0', headers);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`https://codeload.github.com/alguien/counter/zip/${'a'.repeat(40)}`);
    const ext = repo.extensions.find((e) => e.slug === 'com.ejemplo.counter')!;
    const day = '2026-01-01';
    const hashOf = (ip: string) => new Bun.CryptoHasher('sha256').update(ip).digest('hex');
    expect(repo.downloadCount(ext.id, day, hashOf('1.2.3.4'))).toBe(1);
    // Segunda descarga en la misma hora: no cuenta.
    await get(h, '/api/v1/extensions/com.ejemplo.counter/download/v1.0.0', headers);
    expect(repo.downloadCount(ext.id, day, hashOf('1.2.3.4'))).toBe(1);
    // Pasada una hora: cuenta de nuevo.
    nowMs += 3_600_001;
    await get(h, '/api/v1/extensions/com.ejemplo.counter/download/v1.0.0', headers);
    expect(repo.downloadCount(ext.id, day, hashOf('1.2.3.4'))).toBe(2);
  });

  it('403 si bloqueada; 404 si tag o extension no publicada', async () => {
    const h = app(seededRepo());
    const blockedRes = await get(h, '/api/v1/extensions/blocked-one/download/v0.1.0');
    expect(blockedRes.status).toBe(403);
    expect((await blockedRes.json()).error.code).toBe('blocked');
    expect((await get(h, '/api/v1/extensions/com.ejemplo.counter/download/v9.9.9')).status).toBe(404);
    expect((await get(h, '/api/v1/extensions/draft-one/download/v1.0.0')).status).toBe(404);
  });
});

describe('latest.json y admin sync', () => {
  it('latest.json toma env primero y settings despues', async () => {
    const repo = seededRepo();
    repo.settings.set('latest_app_version', '1.9.0');
    const byEnv = await (await get(app(repo, { latestAppVersion: '2.0.0' }), '/api/v1/latest.json')).json();
    expect(byEnv).toEqual({ version: '2.0.0', url: 'https://market.example/download' });
    const bySetting = await (await get(app(repo), '/api/v1/latest.json')).json();
    expect(bySetting.version).toBe('1.9.0');
  });

  it('POST /admin/sync: 503 sin token configurado, 401 con token erroneo, 200 con el bueno', async () => {
    const repo = seededRepo();
    const post = (h: any, token?: string) => h(new Request('https://market.example/admin/sync', {
      method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {},
    }));
    const noCfg = app(repo);
    expect((await post(noCfg, 'x')).status).toBe(503);

    const runner = async () => ({ checked: 1, added: 0, skipped: 0, blocked: 0, warnings: [], errors: [] });
    const h = app(repo, { adminToken: 'secret-token', syncRunner: runner });
    expect((await post(h, 'wrong')).status).toBe(401);
    const ok = await post(h, 'secret-token');
    expect(ok.status).toBe(200);
    expect((await ok.json()).checked).toBe(1);
  });
});

describe('slug con puntos y @scope codificados', () => {
  it('acepta el slug tal cual con decodeURIComponent', async () => {
    const repo = seededRepo();
    const h = app(repo);
    const res = await get(h, `/api/v1/extensions/${encodeURIComponent('com.ejemplo.counter')}`);
    expect(res.status).toBe(200);
    expect((await res.json()).slug).toBe('com.ejemplo.counter');
  });
});
