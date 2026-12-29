/**
 * Integracion Postgres REAL gateada por MARKETPLACE_TEST_DATABASE_URL:
 * sin esa env, el test se salta limpio (patron de los tests gated del repo).
 * Con la env: aplica migraciones DOS veces (idempotencia) y hace roundtrip
 * extension+release contra la implementacion Bun.SQL real.
 */
import { describe, test, expect } from 'bun:test';
import { PgRepo } from '../src/repo-pg';

const url = process.env.MARKETPLACE_TEST_DATABASE_URL;
const itPg = url ? test : test.skip;

describe('marketplace pg (gateado)', () => {
  itPg('migraciones idempotentes + roundtrip extension/release', async () => {
    const repo = new PgRepo(url!);
    const first = await repo.applyMigrations();
    const second = await repo.applyMigrations();
    // La segunda pasada no reaplica nada nuevo.
    expect(second).toEqual([]);

    await repo.upsertBuiltin({
      slug: 'test-builtin', title: 'Test Builtin', summary: 's', description: 'd',
      category: 'system', tags: ['test'], authorName: 'Tests', homepage: null,
      license: null, engine: null, os: [], permissions: [], repoUrl: '', repoHost: null,
    });
    const found = await repo.getBySlug('test-builtin');
    expect(found?.ext.slug).toBe('test-builtin');
    expect(found?.ext.builtin).toBe(true);

    const inserted = await repo.insertRelease({
      extensionId: found!.ext.id, tag: 'v1.0.0', version: '1.0.0', sha: 'a'.repeat(40),
      notes: 'test', sourceType: 'git', sourceUrl: null, sha256: null,
      publishedAt: new Date().toISOString(),
    });
    expect(inserted).toBe('inserted');
    const again = await repo.getBySlug('test-builtin');
    expect(again?.releases).toHaveLength(1);
    expect(await repo.health()).toBe(true);
    await repo.close?.();
    void first;
  });
});
