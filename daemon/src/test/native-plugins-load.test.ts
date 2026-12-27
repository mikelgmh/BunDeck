/**
 * native-plugins-load.test.ts — regression: ALL native plugins must
 * load in the PluginLoader.
 *
 * Bug: `BUILT_IN_IDS` only listed 15 ids while `installBuiltInPlugins`
 * registers 42. The remaining 27 (discord, timer, flow, clipboard, ...) were
 * treated as external, failed with "registrado pero sin carpeta" on
 * every startup and their actions did NOT appear in GET /plugins/actions
 * (the UI action library came out incomplete and took forever to
 * "load" what never arrived).
 *
 * Suite note: `action-runner.test.ts` installs a process-GLOBAL
 * mock.module('../db'); this file seeds its own registrations to be
 * hermetic both isolated (real DB) and in the full suite (mock).
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-native-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import { PluginLoader, isBuiltIn } from '../plugin-loader';
import { getNativeManifests } from '../plugins/index';

let loader: PluginLoader;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  // Hermetic seed: all 42 natives enabled, with or without a real DB.
  const db = new DatabaseService();
  const now = Date.now();
  for (const m of getNativeManifests() as any[]) {
    db.installPlugin({
      id: m.id,
      name: m.name,
      version: m.version,
      manifest: m,
      enabled: 1,
      installed_at: now,
    } as any);
  }
  loader = new PluginLoader();
  // Closing the chokidar watcher: as in plugin-loader.test.ts, tests
  // load explicitly, avoiding FS noise.
  const anyLoader = loader as any;
  try { await anyLoader.watcher?.close(); } catch {}
  anyLoader.watcher = undefined;
});

afterAll(() => {
  try { (loader as any).dispose?.(); } catch {}
});

describe('native plugins load', () => {
  it('isBuiltIn cubre todos los manifiestos nativos', () => {
    const natives = getNativeManifests();
    expect(natives.length).toBeGreaterThan(15);
    const missing = natives
      .map((m: any) => m?.id)
      .filter((id: string) => !isBuiltIn(id));
    expect(missing).toEqual([]);
  });

  it('loadAllPlugins carga todos los nativos con sus acciones', async () => {
    await loader.loadAllPlugins();
    const natives = getNativeManifests();
    expect(loader.getLoadedPlugins().size).toBe(natives.length);

    const actions = loader.getPluginActions();
    // Sampling those that used to fail with "sin carpeta":
    for (const full of [
      'discord.toggle-mute',
      'timer.start',
      'flow.wait',
      'clipboard.save-slot',
      'multiaction.run-sequence',
      'profile-auto.switch-profile',
      'audio-mixer.app-volume',
      'window-manager.window-action',
    ]) {
      expect(actions.has(full)).toBe(true);
    }
    // 42 plugins add up to well above the previous 15's 52 actions.
    expect(actions.size).toBeGreaterThan(100);
  });

  it('loadPlugin directo de un nativo sin carpeta en disco', async () => {
    expect(await loader.loadPlugin('timer')).toBe(true);
    expect(loader.getLoadedPlugins().has('timer')).toBe(true);
  });
});
