/**
 * managed-layout.test.ts — the daemon resolves the versioned payload even when
 * running from the stable root shim (`<root>/bundeck-daemon(.exe)`).
 *
 * Regression: after introducing the anti-firewall shim, `web-dist`, `hid/` and
 * `bundeck-input` stopped resolving (the exe is no longer beside them) and
 * the embedded panel fell to the diagnostics page / the StreamDeck was left
 * unsupported. These helpers are the contract that prevents it.
 */
import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isManagedVersion,
  parseActiveVersion,
  readActiveVersion,
  managedInstallRoot,
  managedVersionDir,
  managedVersionSubdir,
} from '../managed-layout';

const savedEnv = {
  BUNDECK_INSTALL_DIR: process.env.BUNDECK_INSTALL_DIR,
};

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** Fake managed root: `<root>/active.json` + `versions/<ver>/`. */
function fakeManagedRoot(version = '1.2.3'): string {
  const root = mkdtempSync(join(tmpdir(), 'ld-managed-layout-'));
  writeFileSync(join(root, 'active.json'), JSON.stringify({ version }));
  mkdirSync(join(root, 'versions', version), { recursive: true });
  return root;
}

describe('isManagedVersion', () => {
  test('acepta X.Y.Z de solo dígitos', () => {
    expect(isManagedVersion('1.2.3')).toBe(true);
    expect(isManagedVersion('10.20.30')).toBe(true);
  });

  test('rechaza traversal, vacíos y basura', () => {
    expect(isManagedVersion('')).toBe(false);
    expect(isManagedVersion('../evil')).toBe(false);
    expect(isManagedVersion('1.2.3/../../x')).toBe(false);
    expect(isManagedVersion('1.2')).toBe(true);
    expect(isManagedVersion('v1.2.3')).toBe(false);
    expect(isManagedVersion('1.2.3-beta')).toBe(false);
    expect(isManagedVersion(null)).toBe(false);
    expect(isManagedVersion(123)).toBe(false);
    expect(isManagedVersion('1..3')).toBe(false);
    expect(isManagedVersion('.1.2')).toBe(false);
  });
});

describe('parseActiveVersion', () => {
  test('extrae version válida de JSON o de objeto', () => {
    expect(parseActiveVersion('{"version":"1.2.3"}')).toBe('1.2.3');
    expect(parseActiveVersion({ version: '1.2.3' })).toBe('1.2.3');
  });

  test('null ante JSON roto, sin version o con traversal', () => {
    expect(parseActiveVersion('no-json')).toBeNull();
    expect(parseActiveVersion('{}')).toBeNull();
    expect(parseActiveVersion('{"version":"../evil"}')).toBeNull();
    expect(parseActiveVersion(null)).toBeNull();
  });
});

describe('readActiveVersion', () => {
  test('lee active.json y cae a .bak si el primero falla', () => {
    const root = mkdtempSync(join(tmpdir(), 'ld-managed-active-'));
    try {
      expect(readActiveVersion(root)).toBeNull();
      writeFileSync(join(root, 'active.json'), 'roto{{{');
      writeFileSync(join(root, 'active.json.bak'), JSON.stringify({ version: '2.0.0' }));
      expect(readActiveVersion(root)).toBe('2.0.0');
      writeFileSync(join(root, 'active.json'), JSON.stringify({ version: '2.0.1' }));
      expect(readActiveVersion(root)).toBe('2.0.1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('managedInstallRoot', () => {
  test('BUNDECK_INSTALL_DIR manda sobre el exe', () => {
    process.env.BUNDECK_INSTALL_DIR = join(tmpdir(), 'custom-root');
    expect(managedInstallRoot('/otro/dir/bundeck-daemon')).toBe(join(tmpdir(), 'custom-root'));
  });

  test('sin env, el dir del ejecutable', () => {
    delete process.env.BUNDECK_INSTALL_DIR;
    expect(managedInstallRoot(join('raiz', 'bundeck-daemon'))).toBe('raiz');
  });
});

describe('managedVersionDir/Subdir', () => {
  test('resuelve versions/<activa>/<sub> con el shim en la raíz', () => {
    const root = fakeManagedRoot('9.9.9');
    try {
      process.env.BUNDECK_INSTALL_DIR = root;
      // The shim runs from the root: neither web-dist nor hid sit beside it.
      expect(managedVersionDir(join(root, 'bundeck-daemon'))).toBe(
        join(root, 'versions', '9.9.9'),
      );
      expect(managedVersionSubdir('web-dist', join(root, 'bundeck-daemon'))).toBe(
        join(root, 'versions', '9.9.9', 'web-dist'),
      );
      expect(managedVersionSubdir('hid', join(root, 'bundeck-daemon.exe'))).toBe(
        join(root, 'versions', '9.9.9', 'hid'),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('null sin layout gestionado (dev, plano o active roto)', () => {
    delete process.env.BUNDECK_INSTALL_DIR;
    // Bun runtime dir: no active.json beside it.
    expect(managedVersionDir(process.execPath)).toBeNull();
    expect(managedVersionSubdir('web-dist', process.execPath)).toBeNull();
    const plain = mkdtempSync(join(tmpdir(), 'ld-managed-plain-'));
    try {
      writeFileSync(join(plain, 'bundeck-daemon'), 'x');
      process.env.BUNDECK_INSTALL_DIR = plain;
      expect(managedVersionDir(join(plain, 'bundeck-daemon'))).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});
