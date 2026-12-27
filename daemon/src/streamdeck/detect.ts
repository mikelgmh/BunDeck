/**
 * Read-only detection of installed Stream Deck (Elgato) profiles.
 *
 * - win32: `%APPDATA%/Elgato/StreamDeck/ProfilesV2`
 * - macOS: `~/Library/Application Support/com.elgato.StreamDeck`
 *   (it may contain `ProfilesV2/` or the profiles directly)
 * - linux: `[]` (the official app does not exist there)
 *
 * Read-only: never writes to the Elgato folders. If a file
 * is locked (the official app has it open on Windows), it is copied
 * to temp and the copy is read.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface DetectedStreamDeckProfile {
  /** UUID of the profile folder in ProfilesV2. */
  uuid: string;
  /** Visible profile name (or folder name if there is no manifest). */
  name: string;
  /** DeviceType exactly as it comes in the Manifest (number or text). */
  deviceType: string | number | null;
  /** Where it was found. */
  source: 'profilesv2';
  /** Profile folder (informational, for importing). */
  path: string;
  updatedAt: number | null;
}

function appDataDir(env: NodeJS.ProcessEnv): string | null {
  if (env.APPDATA) return env.APPDATA;
  if (env.USERPROFILE) return path.join(env.USERPROFILE, 'AppData', 'Roaming');
  return null;
}

function homeDir(env: NodeJS.ProcessEnv): string | null {
  if (env.HOME) return env.HOME;
  try {
    const h = os.homedir();
    return h || null;
  } catch {
    return null;
  }
}

/**
 * Base folder to search for profiles, by platform.
 * `null` = unsupported platform (linux) → nothing to scan.
 */
export function streamDeckBaseDir(
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (platform === 'win32') {
    const appData = appDataDir(env);
    if (!appData) return null;
    return path.join(appData, 'Elgato', 'StreamDeck', 'ProfilesV2');
  }
  if (platform === 'darwin') {
    const home = homeDir(env);
    if (!home) return null;
    return path.join(home, 'Library', 'Application Support', 'com.elgato.StreamDeck');
  }
  return null;
}

/** Reads a JSON without blocking its owner: on EPERM/EBUSY/EACCES it copies it to temp. */
export function readJsonTolerant(filePath: string): any | null {
  const parse = (buf: Buffer): any | null => {
    try {
      return JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
  };
  try {
    return parse(fs.readFileSync(filePath));
  } catch (err: any) {
    const code = err?.code;
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY' && code !== 'EAGAIN') return null;
    try {
      const tmp = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ld-sdscan-')),
        path.basename(filePath),
      );
      fs.copyFileSync(filePath, tmp);
      const out = parse(fs.readFileSync(tmp));
      try { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); } catch { /* noop */ }
      return out;
    } catch {
      return null;
    }
  }
}

function profileNameOf(manifest: any, fallback: string): string {
  const name = manifest?.Name ?? manifest?.name;
  return typeof name === 'string' && name.trim() ? name.trim() : fallback;
}

function mtimeOf(p: string): number | null {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Scans the base folder (read-only) and returns the profiles
 * found. Never throws: no folder or no permission → `[]`.
 */
export function detectStreamDeckProfiles(opts?: {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  baseDir?: string;
}): DetectedStreamDeckProfile[] {
  const platform = opts?.platform ?? process.platform;
  const env = opts?.env ?? process.env;
  const base = opts?.baseDir ?? streamDeckBaseDir(platform, env);
  if (!base) return [];
  // macOS: the base may contain `ProfilesV2/` or the loose profiles.
  const candidates = [path.join(base, 'ProfilesV2'), base];
  for (const dir of candidates) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const out: DetectedStreamDeckProfile[] = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const profileDir = path.join(dir, e.name);
      const manifestPath = path.join(profileDir, 'manifest.json');
      let manifest: any = null;
      try {
        if (fs.statSync(manifestPath).isFile()) manifest = readJsonTolerant(manifestPath);
      } catch {
        manifest = null;
      }
      // Without manifest.json it is not a valid profile: skipped silently.
      if (!manifest) continue;
      out.push({
        uuid: e.name,
        name: profileNameOf(manifest, e.name),
        deviceType: manifest?.DeviceType ?? manifest?.deviceType ?? null,
        source: 'profilesv2',
        path: profileDir,
        updatedAt: mtimeOf(manifestPath),
      });
    }
    if (out.length > 0 || dir === base) return out;
  }
  return [];
}
