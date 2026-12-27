/**
 * index.test.ts — Electrobun host lifecycle (src/bun/index.ts).
 * - The tray's "Salir" must close the daemon (via its admin endpoint, which works
 *   even if the user started the daemon on their own) + kill children.
 * - shutdownAll never throws, even with nothing to shut down.
 */
import { describe, it, expect } from 'bun:test';

// The entrypoint boots on its own (the Electrobun launcher evaluates it as
// a module): to test side-effect-free, set the flag BEFORE the dynamic
// import — with a static import main() would already have booted.
process.env.BUNDECK_HOST_TEST = '1';
const { shutdownAll, findLauncherBinary, spawnLauncher, shouldHostManageDaemon } = await import('./index');

function fakeChild() {
  const calls: string[] = [];
  return {
    calls,
    proc: {
      exitCode: null as number | null,
      // No pid: killTree does not attempt a real taskkill in the test
      pid: undefined as unknown as number,
      kill: () => {
        calls.push('kill');
        return true;
      },
    } as any,
  };
}

describe('electrobun host shutdown', () => {
  it('apaga front + daemon por API + kill de hijos', async () => {
    const front = fakeChild();
    const daemon = fakeChild();
    const fetches: Array<{ url: string; init: any }> = [];
    const kills: string[] = [];
    await shutdownAll({
      fetchFn: (async (url: string, init?: any) => {
        fetches.push({ url, init });
        return { ok: true };
      }) as any,
      killChild: ((c: any, label: string) => {
        if (c) {
          kills.push(label);
          c.kill();
        }
      }) as any,
      takeDaemon: () => daemon.proc,
      takeFrontend: () => front.proc,
      apiPort: 3999,
    });
    expect(fetches).toHaveLength(1);
    expect(fetches[0].url).toBe('http://localhost:3999/api/v1/admin/shutdown');
    expect(fetches[0].init.method).toBe('POST');
    expect(kills).toEqual(['front', 'daemon']);
    expect(front.calls).toEqual(['kill']);
    expect(daemon.calls).toEqual(['kill']);
  });

  it('no falla si no hay daemon (fetch rechaza, sin hijos)', async () => {
    const kills: string[] = [];
    await shutdownAll({
      fetchFn: (async () => {
        throw new Error('ECONNREFUSED');
      }) as any,
      killChild: ((c: any, label: string) => {
        if (c) kills.push(label);
      }) as any,
      takeDaemon: () => null,
      takeFrontend: () => null,
      apiPort: 3999,
    });
    expect(kills).toEqual([]);
  });
});

describe('electrobun host launcher GPUI', () => {
  it('findLauncherBinary respeta el override BUNDECK_LAUNCHER si existe', async () => {
    const tmp = `${process.env.TEMP ?? '/tmp'}/ld-launcher-probe-${Date.now()}`;
    await Bun.write(tmp, 'probe');
    try {
      expect(findLauncherBinary(tmp)).toBe(tmp);
    } finally {
      try {
        await Bun.$`rm -f ${tmp}`.quiet();
      } catch { /* noop */ }
    }
  });

  it('spawnLauncher lanza el binario y devuelve true', () => {
    const seen: string[] = [];
    const logs: string[] = [];
    const ok = spawnLauncher({
      binary: '/tmp/fake-launcher',
      spawnFn: (bin: string) => {
        seen.push(bin);
      },
      onLog: (m: string) => {
        logs.push(m);
      },
    });
    expect(ok).toBe(true);
    expect(seen).toEqual(['/tmp/fake-launcher']);
    expect(logs.some((m) => m.includes('se omite BrowserWindow'))).toBe(true);
  });

  it('spawnLauncher sin binario devuelve false sin spawnear', () => {
    let called = 0;
    const ok = spawnLauncher({
      binary: null,
      spawnFn: () => {
        called++;
      },
      onLog: () => {},
    });
    expect(ok).toBe(false);
    expect(called).toBe(0);
  });

  it('spawnLauncher con spawn fallido devuelve false', () => {
    const logs: string[] = [];
    const ok = spawnLauncher({
      binary: '/tmp/fake-launcher',
      spawnFn: () => {
        throw new Error('ENOENT');
      },
      onLog: (m: string) => {
        logs.push(m);
      },
    });
    expect(ok).toBe(false);
    expect(logs.some((m) => m.includes('No se pudo lanzar'))).toBe(true);
  });
});

describe('shouldHostManageDaemon (host dev-only, launcher dueño en prod)', () => {
  it('en dev gestiona el daemon por defecto', () => {
    expect(shouldHostManageDaemon({} as any, true)).toBe(true);
  });
  it('en prod no spawnea (el launcher Rust es el dueño)', () => {
    expect(shouldHostManageDaemon({} as any, false)).toBe(false);
  });
  it('BUNDECK_MANAGED=1 nunca duplica (ni en dev)', () => {
    expect(shouldHostManageDaemon({ BUNDECK_MANAGED: '1' } as any, true)).toBe(false);
  });
  it('override explícito manda sobre el modo', () => {
    expect(shouldHostManageDaemon({ BUNDECK_HOST_MANAGE_DAEMON: '1' } as any, false)).toBe(true);
    expect(shouldHostManageDaemon({ BUNDECK_HOST_MANAGE_DAEMON: '0' } as any, true)).toBe(false);
  });
});
