import { describe, it, expect } from 'bun:test';
import {
  resolveUpdateSource,
  classifyUpdateUrl,
  parseLsRemoteTags,
  pickLatestTag,
  extractVersionFor,
  checkOnePlugin,
  checkForPluginUpdates,
} from './plugin-updates';
import { validateManifest } from './plugin-system/validator';

describe('plugin updates: manifest.updates', () => {
  it('acepta updates.url + ref opcionales', () => {
    const r = validateManifest({
      id: 'mi-plugin',
      name: 'Mi plugin',
      version: '1.2.3',
      permissions: ['http'],
      actions: [{ id: 'hola', name: 'Hola' }],
      updates: { url: 'https://example.com/mi-plugin/manifest.json', ref: 'main' },
    });
    expect(r.valid).toBe(true);
  });

  it('rechaza updates malformado', () => {
    const r = validateManifest({
      id: 'mi-plugin',
      name: 'Mi plugin',
      version: '1.2.3',
      permissions: [],
      actions: [],
      updates: { url: '' },
    });
    expect(r.valid).toBe(false);
  });
});

describe('plugin updates: resolveUpdateSource', () => {
  it('prioriza updates.url sobre repository y origin', () => {
    const s = resolveUpdateSource(
      { updates: { url: 'https://example.com/a/manifest.json' }, repository: 'https://github.com/x/y' },
      { origin: 'https://github.com/x/z' },
    );
    expect(s.url).toBe('https://example.com/a/manifest.json');
  });

  it('usa repository cuando no hay updates.url', () => {
    const s = resolveUpdateSource({ repository: 'https://github.com/x/y' }, { origin: null });
    expect(s.url).toBe('https://github.com/x/y');
  });

  it('acepta updateUrl legacy', () => {
    const s = resolveUpdateSource({ updateUrl: 'https://example.com/m.json' }, {});
    expect(s.url).toBe('https://example.com/m.json');
  });

  it('sin origen → unknown', () => {
    const s = resolveUpdateSource({}, {});
    expect(s.kind).toBe('unknown');
  });
});

describe('plugin updates: git tags', () => {
  it('parsea git ls-remote --tags', () => {
    const out = [
      'abc\trefs/tags/v1.0.0',
      'def\trefs/tags/v1.0.0^{}}',
      'ghi\trefs/tags/v1.2.0',
      'jkl\trefs/heads/main',
    ].join('\n');
    expect(parseLsRemoteTags(out).sort()).toEqual(['v1.0.0', 'v1.2.0'].sort());
  });

  it('elige el tag mayor', () => {
    expect(pickLatestTag(['v1.0.0', 'v1.10.0', 'v1.2.0'])).toBe('v1.10.0');
    expect(pickLatestTag(['no-semver', 'x'])).toBeNull();
  });

  it('classify: git vs json vs zip', () => {
    expect(classifyUpdateUrl('https://github.com/a/b.git')).toBe('git');
    expect(classifyUpdateUrl('https://example.com/p.zip')).toBe('zip');
    expect(classifyUpdateUrl('https://example.com/manifest.json')).toBe('json');
  });
});

describe('plugin updates: extractVersionFor', () => {
  it('manifest directo', () => {
    expect(extractVersionFor({ id: 'a', version: '2.0.0' }, 'a')).toBe('2.0.0');
  });
  it('registry con lista', () => {
    expect(extractVersionFor({ plugins: [{ id: 'a', version: '3.1.0' }] }, 'a')).toBe('3.1.0');
    expect(extractVersionFor({ plugins: [{ id: 'b', version: '9.9.9' }] }, 'a')).toBeNull();
  });
});

describe('plugin updates: checkOnePlugin', () => {
  it('git: propone update cuando el tag es mayor', async () => {
    const r = await checkOnePlugin('demo', '1.0.0', { engine: '^1.0.0' }, { origin: 'https://github.com/x/demo' }, {
      lsRemoteFn: async () => ['v1.0.0', 'v1.2.0'],
    });
    expect(r.updateAvailable).toBe(true);
    expect(r.latest).toBe('1.2.0');
  });

  it('git: al día cuando no hay tag mayor', async () => {
    const r = await checkOnePlugin('demo', '1.2.0', {}, { origin: 'https://github.com/x/demo' }, {
      lsRemoteFn: async () => ['v1.0.0', 'v1.2.0'],
    });
    expect(r.updateAvailable).toBe(false);
    expect(r.reason).toBe('al-dia');
  });

  it('json: respeta engine incompatible', async () => {
    const r = await checkOnePlugin('demo', '1.0.0', {}, { origin: 'https://example.com/manifest.json' }, {
      fetchFn: async () => ({ id: 'demo', version: '2.0.0', engine: '^99.0.0' }),
    });
    expect(r.updateAvailable).toBe(true);
    expect(r.compatible).toBe(false);
  });

  it('built-ins se excluyen del chequeo en lote', async () => {
    const res = await checkForPluginUpdates(
      [
        { id: 'shell', version: '1.0.0', manifest: {}, record: {} },
        { id: 'mi-ext', version: '1.0.0', manifest: {}, record: { origin: 'https://github.com/x/mi-ext' } },
      ],
      { lsRemoteFn: async () => ['v9.9.9'] },
    );
    expect(res.total).toBe(1);
    expect(res.updates[0].pluginId).toBe('mi-ext');
    expect(res.updates[0].updateAvailable).toBe(true);
  });
});

describe('plugin updates: fuente store (T2b.4)', () => {
  const storeRecord = {
    source_type: 'marketplace',
    origin: 'https://market.example/api/v1/extensions/counter/install-info',
    ref: 'v1.0.0',
  };

  it('resolveUpdateSource prioriza la tienda sobre repository/updates del manifest', () => {
    const s = resolveUpdateSource(
      { updates: { url: 'https://example.com/manifest.json' }, repository: 'https://github.com/x/y' },
      storeRecord,
    );
    expect(s.kind).toBe('store');
    expect(s.url).toContain('/install-info');
  });

  it('propone update con la versión destino del install-info (recommended/latest)', async () => {
    let seenUrl = '';
    const r = await checkOnePlugin('counter', '1.0.0', {}, storeRecord, {
      fetchFn: async (url: string) => {
        seenUrl = url;
        return { recommended: { version: '1.5.0' }, latest: { version: '2.0.0' }, compatible: true };
      },
    });
    expect(seenUrl).toContain('appVersion=');
    expect(r.kind).toBe('store');
    expect(r.updateAvailable).toBe(true);
    expect(r.latest).toBe('1.5.0');
    expect(r.reason).toBe('store-version-mayor');
  });

  it('compatible:false del servidor se propaga (updateAvailable con aviso)', async () => {
    const r = await checkOnePlugin('counter', '1.0.0', {}, storeRecord, {
      fetchFn: async () => ({ recommended: null, latest: { version: '2.0.0' }, compatible: false }),
    });
    expect(r.updateAvailable).toBe(true);
    expect(r.compatible).toBe(false);
    expect(r.reason).toBe('store-requiere-app');
  });

  it('blocked en el servidor: no propone update', async () => {
    const r = await checkOnePlugin('counter', '1.0.0', {}, storeRecord, {
      fetchFn: async () => ({ blocked: { reason: 'reportado' }, latest: { version: '2.0.0' } }),
    });
    expect(r.updateAvailable).toBe(false);
    expect(r.reason).toBe('store-bloqueado');
  });

  it('servidor caído: el chequeo global no lanza y el resto de fuentes sigue', async () => {
    const res = await checkForPluginUpdates(
      [
        { id: 'counter', version: '1.0.0', manifest: {}, record: storeRecord },
        { id: 'mi-ext', version: '1.0.0', manifest: {}, record: { origin: 'https://github.com/x/mi-ext' } },
      ],
      {
        fetchFn: async () => { throw new Error('ECONNREFUSED'); },
        lsRemoteFn: async () => ['v9.9.9'],
      },
    );
    expect(res.total).toBe(2);
    const counter = res.updates.find((u) => u.pluginId === 'counter')!;
    expect(counter.updateAvailable).toBe(false);
    expect(counter.reason).toMatch(/^error:/);
    expect(res.updates.find((u) => u.pluginId === 'mi-ext')?.updateAvailable).toBe(true);
  });
});
