/**
 * plugin-loader.test.ts — PHASE 2 at the PluginLoader/ActionRunner level.
 *
 * Covers:
 *  (d) clean reload after changing `main.js` (new worker, no module
 *      leak: the old handler stops being used and the new one replies).
 *  (e) a sample plugin with the historical `register(api)`/`onAction` API
 *      keeps working end-to-end via ActionRunner, and `emitEvent` propagates
 *      to the injected broadcaster (it used to be a no-op).
 *  Extra: a plugin that crashes in register does not bring the loader down.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { claimDataDir, setDataDir } from './helpers/test-data-dir';

// Data-dir isolation between files (see helpers/test-data-dir.ts):
// `process.env` is global to the `bun test` process. Pinning only the var
// in one file made another file redirect getPluginsDir() to ITS tmpdir while this test wrote
// into its own → "Plugin manifest not found" on CI only.
const CLAIM = claimDataDir('ld-loader-test-');
const TMP = CLAIM.dir;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getPluginsDir } from '../paths';
import { PluginLoader } from '../plugin-loader';
import { ActionRunner } from '../action-runner';

let loader: PluginLoader;
let runner: ActionRunner;

function writePlugin(id: string, manifest: any, mainJs: string): void {
  // Reclaims its own data-dir: another file may have changed it after
  // the imports (OS-dependent discovery order on CI).
  setDataDir(TMP);
  const dir = path.join(getPluginsDir(), id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'main.js'), mainJs);
}

beforeAll(async () => {
  setDataDir(TMP);
  fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });
  await initDatabase();
  loader = new PluginLoader();
  // Closing the chokidar watcher: tests do an explicit reload, so
  // the watcher is stopped from firing concurrent reloads while fixtures are written.
  const anyLoader = loader as any;
  try { await anyLoader.watcher?.close(); } catch {}
  anyLoader.watcher = undefined;
  runner = new ActionRunner(loader);
});

afterAll(() => {
  try { runner.dispose(); } catch {}
  try { loader.dispose(); } catch {}
  CLAIM.restore();
  CLAIM.cleanup();
});

// In case another file reclaims the data-dir between tests of the same file.
beforeEach(() => {
  setDataDir(TMP);
});

describe('PluginLoader sobre Workers', () => {
  it('(d) reload limpio tras cambiar main.js', async () => {
    const manifest = {
      id: 'replug', name: 'Replug', version: '1.0.0', permissions: [],
      actions: [{ id: 'eco', name: 'Eco' }],
    };
    writePlugin('replug', manifest, [
      'export function register(api) {',
      "  api.onAction('eco', async (params) => 'v1:' + params.v);",
      '}',
    ].join('\n'));

    expect(await loader.loadPlugin('replug')).toBe(true);
    const h1 = loader.getExternalHandler('replug.eco');
    expect(h1).toBeDefined();
    expect(await (h1 as Function)({ v: 'a' }, {})).toBe('v1:a');

    // Changing the code and reloading: the new worker must reply.
    writePlugin('replug', manifest, [
      'export function register(api) {',
      "  api.onAction('eco', async (params) => 'v2:' + params.v);",
      '}',
    ].join('\n'));
    expect(await loader.reloadPlugin('replug')).toBe(true);
    expect(loader.getPluginError('replug')).toBeNull();
    const h2 = loader.getExternalHandler('replug.eco');
    expect(h2).toBeDefined();
    expect(h2).not.toBe(h1); // new handler = new worker, no module leak
    expect(await (h2 as Function)({ v: 'b' }, {})).toBe('v2:b');

    loader.unloadPlugin('replug');
    expect(loader.getExternalHandler('replug.eco')).toBeUndefined();
  });

  it('(e) ejemplo register/onAction end-to-end + emitEvent propaga', async () => {
    const broadcasted: any[] = [];
    loader.setWebSocketManager({
      broadcast: (eventType: string, payload: any, topic?: string) => {
        broadcasted.push({ eventType, payload, topic });
      },
    });
    // Same API as the dev.sh sample plugin (legacy 'emitEvent' permission).
    const manifest = {
      id: 'com.bundeck.ejemplo', name: 'Plugin de Ejemplo', version: '1.0.0',
      description: 'Plugin de demostración', author: 'BunDeck Team',
      permissions: ['emitEvent'],
      actions: [{ id: 'saludo', name: 'Decir Hola', timeoutMs: 5000 }],
    };
    writePlugin('com.bundeck.ejemplo', manifest, [
      'export function register(api) {',
      "  api.onAction('saludo', async ({ args }) => {",
      '    const nombre = args.nombre || \'Mundo\';',
      '    const entusiasmo = args.entusiasmo || 5;',
      "    const mensaje = 'Hola ' + nombre + '!'.repeat(Math.min(entusiasmo, 10));",
      "    api.emitEvent('log', { message: 'Saludo: ' + mensaje });",
      "    api.log('info', 'Saludo para: ' + nombre);",
      '    return { success: true, message: mensaje };',
      '  });',
      '}',
    ].join('\n'));

    expect(await loader.loadPlugin('com.bundeck.ejemplo')).toBe(true);

    const result = await runner.executeAction(
      {
        id: 'e2e-1',
        type: 'com.bundeck.ejemplo.saludo',
        parameters: { args: { nombre: 'Ada', entusiasmo: 3 } },
      },
      { timestamp: Date.now(), buttonId: 'btn-1', pageId: 'p-1', profileId: 'prof-1' }
    );
    expect(result.success).toBe(true);
    expect((result.result as any).message).toContain('Ada');

    const pluginEvents = broadcasted.filter(b => b.eventType === 'plugin.event');
    expect(pluginEvents.length).toBeGreaterThanOrEqual(1);
    expect(pluginEvents[0].payload.pluginId).toBe('com.bundeck.ejemplo');
    expect(pluginEvents[0].payload.eventName).toBe('log');
  });

  it('crash en register no tumba el loader', async () => {
    const manifest = {
      id: 'crasher', name: 'Crasher', version: '1.0.0', permissions: [],
      actions: [{ id: 'x', name: 'X' }],
    };
    writePlugin('crasher', manifest, 'export function register(api) { throw new Error(\'pum\'); }');
    expect(await loader.loadPlugin('crasher')).toBe(false);
    expect(loader.getPluginError('crasher')).toMatch(/pum/);

    // The index stays complete and the rest of the loader works.
    expect(loader.getAction('crasher.x')).toBeDefined();
    const err = await (loader.getExternalHandler('crasher.x') as Function)({}, {})
      .then(() => null, (e: Error) => e);
    expect(err!.message).toMatch(/en error/);

    // Another plugin loads normally after the crash.
    const okManifest = {
      id: 'tras-crash', name: 'Ok', version: '1.0.0', permissions: [],
      actions: [{ id: 'ping', name: 'Ping' }],
    };
    writePlugin('tras-crash', okManifest, [
      'export function register(api) {',
      "  api.onAction('ping', async () => 'pong');",
      '}',
    ].join('\n'));
    expect(await loader.loadPlugin('tras-crash')).toBe(true);
    expect(await (loader.getExternalHandler('tras-crash.ping') as Function)({}, {})).toBe('pong');
  });
});
