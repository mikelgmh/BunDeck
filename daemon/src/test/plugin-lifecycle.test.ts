/**
 * plugin-lifecycle.test.ts — marketplace lifecycle:
 * install (staging/atomic) → enable/disable → update → rollback,
 * and disabled-does-not-run.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { claimDataDir, setDataDir } from './helpers/test-data-dir';

const CLAIM = claimDataDir('ld-lifecycle-test-');
const TMP = CLAIM.dir;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { PluginLoader } from '../plugin-loader';

let loader: PluginLoader;

function writeSrcPlugin(dir: string, manifest: any, mainJs: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'main.js'), mainJs);
}

function manifest(id: string, version: string, extra: any = {}) {
  return {
    id, name: `P ${id}`, version, permissions: [],
    actions: [{ id: 'ping', name: 'Ping' }],
    ...extra,
  };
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

describe('Plugin lifecycle (marketplace)', () => {
  it('install desde directorio + enable/disable gobierna la carga', async () => {
    const src = path.join(TMP, 'src-lc1');
    writeSrcPlugin(src, manifest('lc1', '1.0.0'), [
      'export function register(api) {',
      "  api.onAction('ping', async () => 'pong-1');",
      '}',
    ].join('\n'));

    const id = await loader.installPluginFromDirectory(src, { enabled: true });
    expect(id).toBe('lc1');
    expect(loader.getPlugin('lc1')).toBeDefined();
    const h1 = loader.getExternalHandler('lc1.ping') as Function;
    expect(await h1({}, {})).toBe('pong-1');

    // Disable: it unloads and loadPlugin without force does not load it
    await loader.disablePlugin('lc1');
    expect(loader.getPlugin('lc1')).toBeUndefined();
    expect(await loader.loadPlugin('lc1')).toBe(false);

    // Enable: loads again
    expect(await loader.enablePlugin('lc1')).toBe(true);
    const h2 = loader.getExternalHandler('lc1.ping') as Function;
    expect(await h2({}, {})).toBe('pong-1');

    await loader.uninstallPlugin('lc1');
    expect(loader.getPlugin('lc1')).toBeUndefined();
  });

  it('descubrimiento FS registra deshabilitado y no ejecuta', async () => {
    const dir = path.join(TMP, 'plugins', 'lc-fs');
    writeSrcPlugin(dir, manifest('lc-fs', '1.0.0'), [
      'export function register(api) {',
      "  api.onAction('ping', async () => 'hola');",
      '}',
    ].join('\n'));
    // Simulates startup: loadAllPlugins must not load the unregistered FS
    await loader.loadAllPlugins();
    expect(loader.getPlugin('lc-fs')).toBeUndefined();
    // But it stays registered as disabled
    const st = loader.getStatus('lc-fs');
    expect(st).not.toBeNull();
    expect(st.enabled).toBe(false);
    await loader.uninstallPlugin('lc-fs');
  });

  it('update atómico + rollback', async () => {
    const srcV1 = path.join(TMP, 'src-lc2-v1');
    writeSrcPlugin(srcV1, manifest('lc2', '1.0.0'), [
      'export function register(api) {',
      "  api.onAction('ping', async () => 'v1');",
      '}',
    ].join('\n'));
    await loader.installPluginFromDirectory(srcV1, { enabled: true });
    expect(await (loader.getExternalHandler('lc2.ping') as Function)({}, {})).toBe('v1');

    const srcV2 = path.join(TMP, 'src-lc2-v2');
    writeSrcPlugin(srcV2, manifest('lc2', '1.1.0'), [
      'export function register(api) {',
      "  api.onAction('ping', async () => 'v2');",
      '}',
    ].join('\n'));
    await loader.updatePlugin('lc2', { dir: srcV2 });
    expect(loader.getStatus('lc2').version).toBe('1.1.0');
    expect(await (loader.getExternalHandler('lc2.ping') as Function)({}, {})).toBe('v2');

    // Rollback to v1
    expect(await loader.rollbackPlugin('lc2')).toBe(true);
    expect(loader.getStatus('lc2').version).toBe('1.0.0');
    expect(await (loader.getExternalHandler('lc2.ping') as Function)({}, {})).toBe('v1');

    await loader.uninstallPlugin('lc2');
  });

  it('downgrade bloqueado sin force + update roto revierte', async () => {
    const srcV2 = path.join(TMP, 'src-lc3-v2');
    writeSrcPlugin(srcV2, manifest('lc3', '2.0.0'), [
      'export function register(api) {',
      "  api.onAction('ping', async () => 'v2');",
      '}',
    ].join('\n'));
    await loader.installPluginFromDirectory(srcV2, { enabled: true });

    const srcV1 = path.join(TMP, 'src-lc3-v1');
    writeSrcPlugin(srcV1, manifest('lc3', '1.0.0'), [
      'export function register(api) {',
      "  api.onAction('ping', async () => 'v1');",
      '}',
    ].join('\n'));
    let err: Error | null = null;
    try { await loader.updatePlugin('lc3', { dir: srcV1 }); } catch (e) { err = e as Error; }
    expect(err).not.toBeNull();
    expect(loader.getStatus('lc3').version).toBe('2.0.0');

    // Update with an invalid manifest does not touch the active version
    const srcBad = path.join(TMP, 'src-lc3-bad');
    fs.mkdirSync(srcBad, { recursive: true });
    fs.writeFileSync(path.join(srcBad, 'manifest.json'), JSON.stringify({ id: 'lc3', name: 'x' }));
    fs.writeFileSync(path.join(srcBad, 'main.js'), 'export function register(){}');
    err = null;
    try { await loader.updatePlugin('lc3', { dir: srcBad }); } catch (e) { err = e as Error; }
    expect(err).not.toBeNull();
    expect(loader.getStatus('lc3').version).toBe('2.0.0');
    expect(await (loader.getExternalHandler('lc3.ping') as Function)({}, {})).toBe('v2');

    await loader.uninstallPlugin('lc3');
  });

  it('builtins Tier-3 (tuya) se activan y desactivan sin reinstalar', async () => {
    const { DatabaseService } = await import('../db');
    const { getNativeManifests } = await import('../plugins/index');
    const db = new DatabaseService();
    const manifest = (getNativeManifests() as any[]).find((m) => m.id === 'tuya');
    expect(manifest).toBeDefined();
    // The real DB seeds it disabled; the mock starts empty: ensure registration.
    if (!db.getPlugin('tuya')) {
      db.upsertPluginRecord({ id: 'tuya', name: 'Tuya', version: manifest.version, manifest, enabled: 0, source_type: 'builtin' } as any);
    } else {
      await loader.disablePlugin('tuya');
    }
    expect(loader.getPlugin('tuya')).toBeUndefined();
    expect(await loader.enablePlugin('tuya')).toBe(true);
    expect(loader.getPlugin('tuya')).toBeDefined();
    expect(loader.getAction('tuya.device-list')).toBeDefined();
    expect(await loader.disablePlugin('tuya')).toBe(true);
    expect(loader.getPlugin('tuya')).toBeUndefined();
  });
});
