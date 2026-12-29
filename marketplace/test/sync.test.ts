/**
 * Sync contra fetch mockeado estilo GitHub (sin red real): pinning de SHA,
 * tag movido, repoId cambiado, manifest invalido y builtins saltados.
 */
import { describe, it, expect } from 'bun:test';
import { FakeRepo } from '../src/repo-fake';
import { runSync } from '../src/sync';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

function githubFetch(opts: {
  repoId?: number;
  tags: Array<{ name: string; sha: string }>;
  manifest: any;
}) {
  return (async (input: any) => {
    const url = String(input);
    const json = (data: any, ok = true, status = 200) => ({
      ok, status, json: async () => data,
    });
    if (url.startsWith('https://api.github.com/repos/alguien/counter/tags')) {
      return json(opts.tags.map((t) => ({ name: t.name, commit: { sha: t.sha } })));
    }
    if (url.startsWith('https://api.github.com/repos/alguien/counter/releases')) return json([]);
    if (url.startsWith('https://api.github.com/repos/alguien/counter')) {
      return json({ id: opts.repoId ?? 4242, private: false });
    }
    if (url.startsWith('https://raw.githubusercontent.com/')) {
      return opts.manifest === null ? json({}, false, 404) : json(opts.manifest);
    }
    return json({}, false, 404);
  }) as unknown as typeof fetch;
}

function seeded() {
  const repo = new FakeRepo();
  const ext = repo.addExtension({
    slug: 'counter', title: 'Counter', repoUrl: 'https://github.com/alguien/counter', repoHost: 'github',
  });
  repo.addExtension({
    slug: 'obs', title: 'OBS', builtin: true, repoUrl: 'https://github.com/x/obs', repoHost: 'github',
  });
  return { repo, ext };
}

describe('sync', () => {
  it('inserta un release nuevo con el SHA fijado de la primera vista', async () => {
    const { repo, ext } = seeded();
    const fetchFn = githubFetch({
      tags: [{ name: 'v1.0.0', sha: SHA_A }],
      manifest: { id: 'counter', version: '1.0.0', actions: [{ id: 'ping', name: 'Ping' }] },
    });
    const summary = await runSync(repo, { fetchFn });
    expect(summary.checked).toBe(1); // el builtin no se chequea
    expect(summary.added).toBe(1);
    const rel = repo.releases.find((r) => r.extensionId === ext.id);
    expect(rel).toMatchObject({ tag: 'v1.0.0', version: '1.0.0', sha: SHA_A });
    expect(ext.repoId).toBe('github:4242');
    // T3: la preview de ficha queda derivada del manifest insertado.
    expect(ext.previewData?.kind).toBe('widget');
  });

  it('si el tag se mueve despues, el SHA guardado manda y avisa', async () => {
    const { repo, ext } = seeded();
    const manifest = { id: 'counter', version: '1.0.0' };
    await runSync(repo, { fetchFn: githubFetch({ tags: [{ name: 'v1.0.0', sha: SHA_A }], manifest }) });
    const second = await runSync(repo, {
      fetchFn: githubFetch({ tags: [{ name: 'v1.0.0', sha: SHA_B }], manifest }),
    });
    expect(second.added).toBe(0);
    expect(second.warnings.join(' ')).toMatch(/se movio/);
    expect(repo.releases.find((r) => r.extensionId === ext.id)?.sha).toBe(SHA_A);
  });

  it('repoId distinto en el siguiente ciclo bloquea sin anadir releases', async () => {
    const { repo, ext } = seeded();
    const manifest = { id: 'counter', version: '1.0.0' };
    await runSync(repo, { fetchFn: githubFetch({ repoId: 111, tags: [{ name: 'v1.0.0', sha: SHA_A }], manifest }) });
    const second = await runSync(repo, {
      fetchFn: githubFetch({
        repoId: 999,
        tags: [{ name: 'v1.0.0', sha: SHA_A }, { name: 'v1.1.0', sha: SHA_B }],
        manifest: { id: 'counter', version: '1.1.0' },
      }),
    });
    expect(second.blocked).toBe(1);
    expect(ext.blockedReason).toBe('repository changed');
    expect(repo.releases.filter((r) => r.extensionId === ext.id)).toHaveLength(1);
    // Y sale de los objetivos de sync siguientes.
    expect((await repo.listSyncTargets()).map((e) => e.slug)).not.toContain('counter');
  });

  it('manifest invalido (id distinto) se salta con error en el resumen', async () => {
    const { repo, ext } = seeded();
    const summary = await runSync(repo, {
      fetchFn: githubFetch({ tags: [{ name: 'v1.0.0', sha: SHA_A }], manifest: { id: 'otro-plugin', version: '1.0.0' } }),
    });
    expect(summary.added).toBe(0);
    expect(summary.skipped).toBe(1);
    expect(summary.errors.join(' ')).toMatch(/no coincide/);
    expect(repo.releases.filter((r) => r.extensionId === ext.id)).toHaveLength(0);
  });

  it('tag desaparecido retira la release (con tags vivos restantes)', async () => {
    const { repo, ext } = seeded();
    const manifest = { id: 'counter', version: '1.0.0' };
    await runSync(repo, {
      fetchFn: githubFetch({
        tags: [{ name: 'v1.0.0', sha: SHA_A }],
        manifest,
      }),
    });
    // El repo ahora solo tiene v2.0.0 (manifiesto v2): v1.0.0 se retira.
    await runSync(repo, {
      fetchFn: githubFetch({
        tags: [{ name: 'v2.0.0', sha: SHA_B }],
        manifest: { id: 'counter', version: '2.0.0' },
      }),
    });
    const tags = repo.releases.filter((r) => r.extensionId === ext.id).map((r) => r.tag);
    expect(tags).toEqual(['v2.0.0']);
  });
});
