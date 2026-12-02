/**
 * updates.test.ts — endurece el nuevo `daemon/src/api/updates.ts`:
 *  - `isNewerVersion` (incl. instalado "dev").
 *  - `GET /api/v1/update/status` sin layout → `managed:false`.
 *  - `status` gestionado con fixture (active.json + versions/<ver>/ íntegro +
 *    pending-update.json): `stagedComplete` true/false.
 *  - `POST /download` y `/apply` encolan `update-request.json`.
 *  - Invitado LAN (`via: 'invite'`) → 403 en download/apply.
 *  - `POST /check` con `fetch` mockeado (sin red real).
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DATA_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-updates-data-'));
process.env.BUNDECK_DATA_DIR = DATA_TMP;

import { handleUpdates, isNewerVersion, resolveInstallRoot, migrateLegacyLayout, writeActiveAtomic } from './src/api/updates';
import { markLanContext } from './src/http/lan-guard';
import { getVersion } from './src/version';

const dummyCtx = (p: string, m: string) =>
  ({
    url: new URL(`http://localhost:3001${p}`),
    method: m,
    path: p,
    db: {},
    services: {},
  }) as any;

const req = (p: string, m: string, body?: unknown) =>
  new Request(`http://localhost:3001${p}`, {
    method: m,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

let prevInstallDir: string | undefined;
let prevDataDir: string | undefined;

beforeEach(() => {
  prevInstallDir = process.env.BUNDECK_INSTALL_DIR;
  prevDataDir = process.env.BUNDECK_DATA_DIR;
  process.env.BUNDECK_DATA_DIR = DATA_TMP;
});

afterEach(() => {
  if (prevInstallDir === undefined) delete process.env.BUNDECK_INSTALL_DIR;
  else process.env.BUNDECK_INSTALL_DIR = prevInstallDir;
  if (prevDataDir === undefined) delete process.env.BUNDECK_DATA_DIR;
  else process.env.BUNDECK_DATA_DIR = prevDataDir;
  const g = globalThis as any;
  if (g.__origFetch) {
    globalThis.fetch = g.__origFetch;
    delete g.__origFetch;
  }
});

/** Raíz gestionada mínima: active.json + stage íntegro + pending. */
function makeManagedRoot(version = '9.9.9', active = '1.2.3'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-updates-root-'));
  fs.writeFileSync(path.join(root, 'active.json'), JSON.stringify({ version: active }));
  const stage = path.join(root, 'versions', version);
  fs.mkdirSync(path.join(stage, 'web-dist'), { recursive: true });
  // Ambas variantes de sufijo para ser independientes de la plataforma.
  for (const suffix of ['', '.exe']) {
    for (const bin of ['bundeck-daemon', 'bundeck-cli', 'bundeck-launcher', 'bundeck-updater']) {
      fs.writeFileSync(path.join(stage, `${bin}${suffix}`), '');
    }
  }
  fs.writeFileSync(path.join(stage, 'web-dist', 'index.html'), '<html></html>');
  fs.writeFileSync(path.join(root, 'pending-update.json'), JSON.stringify({ version }));
  return root;
}

function mockFetchManifest(manifest: unknown) {
  const g = globalThis as any;
  if (!g.__origFetch) g.__origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(manifest), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as any;
}

function manifestDoc(version: string) {
  const asset = (t: string) => ({
    bundle: `bundeck-v${version}-${t}.zip`,
    url: `https://github.com/mikelgmh/BunDeck/releases/download/v${version}/bundeck-v${version}-${t}.zip`,
    sha256: 'a'.repeat(64),
    size: 1234,
    signature: 'b'.repeat(128),
  });
  return {
    version,
    channel: 'beta',
    assets: { 'windows-x64': asset('windows-x64'), 'linux-x64': asset('linux-x64'), 'darwin-x64': asset('darwin-x64') },
  };
}

describe('isNewerVersion', () => {
  it('compara semver parte a parte', () => {
    expect(isNewerVersion('1.0.0', '1.0.1')).toBe(true);
    expect(isNewerVersion('1.0.1', '1.0.0')).toBe(false);
    expect(isNewerVersion('1.0.0', '1.0.0')).toBe(false);
    expect(isNewerVersion('1.2', '1.2.1')).toBe(true);
    expect(isNewerVersion('1.10.0', '1.9.9')).toBe(false);
    expect(isNewerVersion('2.0', '10.0')).toBe(true);
  });

  it('tolera prefijo v y segmentos con sufijos', () => {
    expect(isNewerVersion('v1.2.3', '1.2.4')).toBe(true);
    expect(isNewerVersion('1.2.3', 'v1.2.3')).toBe(false);
  });

  it('"dev" instalado siempre tiene update pendiente', () => {
    expect(isNewerVersion('dev', '0.0.1')).toBe(true);
    expect(isNewerVersion('dev', '99.99.99')).toBe(true);
  });
});

describe('GET /api/v1/update/status', () => {
  it('sin layout (BUNDECK_INSTALL_DIR a dir vacío) → managed:false', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-updates-empty-'));
    process.env.BUNDECK_INSTALL_DIR = empty;
    expect(resolveInstallRoot()).toBeNull();
    const res = await handleUpdates(req('/api/v1/update/status', 'GET'), dummyCtx('/api/v1/update/status', 'GET'));
    expect(res).not.toBeNull();
    const body = (await res!.json()) as any;
    expect(body.managed).toBe(false);
    expect(body.pending).toBeNull();
    expect(body.stagedComplete).toBe(false);
    expect(typeof body.current).toBe('string');
    fs.rmSync(empty, { recursive: true, force: true });
  });

  it('sin BUNDECK_INSTALL_DIR y sin layout en execPath → managed:false', async () => {
    delete process.env.BUNDECK_INSTALL_DIR;
    // En el entorno de test execPath es el binario de bun: no hay
    // active.json/versions/ hacia arriba en pocos niveles (o si lo hubiera,
    // este test lo detectaría como managed y fallaría con razón).
    const res = await handleUpdates(req('/api/v1/update/status', 'GET'), dummyCtx('/api/v1/update/status', 'GET'));
    const body = (await res!.json()) as any;
    expect(body.managed).toBe(false);
  });

  it('con fixture gestionada → managed:true, pending y stagedComplete:true', async () => {
    const root = makeManagedRoot();
    try {
      process.env.BUNDECK_INSTALL_DIR = root;
      expect(resolveInstallRoot()).toBe(root);
      const res = await handleUpdates(req('/api/v1/update/status', 'GET'), dummyCtx('/api/v1/update/status', 'GET'));
      const body = (await res!.json()) as any;
      expect(body.managed).toBe(true);
      expect(body.active).toBe('1.2.3');
      expect(body.pending).toBe('9.9.9');
      expect(body.stagedComplete).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('stage incompleto → stagedComplete:false y pending:null', async () => {
    const root = makeManagedRoot();
    try {
      // Rompe el stage: sin web-dist/index.html ya no está íntegro.
      fs.rmSync(path.join(root, 'versions', '9.9.9', 'web-dist', 'index.html'), { force: true });
      process.env.BUNDECK_INSTALL_DIR = root;
      const res = await handleUpdates(req('/api/v1/update/status', 'GET'), dummyCtx('/api/v1/update/status', 'GET'));
      const body = (await res!.json()) as any;
      expect(body.managed).toBe(true);
      expect(body.stagedComplete).toBe(false);
      expect(body.pending).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('pending a versión inexistente → stagedComplete:false y pending:null', async () => {
    const root = makeManagedRoot('9.9.9');
    try {
      fs.writeFileSync(path.join(root, 'pending-update.json'), JSON.stringify({ version: '8.8.8' }));
      process.env.BUNDECK_INSTALL_DIR = root;
      const res = await handleUpdates(req('/api/v1/update/status', 'GET'), dummyCtx('/api/v1/update/status', 'GET'));
      const body = (await res!.json()) as any;
      expect(body.stagedComplete).toBe(false);
      expect(body.pending).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('POST /api/v1/update/download y /apply', () => {
  it('encolan update-request.json y status sigue reflejando el pending', async () => {
    const root = makeManagedRoot();
    try {
      process.env.BUNDECK_INSTALL_DIR = root;
      const dl = await handleUpdates(
        req('/api/v1/update/download', 'POST', { version: '9.9.9' }),
        dummyCtx('/api/v1/update/download', 'POST'),
      );
      expect(dl!.status).toBe(200);
      expect(await dl!.json()).toMatchObject({ success: true, queued: 'download', version: '9.9.9' });
      expect(JSON.parse(fs.readFileSync(path.join(root, 'update-request.json'), 'utf8'))).toMatchObject({
        action: 'download',
        version: '9.9.9',
      });

      const ap = await handleUpdates(
        req('/api/v1/update/apply', 'POST', { version: '9.9.9' }),
        dummyCtx('/api/v1/update/apply', 'POST'),
      );
      expect(ap!.status).toBe(200);
      expect(await ap!.json()).toMatchObject({ success: true, queued: 'apply', version: '9.9.9' });
      expect(JSON.parse(fs.readFileSync(path.join(root, 'update-request.json'), 'utf8'))).toMatchObject({
        action: 'apply',
        version: '9.9.9',
      });

      const st = await handleUpdates(req('/api/v1/update/status', 'GET'), dummyCtx('/api/v1/update/status', 'GET'));
      expect(await st!.json()).toMatchObject({ managed: true, pending: '9.9.9', stagedComplete: true });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('sin layout → 500 sin escribir nada', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-updates-empty-'));
    try {
      process.env.BUNDECK_INSTALL_DIR = empty;
      const res = await handleUpdates(
        req('/api/v1/update/download', 'POST', { version: '9.9.9' }),
        dummyCtx('/api/v1/update/download', 'POST'),
      );
      expect(res!.status).toBe(500);
      expect(fs.existsSync(path.join(empty, 'update-request.json'))).toBe(false);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  it('invitado LAN (via invite) recibe 403 y no encola', async () => {
    const root = makeManagedRoot();
    try {
      process.env.BUNDECK_INSTALL_DIR = root;
      for (const p of ['/api/v1/update/download', '/api/v1/update/apply']) {
        const r = req(p, 'POST', { version: '9.9.9' });
        markLanContext(r, { via: 'invite', peerIp: '192.168.1.50' });
        const res = await handleUpdates(r, dummyCtx(p, 'POST'));
        expect(res).not.toBeNull();
        expect(res!.status).toBe(403);
        expect(((await res!.json()) as any).code).toBe('LAN_HOST_ONLY');
      }
      expect(fs.existsSync(path.join(root, 'update-request.json'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('POST /api/v1/update/check (fetch mockeado)', () => {  it('manifiesto más nuevo → hasUpdate:true con asset firmado', async () => {
    delete process.env.BUNDECK_INSTALL_DIR;
    mockFetchManifest(manifestDoc('99.99.99'));
    const res = await handleUpdates(
      req('/api/v1/update/check', 'POST', {}),
      dummyCtx('/api/v1/update/check', 'POST'),
    );
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as any;
    expect(body.latest).toBe('99.99.99');
    expect(body.current).toBe(getVersion());
    expect(body.hasUpdate).toBe(true);
    expect(body.asset.signed).toBe(true);
    expect(typeof body.notes_url).toBe('string');
  });

  it('manifiesto igual a la actual → hasUpdate:false', async () => {
    mockFetchManifest(manifestDoc(getVersion()));
    const res = await handleUpdates(
      req('/api/v1/update/check', 'POST', {}),
      dummyCtx('/api/v1/update/check', 'POST'),
    );
    const body = (await res!.json()) as any;
    expect(body.hasUpdate).toBe(false);
  });

  it('fallo de red → 502 sin colgar', async () => {
    const g = globalThis as any;
    if (!g.__origFetch) g.__origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('red caída');
    }) as any;
    const res = await handleUpdates(
      req('/api/v1/update/check', 'POST', {}),
      dummyCtx('/api/v1/update/check', 'POST'),
    );
    expect(res!.status).toBe(502);
    expect(((await res!.json()) as any).error).toContain('red caída');
  });
});

describe('anti-zombie: resolveInstallRoot estricto', () => {
  it('BUNDECK_INSTALL_DIR a fichero o inexistente con layout → null (no managed fantasma)', () => {
    const f = path.join(os.tmpdir(), `ld-updates-file-${Date.now()}`);
    fs.writeFileSync(f, 'x');
    try {
      process.env.BUNDECK_INSTALL_DIR = f;
      expect(resolveInstallRoot()).toBeNull();
    } finally {
      fs.rmSync(f, { force: true });
    }
  });

  it('versión con path traversal se rechaza en download/apply', async () => {
    const root = makeManagedRoot();
    try {
      process.env.BUNDECK_INSTALL_DIR = root;
      for (const p of ['/api/v1/update/download', '/api/v1/update/apply']) {
        const res = await handleUpdates(
          req(p, 'POST', { version: '../evil' }),
          dummyCtx(p, 'POST'),
        );
        expect(res!.status).toBe(500);
      }
      expect(fs.existsSync(path.join(root, 'update-request.json'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('instalación fresca versionada: flip atómico + migración legacy', () => {
  const suffix = process.platform === 'win32' ? '.exe' : '';

  /** Raíz plana legacy: exes sueltos + web-dist, sin active.json ni versions/. */
  function makeFlatRoot(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-updates-flat-'));
    fs.writeFileSync(path.join(root, `bundeck-daemon${suffix}`), 'fake-daemon');
    fs.writeFileSync(path.join(root, `bundeck-cli${suffix}`), 'fake-cli');
    fs.mkdirSync(path.join(root, 'web-dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'web-dist', 'index.html'), '<html></html>');
    return root;
  }

  it('writeActiveAtomic deja active.json válido, .bak del anterior y sin .tmp', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-updates-flip-'));
    try {
      writeActiveAtomic(root, '1.2.3');
      expect(JSON.parse(fs.readFileSync(path.join(root, 'active.json'), 'utf8'))).toEqual({ version: '1.2.3' });
      expect(fs.existsSync(path.join(root, 'active.json.tmp'))).toBe(false);
      // Segundo flip: respalda el anterior válido.
      writeActiveAtomic(root, '1.2.4');
      expect(JSON.parse(fs.readFileSync(path.join(root, 'active.json'), 'utf8'))).toEqual({ version: '1.2.4' });
      expect(JSON.parse(fs.readFileSync(path.join(root, 'active.json.bak'), 'utf8'))).toEqual({ version: '1.2.3' });
      expect(fs.existsSync(path.join(root, 'active.json.tmp'))).toBe(false);
      expect(() => writeActiveAtomic(root, '../evil')).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('migrateLegacyLayout archiva planos en versions/<current>/ y flipea active.json', () => {
    const root = makeFlatRoot();
    try {
      const migrated = migrateLegacyLayout(root, '1.30.0');
      expect(migrated).toBe('1.30.0');
      // Copia (no mueve): el plano sigue para fallback del launcher.
      expect(fs.existsSync(path.join(root, `bundeck-daemon${suffix}`))).toBe(true);
      expect(fs.readFileSync(path.join(root, 'versions', '1.30.0', `bundeck-daemon${suffix}`), 'utf8')).toBe('fake-daemon');
      expect(fs.existsSync(path.join(root, 'versions', '1.30.0', 'web-dist', 'index.html'))).toBe(true);
      expect(JSON.parse(fs.readFileSync(path.join(root, 'active.json'), 'utf8'))).toEqual({ version: '1.30.0' });
      // Idempotente: segunda llamada no hace nada (ya versionado).
      expect(migrateLegacyLayout(root, '9.9.9')).toBeNull();
      expect(JSON.parse(fs.readFileSync(path.join(root, 'active.json'), 'utf8'))).toEqual({ version: '1.30.0' });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('migrateLegacyLayout con dir vacío o versión inválida → null sin escribir', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-updates-empty-'));
    try {
      expect(migrateLegacyLayout(empty, '1.2.3')).toBeNull();
      expect(fs.existsSync(path.join(empty, 'active.json'))).toBe(false);
      const flat = makeFlatRoot();
      try {
        expect(migrateLegacyLayout(flat, '../evil')).toBeNull();
        expect(fs.existsSync(path.join(flat, 'active.json'))).toBe(false);
      } finally {
        fs.rmSync(flat, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  it('resolveInstallRoot migra el plano legacy y status queda managed:true', async () => {
    const root = makeFlatRoot();
    try {
      process.env.BUNDECK_INSTALL_DIR = root;
      expect(resolveInstallRoot()).toBe(root);
      const res = await handleUpdates(req('/api/v1/update/status', 'GET'), dummyCtx('/api/v1/update/status', 'GET'));
      const body = (await res!.json()) as any;
      expect(body.managed).toBe(true);
      expect(body.active).toBe(getVersion());
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
