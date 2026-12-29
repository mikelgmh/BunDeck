/**
 * store-install.test.ts — instalación desde tienda resuelta en servidor (T2b.2):
 * loader mockeado + fetch de install-info mockeado (sin red ni git reales).
 * El pin de commit real contra git local vive en plugin-install.test.ts.
 */
import { describe, it, expect, beforeEach } from 'bun:test';
import { installFromStore, clearStoreCatalogCache } from '../api/store';

const SHA = 'a'.repeat(40);

function fakeDb(setting: string | null = 'https://market.example') {
  const upserts: any[] = [];
  return {
    upserts,
    getSetting: (k: string) => (k === 'store.server_url' ? setting : null),
    getPlugins: () => [],
    getPlugin: () => null,
    upsertPluginRecord: (rec: any) => { upserts.push(rec); },
  };
}

function infoFetch(info: any, status = 200) {
  return (async () => ({
    ok: status >= 200 && status < 300, status,
    text: async () => JSON.stringify(info),
    json: async () => info,
  })) as any;
}

function gitInfo(over: Record<string, any> = {}) {
  const release = {
    tag: 'v1.2.0', version: '1.2.0', sha: SHA, notes: '', publishedAt: '2026-01-01T00:00:00Z',
    source: { type: 'git', url: 'https://github.com/alguien/counter', ref: 'v1.2.0', commit: SHA },
  };
  return {
    slug: 'counter', builtin: false, blocked: null,
    latest: release, recommended: release, compatible: true, warning: null,
    dependencies: [], releases: [release], ...over,
  };
}

function mockLoader(behavior: (kind: string, url: string, opts: any) => Promise<string>) {
  const calls: Array<{ kind: string; url: string; opts: any }> = [];
  const wrap = (kind: string) => async (url: string, opts: any) => {
    calls.push({ kind, url, opts });
    return behavior(kind, url, opts);
  };
  return {
    calls,
    installPluginFromGit: wrap('git'),
    installPluginFromUrl: wrap('zip'),
  };
}

const okLoader = () => mockLoader(async (kind, _url, opts) => {
  // El loader real invoca el hook tras validar el manifest: lo simulamos.
  await opts?.onValidatedManifest?.({ id: 'counter', version: '1.2.0', permissions: ['network'] });
  return 'counter';
});

beforeEach(() => { clearStoreCatalogCache(); delete process.env.BUNDECK_STORE_URL; });

describe('installFromStore git', () => {
  it('instala con ref exacta y commit fijado, y registra origen tienda', async () => {
    const db = fakeDb();
    const loader = okLoader();
    const out = await installFromStore(
      { db: db as any, loader: loader as any, fetchFn: infoFetch(gitInfo()) },
      { slug: 'counter' },
    );
    expect(out.status).toBe(201);
    expect(out.payload).toMatchObject({ pluginId: 'counter', slug: 'counter', version: '1.2.0', tag: 'v1.2.0' });
    expect(loader.calls).toHaveLength(1);
    expect(loader.calls[0]).toMatchObject({ kind: 'git', url: 'https://github.com/alguien/counter' });
    expect(loader.calls[0].opts).toMatchObject({ ref: 'v1.2.0', expectedCommit: SHA });
    expect(db.upserts).toEqual([{
      id: 'counter', source_type: 'marketplace',
      origin: 'https://market.example/api/v1/extensions/counter/install-info', ref: 'v1.2.0',
    }]);
  });

  it('commit mismatch del loader → 409 commit_mismatch sin registrar origen', async () => {
    const db = fakeDb();
    const loader = mockLoader(async () => {
      const e = new Error('Commit clonado abc no coincide') as any;
      e.code = 'commit_mismatch';
      throw e;
    });
    const out = await installFromStore(
      { db: db as any, loader: loader as any, fetchFn: infoFetch(gitInfo()) },
      { slug: 'counter' },
    );
    expect(out.status).toBe(409);
    expect(out.payload.error).toBe('commit_mismatch');
    expect(db.upserts).toEqual([]);
  });

  it('tag pedido explícito manda sobre recommended', async () => {
    const older = {
      tag: 'v1.0.0', version: '1.0.0', sha: 'b'.repeat(40), notes: '', publishedAt: '2025-01-01T00:00:00Z',
      source: { type: 'git', url: 'https://github.com/alguien/counter', ref: 'v1.0.0', commit: 'b'.repeat(40) },
    };
    const info = gitInfo({ releases: [gitInfo().latest, older] });
    const loader = okLoader();
    const out = await installFromStore(
      { db: fakeDb() as any, loader: loader as any, fetchFn: infoFetch(info) },
      { slug: 'counter', tag: 'v1.0.0' },
    );
    expect(out.status).toBe(201);
    expect(out.payload.tag).toBe('v1.0.0');
    expect(loader.calls[0].opts.ref).toBe('v1.0.0');
    expect(loader.calls[0].opts.expectedCommit).toBe('b'.repeat(40));
  });
});

describe('installFromStore políticas', () => {
  it('incompatible sin confirm → 409 con warning; con confirmIncompatible instala', async () => {
    const info = gitInfo({ compatible: false, warning: { level: 'danger', text: 'API rota' } });
    const loader = okLoader();
    const denied = await installFromStore(
      { db: fakeDb() as any, loader: loader as any, fetchFn: infoFetch(info) },
      { slug: 'counter' },
    );
    expect(denied.status).toBe(409);
    expect(denied.payload).toMatchObject({ error: 'incompatible' });
    expect(denied.payload.warning.text).toContain('API rota');
    expect(loader.calls).toHaveLength(0);

    const ok = await installFromStore(
      { db: fakeDb() as any, loader: loader as any, fetchFn: infoFetch(info) },
      { slug: 'counter', confirmIncompatible: true },
    );
    expect(ok.status).toBe(201);
  });

  it('privilegiado sin confirmar → 409 con permisos y nada queda registrado; confirmando instala', async () => {
    const privLoader = mockLoader(async (_kind, _url, opts) => {
      await opts?.onValidatedManifest?.({ id: 'counter', version: '1.2.0', permissions: ['shell', 'network', 'filesystem'] });
      return 'counter';
    });
    const db = fakeDb();
    const denied = await installFromStore(
      { db: db as any, loader: privLoader as any, fetchFn: infoFetch(gitInfo()) },
      { slug: 'counter' },
    );
    expect(denied.status).toBe(409);
    expect(denied.payload).toMatchObject({ error: 'privileged_confirmation_required', version: '1.2.0' });
    expect(denied.payload.permissions).toEqual(['shell', 'filesystem']);
    expect(db.upserts).toEqual([]);

    const ok = await installFromStore(
      { db: db as any, loader: privLoader as any, fetchFn: infoFetch(gitInfo()) },
      { slug: 'counter', confirmPrivileged: true },
    );
    expect(ok.status).toBe(201);
  });

  it('blocked → 403, slug inexistente → 404 espejo, builtin remoto → 400 claro', async () => {
    const loader = okLoader();
    const blocked = await installFromStore(
      { db: fakeDb() as any, loader: loader as any, fetchFn: infoFetch(gitInfo({ blocked: { reason: 'reportado' } })) },
      { slug: 'counter' },
    );
    expect(blocked.status).toBe(403);
    expect(blocked.payload).toMatchObject({ error: 'blocked', reason: 'reportado' });

    const missing = await installFromStore(
      { db: fakeDb() as any, loader: loader as any, fetchFn: infoFetch({}, 404) },
      { slug: 'no-existe' },
    );
    expect(missing.status).toBe(404);
    expect(missing.payload.error).toBe('not_found');

    const builtin = await installFromStore(
      { db: fakeDb() as any, loader: loader as any, fetchFn: infoFetch(gitInfo({ builtin: true, releases: [], latest: null, recommended: null })) },
      { slug: 'obs' },
    );
    expect(builtin.status).toBe(400);
    expect(builtin.payload.error).toBe('builtin_not_installable');
    expect(loader.calls).toHaveLength(0);
  });

  it('sin servidor: 503 honesto sin tocar el loader', async () => {
    const loader = okLoader();
    const out = await installFromStore(
      { db: fakeDb('') as any, loader: loader as any, fetchFn: infoFetch(gitInfo()) },
      { slug: 'counter' },
    );
    expect(out.status).toBe(503);
    expect(loader.calls).toHaveLength(0);
  });
});

describe('installFromStore zip', () => {
  const zipInfo = (sha256: string | null, sha: string | null = SHA) => {
    const release: any = {
      tag: 'v1.0.0', version: '1.0.0', sha, notes: '', publishedAt: '2026-01-01T00:00:00Z',
      source: {
        type: 'zip',
        url: 'https://market.example/api/v1/extensions/counter/download/v1.0.0',
        sha256,
      },
    };
    return { slug: 'counter', builtin: false, blocked: null, latest: release, recommended: release, compatible: true, warning: null, dependencies: [], releases: [release] };
  };

  it('pasa checksum y exige el destino /zip/<sha fijado>', async () => {
    const digest = 'c'.repeat(64);
    const loader = okLoader();
    const out = await installFromStore(
      { db: fakeDb() as any, loader: loader as any, fetchFn: infoFetch(zipInfo(digest)) },
      { slug: 'counter' },
    );
    expect(out.status).toBe(201);
    expect(loader.calls[0].kind).toBe('zip');
    expect(loader.calls[0].opts).toMatchObject({
      checksum: digest, sourceType: 'marketplace', expectFinalUrlSubstring: `/zip/${SHA}`,
    });
    expect(loader.calls[0].opts.origin).toBe('https://market.example/api/v1/extensions/counter/install-info');
  });

  it('zip sin sha fijado: sin exigencia de destino (riesgo residual documentado)', async () => {
    const loader = okLoader();
    const out = await installFromStore(
      { db: fakeDb() as any, loader: loader as any, fetchFn: infoFetch(zipInfo(null, null)) },
      { slug: 'counter' },
    );
    expect(out.status).toBe(201);
    expect(loader.calls[0].opts.checksum).toBeUndefined();
    expect(loader.calls[0].opts.expectFinalUrlSubstring).toBeUndefined();
  });

  it('checksum mismatch del loader → 409 checksum_mismatch', async () => {
    const loader = mockLoader(async () => { throw new Error('Checksum del ZIP no coincide'); });
    const out = await installFromStore(
      { db: fakeDb() as any, loader: loader as any, fetchFn: infoFetch(zipInfo('c'.repeat(64))) },
      { slug: 'counter' },
    );
    expect(out.status).toBe(409);
    expect(out.payload.error).toBe('checksum_mismatch');
  });
});
