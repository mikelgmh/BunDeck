/**
 * Managed install layout (`<root>/versions/<ver>/` + `active.json`),
 * TS mirror of the Rust launcher's `updater.rs::install_root` /
 * `active_version_or_recover`.
 *
 * With the stable anti-firewall shim the daemon runs from `<root>/` and is NO LONGER
 * next to its versioned payload (`web-dist/`, `hid/`, helpers). Without
 * these helpers the embedded panel fell back to the diagnostics page, the
 * StreamDeck was left "sin soporte HID" and external keypads did not start
 * after each update. Everything that used to resolve "next to the exe" must try
 * `versions/<activa>/…` first.
 *
 * Without a managed layout (bun dev, missing `active.json` or invalid
 * version) they return null and callers keep their behaviour.
 */

import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

/** Install root: `$BUNDECK_INSTALL_DIR` or the executable's dir. */
export function managedInstallRoot(execPath: string = process.execPath): string {
  try {
    const custom = (process.env.BUNDECK_INSTALL_DIR ?? '').trim();
    if (custom) return custom;
  } catch { /* no env: exe dir */ }
  return dirname(execPath);
}

/** `X.Y.Z` with digits-only segments (like `valid_version_name` in Rust). */
export function isManagedVersion(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 32) return false;
  return v.split('.').every((p) => p.length > 0 && /^[0-9]+$/.test(p));
}

/** Extracts and validates `version` from a parsed or raw `active.json`. */
export function parseActiveVersion(raw: unknown): string | null {
  try {
    const doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const v = (doc as { version?: unknown } | null)?.version;
    return isManagedVersion(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Active version per `active.json` (with `.bak` fallback, like the
 * launcher's recovery). Null if there is no managed layout or it is unreadable.
 * Rejects path traversal: digits and dots only.
 */
export function readActiveVersion(root: string): string | null {
  for (const file of ['active.json', 'active.json.bak']) {
    try {
      const v = parseActiveVersion(readFileSync(join(root, file), 'utf8'));
      if (v) return v;
    } catch { /* next candidate */ }
  }
  return null;
}

/** `<root>/versions/<activa>` or null (`readVersion` injected in tests). */
export function managedVersionDir(
  execPath: string = process.execPath,
  readVersion: (root: string) => string | null = readActiveVersion,
): string | null {
  try {
    const root = managedInstallRoot(execPath);
    if (!root) return null;
    const version = readVersion(root);
    if (!version) return null;
    return join(root, 'versions', version);
  } catch {
    return null;
  }
}

/** `<root>/versions/<activa>/<sub>` or null if there is no managed layout. */
export function managedVersionSubdir(
  sub: string,
  execPath: string = process.execPath,
): string | null {
  const dir = managedVersionDir(execPath);
  return dir ? join(dir, sub) : null;
}
