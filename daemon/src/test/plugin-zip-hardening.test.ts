/**
 * plugin-zip-hardening.test.ts — endurecimiento de extracción ZIP (tienda T2b.3).
 * La validación pura rechaza traversal/absolutas/disco/symlink/topes ANTES de
 * escribir en disco; la integración verifica que un ZIP forjado no escribe
 * fuera del staging y que un ZIP legítimo sigue instalando igual.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { claimDataDir, setDataDir } from './helpers/test-data-dir';

const CLAIM = claimDataDir('ld-zip-test-');
const TMP = CLAIM.dir;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getPluginsDir } from '../paths';
import {
  PluginLoader, validateZipEntries, MAX_ZIP_ENTRIES, type ZipEntryInfo,
} from '../plugin-loader';

let loader: PluginLoader;

function manifest(id: string) {
  return { id, name: `P ${id}`, version: '1.0.0', permissions: [], actions: [{ id: 'ping', name: 'Ping' }] };
}

beforeAll(async () => {
  setDataDir(TMP);
  await initDatabase();
  loader = new PluginLoader();
  const anyLoader = loader as any;
  try { await anyLoader.watcher?.close(); } catch {}
  anyLoader.watcher = undefined;
});

afterAll(() => {
  try { loader.dispose(); } catch {}
  CLAIM.restore();
  CLAIM.cleanup();
});

beforeEach(() => { setDataDir(TMP); });

describe('validateZipEntries (pura)', () => {
  const ok: ZipEntryInfo[] = [
    { name: 'mi-plugin/manifest.json', size: 200 },
    { name: 'mi-plugin/main.js', size: 100 },
    { name: 'mi-plugin/', isDirectory: true },
  ];

  it('acepta un ZIP legítimo', () => {
    expect(() => validateZipEntries(ok)).not.toThrow();
  });

  it('rechaza traversal, absolutas y prefijo de disco', () => {
    for (const name of ['../evil.js', 'a/../../evil.js', '/abs/path.js', 'C:\\evil.js', 'C:/evil.js', '\\evil.js']) {
      expect(() => validateZipEntries([{ name, size: 1 }])).toThrow(/ZIP rechazado/);
    }
  });

  it('rechaza symlinks declarados', () => {
    expect(() => validateZipEntries([{ name: 'link.js', size: 1, isSymlink: true }])).toThrow(/symlink/);
  });

  it('rechaza más de MAX_ZIP_ENTRIES ficheros (los directorios no cuentan)', () => {
    const many: ZipEntryInfo[] = Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, i) => ({ name: `f${i}.js`, size: 1 }));
    expect(() => validateZipEntries(many)).toThrow(/500/);
    const withDirs = [...many.slice(0, MAX_ZIP_ENTRIES), { name: 'carpeta/', isDirectory: true }];
    expect(() => validateZipEntries(withDirs)).not.toThrow();
  });

  it('rechaza descomprimido declarado gigante', () => {
    const big: ZipEntryInfo[] = [
      { name: 'a.bin', size: 60 * 1024 * 1024 },
      { name: 'b.bin', size: 60 * 1024 * 1024 },
    ];
    expect(() => validateZipEntries(big)).toThrow(/descomprimido/);
  });
});

describe('installPluginFromZip con ZIPs forjados', () => {
  function writeZip(zipPath: string, pluginId: string, build: (zip: AdmZip) => void): void {
    const zip = new AdmZip();
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest(pluginId))));
    zip.addFile('main.js', Buffer.from("export function register(api){ api.onAction('ping', async()=>'pong'); }"));
    build(zip);
    zip.writeZip(zipPath);
  }

  it('entrada ../evil.js: rechaza sin escribir fuera del staging', async () => {
    const zipPath = path.join(TMP, 'evil.zip');
    writeZip(zipPath, 'evilhard', (zip) => {
      const entry = zip.addFile('evil.js', Buffer.from('pwned'));
      // Forzar el nombre traversal en el central header (addFile lo normaliza).
      (entry as any).entryName = '../evil.js';
    });
    const pluginsBefore = fs.readdirSync(getPluginsDir()).sort();
    await expect(loader.installPluginFromZip(zipPath)).rejects.toThrow(/ZIP rechazado/);
    expect(fs.existsSync(path.join(TMP, 'evil.js'))).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(TMP), 'evil.js'))).toBe(false);
    expect(fs.existsSync(path.join(getPluginsDir(), 'evilhard'))).toBe(false);
    expect(fs.readdirSync(getPluginsDir()).sort()).toEqual(pluginsBefore);
  });

  it('501 ficheros diminutos: rechaza por el tope de entradas', async () => {
    const zipPath = path.join(TMP, 'many.zip');
    writeZip(zipPath, 'manyhard', (zip) => {
      for (let i = 0; i < MAX_ZIP_ENTRIES - 1; i++) zip.addFile(`extra/f${i}.txt`, Buffer.from('x'));
    });
    await expect(loader.installPluginFromZip(zipPath)).rejects.toThrow(/500|ficheros/);
    expect(fs.existsSync(path.join(getPluginsDir(), 'manyhard'))).toBe(false);
  });

  it('contenido declarado gigante (ceros altamente compresibles): rechaza antes de extraer', async () => {
    const zipPath = path.join(TMP, 'big.zip');
    writeZip(zipPath, 'bighard', (zip) => zip.addFile('big.bin', Buffer.alloc(101 * 1024 * 1024)));
    await expect(loader.installPluginFromZip(zipPath)).rejects.toThrow(/descomprimido/);
    expect(fs.existsSync(path.join(getPluginsDir(), 'bighard'))).toBe(false);
  });

  it('un ZIP legítimo sigue instalando igual que antes', async () => {
    const zipPath = path.join(TMP, 'ok.zip');
    writeZip(zipPath, 'ziphard', (zip) => zip.addFile('extra/nota.txt', Buffer.from('hola')));
    const id = await loader.installPluginFromZip(zipPath);
    expect(id).toBe('ziphard');
    expect(loader.getPlugin('ziphard')).toBeDefined();
    await loader.uninstallPlugin('ziphard');
  });
});
