/** Mapeo catalogo daemon -> filas builtin (sin daemon real): fixture de respuesta. */
import { describe, it, expect } from 'bun:test';
import { mapCatalogToSeedRows } from '../src/seed-map';

describe('mapCatalogToSeedRows', () => {
  it('mapea entradas validas y descarta las que no traen id', () => {
    const rows = mapCatalogToSeedRows({
      plugins: [
        {
          id: 'obs', name: 'OBS Studio', version: '2.0.1', description: 'Escenas',
          author: 'BunDeck', category: 'integrations', permissions: ['network'],
          compatibility: { os: ['win32', 'linux'], minVersion: '^1.5.0' },
          keywords: ['obs', 'streaming'], engine: '^1.5.0',
          actions: [{ id: 'scene', name: 'Escena', surface: 'control', component: 'stream-studio', size: { w: 2, h: 1 } }],
        },
        { name: 'Sin id', description: 'fuera' },
        {
          id: 'com.ejemplo.x', name: 'X', version: '0.1.0', description: '',
          repository: 'https://github.com/alguien/x', keywords: Array.from({ length: 30 }, (_, i) => `k${i}`),
        },
      ],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      slug: 'obs', title: 'OBS Studio', summary: 'Escenas', category: 'integrations',
      authorName: 'BunDeck', engine: '^1.5.0', os: ['win32', 'linux'], permissions: ['network'],
    });
    expect(rows[0].previewData).toMatchObject({
      kind: 'control', action: { type: 'obs.scene' }, size: { w: 2, h: 1 },
    });
    expect(rows[1].slug).toBe('com.ejemplo.x');
    expect(rows[1].repoHost).toBe('github');
    expect(rows[1].tags).toHaveLength(20);
  });

  it('payload sin plugins produce cero filas (el script aborta con su mensaje)', () => {
    expect(mapCatalogToSeedRows({ plugins: [] })).toEqual([]);
    expect(mapCatalogToSeedRows(null)).toEqual([]);
    expect(mapCatalogToSeedRows(undefined)).toEqual([]);
  });
});
