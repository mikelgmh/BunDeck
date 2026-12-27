#!/usr/bin/env bun
// update.ts — Managed update of the CLI/daemon (standalone).
//
// Managed installs (launcher with versions/active.json): the owner
// of the update is the launcher; here it is only reported (`--check`) and guided.
// Standalone installs (loose manual binaries): verified download
// (manifest sha256) to a versioned file
// `bundeck-daemon-v<ver><ext>`; `getLatestDaemonExe()` already picks the
// newest one at startup, so restarting the daemon is enough to apply it.

import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { getVersion } from './version';

export const MANIFEST_URL =
  'https://github.com/mikelgmh/BunDeck/releases/latest/download/bundeck-update-manifest.json';

export interface UpdateAsset {
  bundle: string;
  url: string;
  sha256: string;
  size: number;
  signature?: string | null;
}

export interface UpdateManifest {
  version: string;
  channel?: string;
  assets: Record<string, UpdateAsset>;
}

export interface UpdateCheck {
  current: string;
  latest: string;
  notesUrl: string;
  asset: UpdateAsset;
}

/** Manifest target for this platform (arch-aware on macOS). */
export function currentTarget(): string {
  if (process.platform === 'win32') return 'windows-x64';
  if (process.platform === 'darwin')
    return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
  return process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
}

function numParts(s: string): number[] {
  return s
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((p) => {
      const m = p.match(/^\d+/);
      return m ? parseInt(m[0], 10) : 0;
    });
}

/** true if `latest` is newer than `installed`. */
export function isNewer(installed: string, latest: string): boolean {
  const a = numParts(installed);
  const b = numParts(latest);
  const n = Math.max(a.length, b.length, 1);
  while (a.length < n) a.push(0);
  while (b.length < n) b.push(0);
  for (let i = 0; i < n; i++) {
    if (a[i] < b[i]) return true;
    if (a[i] > b[i]) return false;
  }
  return false;
}

/** Install directory: override, or next to the executable. */
export function installDir(): string {
  if (process.env.BUNDECK_INSTALL_DIR?.trim()) return process.env.BUNDECK_INSTALL_DIR;
  return dirname(process.execPath);
}

/** Managed install by the launcher? */
export function isManagedInstall(dir?: string): boolean {
  const root = dir ?? installDir();
  return existsSync(join(root, 'active.json')) || existsSync(join(root, 'versions'));
}

export async function fetchManifest(): Promise<UpdateManifest> {
  const res = await fetch(MANIFEST_URL, {
    headers: { 'User-Agent': 'bundeck-cli' },
  });
  if (!res.ok) throw new Error(`manifiesto inaccesible (HTTP ${res.status})`);
  const m = (await res.json()) as UpdateManifest;
  if (!m?.version || !m?.assets) throw new Error('manifiesto inválido');
  return m;
}

export async function checkForUpdate(): Promise<UpdateCheck | null> {
  const current = getVersion();
  const m = await fetchManifest();
  if (!isNewer(current, m.version)) return null;
  const asset = m.assets[currentTarget()];
  if (!asset) throw new Error(`la release ${m.version} no trae bundle para ${currentTarget()}`);
  return {
    current,
    latest: m.version,
    notesUrl: `https://github.com/mikelgmh/BunDeck/releases/tag/v${m.version}`,
    asset,
  };
}

/**
 * Downloads the verified standalone daemon to a versioned file.
 * Returns the final path. (The managed bundle carries launcher+web-dist;
 * in standalone only the daemon is extracted: the whole zip is downloaded and
 * `bundeck-daemon*` is pulled out with the minimal zip reader below.)
 */
export async function downloadStandaloneDaemon(
  check: UpdateCheck,
  onProgress?: (downloaded: number, total?: number) => void,
): Promise<string> {
  const dir = installDir();
  const ext = process.platform === 'win32' ? '.exe' : '';
  const bundleUrl = check.asset.url;

  const res = await fetch(bundleUrl, { headers: { 'User-Agent': 'bundeck-cli' } });
  if (!res.ok || !res.body) throw new Error(`descarga fallida (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || check.asset.size || undefined;

  const tmp = join(dir, `.bundeck-dl-${Date.now()}.zip`);
  const hash = createHash('sha256');
  const file = Bun.file(tmp);
  const writer = file.writer();
  let downloaded = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      writer.write(value);
      downloaded += value.length;
      onProgress?.(downloaded, total);
    }
  } finally {
    await writer.end();
  }
  const got = hash.digest('hex');
  if (got.toLowerCase() !== check.asset.sha256.trim().toLowerCase()) {
    throw new Error(`sha256 no coincide (esperado ${check.asset.sha256}, obtenido ${got})`);
  }

  // Extracts bundeck-daemon* from the bundle (zip STORED/DEFLATED, unencrypted).
  const daemonName = `bundeck-daemon-v${check.latest}${ext}`;
  const dest = join(dir, daemonName);
  extractDaemonFromZip(tmp, dest);
  if (process.platform !== 'win32') {
    try {
      chmodSync(dest, 0o755);
    } catch {
      /* best-effort */
    }
  }
  return dest;
}

/**
 * Minimal zip reader: local headers + central-directory parse for a
 * single file. Supports STORED (0) and DEFLATED (8). No dependencies.
 */
function extractDaemonFromZip(zipPath: string, dest: string): void {
  const buf: Buffer = readFileSync(zipPath);
  // Searches for the End Of Central Directory.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 65558; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('bundle zip inválido (sin EOCD)');
  const count = buf.readUInt16LE(eocd + 10);
  let coff = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(coff) !== 0x02014b50) throw new Error('bundle zip inválido');
    const method = buf.readUInt16LE(coff + 10);
    const compSize = buf.readUInt32LE(coff + 20);
    const nameLen = buf.readUInt16LE(coff + 28);
    const extraLen = buf.readUInt16LE(coff + 30);
    const commentLen = buf.readUInt16LE(coff + 32);
    const lho = buf.readUInt32LE(coff + 42);
    const name = buf.subarray(coff + 46, coff + 46 + nameLen).toString('utf8');
    const base = name.split('/').pop() ?? '';
    const isDaemon = /^bundeck-daemon(\.exe)?$/.test(base) || /^bundeck-daemon-v[\d.]+(\.exe)?$/.test(base);
    if (!name.endsWith('/') && isDaemon) {
      if (buf.readUInt32LE(lho) !== 0x04034b50) throw new Error('bundle zip inválido');
      const lhNameLen = buf.readUInt16LE(lho + 26);
      const lhExtraLen = buf.readUInt16LE(lho + 28);
      const dataStart = lho + 30 + lhNameLen + lhExtraLen;
      const comp = buf.subarray(dataStart, dataStart + compSize);
      const data = method === 8 ? inflateRawSync(comp) : Buffer.from(comp);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, data);
      return;
    }
    coff += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error('el bundle no trae bundeck-daemon');
}

/** Expected names inside dist/ for this platform's bundle. */
export function expectedDistFiles(): string[] {
  const ext = process.platform === 'win32' ? '.exe' : '';
  return [
    `bundeck-daemon${ext}`,
    `bundeck-cli${ext}`,
    `bundeck-launcher${ext}`,
    `bundeck-updater${ext}`,
  ];
}
