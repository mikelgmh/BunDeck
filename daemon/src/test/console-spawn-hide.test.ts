/**
 * console-spawn-hide.test.ts — every background child must spawn hidden on Windows.
 *
 * Regression: the GUI launcher runs without a console, so any console-subsystem
 * child spawned without `windowsHide: true` gets its own visible conhost window
 * flash. These tests stub `Bun.spawn` and drive the real code paths, asserting
 * the hidden flag is passed through (Bun accepts both the argv form
 * `spawn(cmd, opts)` and the object form `spawn({ cmd, ...opts })`).
 */
import { describe, it, expect, afterEach } from 'bun:test';

const realSpawn = Bun.spawn;
let captured: Array<{ cmd: unknown; opts: any }> = [];

function stubSpawn(fakeProc: any) {
  captured = [];
  (Bun as any).spawn = ((cmd: any, opts?: any) => {
    captured.push({ cmd, opts });
    return fakeProc;
  }) as typeof Bun.spawn;
}

/** windowsHide may travel in the options arg (argv form) or inside the object (object form). */
function spawnOptions(entry: { cmd: unknown; opts: any }): any {
  if (entry.opts !== undefined) return entry.opts;
  if (typeof entry.cmd === 'object' && entry.cmd !== null) return entry.cmd;
  return undefined;
}

function expectAllHidden() {
  expect(captured.length).toBeGreaterThan(0);
  for (const entry of captured) {
    expect(spawnOptions(entry)?.windowsHide).toBe(true);
  }
}

afterEach(() => {
  (Bun as any).spawn = realSpawn;
  captured = [];
  delete process.env.DEV_MODE;
});

describe('background spawns stay hidden (windowsHide)', () => {
  it('input-macro replay hides its helper console', async () => {
    const { OsMacroEventPlayer } = await import('../plugins/input-macro.plugin');
    stubSpawn({ exited: Promise.resolve(0), exitCode: 0, kill() {} });
    const player = new OsMacroEventPlayer();
    // key-down always spawns a helper (powershell / osascript / xdotool by platform).
    await player.playEvent({ kind: 'key-down', key: 'a', dtMs: 0 } as any);
    expectAllHidden();
  });

  it('plugin update check hides git ls-remote', async () => {
    const { checkOnePlugin } = await import('../plugin-updates');
    stubSpawn({
      exited: Promise.resolve(0),
      exitCode: 0,
      stdout: 'abc\trefs/tags/v1.2.0\n',
      stderr: '',
    });
    const r = await checkOnePlugin('demo', '1.0.0', {}, { origin: 'https://github.com/x/demo' });
    expect(r.latest).toBe('1.2.0');
    expectAllHidden();
  });

  it('dev web-dist rebuild hides its npm build console', async () => {
    process.env.DEV_MODE = 'true';
    const { mkdtempSync, mkdirSync, writeFileSync, utimesSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { maybeRebuildWebDist, __resetWebDistRebuildForTests } = await import('../http/handler');

    const root = mkdtempSync(join(tmpdir(), 'ld-hidden-rebuild-'));
    const src = join(root, 'src');
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'App.vue'), '<template/>');
    const dist = join(root, 'dist');
    mkdirSync(dist, { recursive: true });
    const distIndex = join(dist, 'index.html');
    writeFileSync(distIndex, '<html/>');
    const now = Date.now() / 1000;
    utimesSync(distIndex, now - 100, now - 100);
    utimesSync(join(src, 'App.vue'), now, now);

    __resetWebDistRebuildForTests();
    stubSpawn({ exited: Promise.resolve(0) });
    const started = await maybeRebuildWebDist({ srcDir: src, distIndex });
    expect(started).toBe(true);
    expectAllHidden();
    // Let the detached .then() settle, then reset the single-flight guard.
    await new Promise((r) => setTimeout(r, 10));
    __resetWebDistRebuildForTests();
  });
});
