/**
 * Routes `/api/v1/update/*`: update status and triggering for the front-end.
 *
 * The owner of the update remains the Rust launcher in managed mode
 * (`launcher/src/updater.rs` + `bundeck-updater`): this module does NOT download or
 * apply anything. It reads the state the tray leaves on disk (`update-status.json`,
 * `active.json`, `pending-update.json`, `launcher-update.log`) and writes
 * requests (`update-request.json`) that the tray consumes in its background loop
 * (~5s). So the front-end (`SystemUpdateDialog.vue`) shows active version,
 * available version and progress without talking to any launcher port.
 *
 * - `GET  /api/v1/update/status` → state readable by anyone (useful over
 *   remote/tunnel: read-only, no sensitive routes).
 * - `POST /api/v1/update/check` → queries the official manifest and compares.
 *   No side effects. Requires network.
 * - `POST /api/v1/update/download {version?}` → host-only. Queues the
 *   download in the tray.
 * - `POST /api/v1/update/apply {version}` → host-only. Queues the apply
 *   (backup + health-check + rollback are done by the launcher).
 */
import { join, dirname } from 'path';
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync, copyFileSync, renameSync } from 'fs';
import { getVersion, getUpdateChannel } from '../version';
import { jsonResponse } from './http-helpers';
import { getLanContext } from '../http/lan-guard';
import type { ApiHandler } from './types';

export const GITHUB_REPO = 'mikelgmh/BunDeck';
export const UPDATE_MANIFEST_URL =
  'https://github.com/mikelgmh/BunDeck/releases/latest/download/bundeck-update-manifest.json';

const UPDATE_REQUEST_FILE = 'update-request.json';
const UPDATE_STATUS_FILE = 'update-status.json';
const ACTIVE_FILE = 'active.json';
const PENDING_FILE = 'pending-update.json';

/** Host-only for download/apply (same criterion as admin reset/shutdown). */
function denyLanGuest(req: Request): ReturnType<typeof jsonResponse> | null {
  const via = getLanContext(req)?.via;
  if (via === 'invite' || via === 'public' || via === 'denied') {
    return jsonResponse(
      { error: 'Solo el anfitrión (localhost) puede gestionar actualizaciones.', code: 'LAN_HOST_ONLY' },
      403,
    );
  }
  return null;
}

/** Managed installation root or null (dev / standalone without layout). */
export function resolveInstallRoot(): string | null {
  const custom = (process.env.BUNDECK_INSTALL_DIR || '').trim();
  if (custom) {
    // BUNDECK_INSTALL_DIR points to the managed layout (active.json +
    // versions/): if there is no trace of the layout (empty/nonexistent dir from a
    // test or a standalone), it is treated as unmanaged so as not to claim
    // `managed:true` nor write `update-request.json` in an arbitrary dir.
    try {
      if (existsSync(join(custom, ACTIVE_FILE)) || existsSync(join(custom, 'versions'))) return custom;
      // Legacy flat installation (loose daemon without versions/): migrated
      // automatically to `versions/<current>/` + atomic flip of active.json, just as
      // the installer and scripts do (see migrateLegacyLayout).
      // Empty dir or no binaries → null (no ghost managed).
      if (migrateLegacyLayout(custom)) return custom;
    } catch { /* noop */ }
    return null;
  }
  // The managed daemon lives at `<root>/versions/<ver>/bundeck-daemon(.exe)`
  // or next to the launcher at `<root>/`. Walk up looking for `active.json` or `versions/`.
  try {
    let dir = dirname(process.execPath || '');
    for (let i = 0; i < 4 && dir && dir !== dirname(dir); i++) {
      try {
        if (existsSync(join(dir, ACTIVE_FILE)) || existsSync(join(dir, 'versions'))) return dir;
      } catch { /* noop */ }
      dir = dirname(dir);
    }
  } catch { /* noop */ }
  return null;
}

/**
 * Atomic write of `active.json`: tmp + rename (same pattern as
 * `queueRequest` and the launcher in `updater.rs::write_active`). Stores
 * a `.bak` of the previous valid one for recovery if killed mid-flip.
 */
export function writeActiveAtomic(root: string, version: string): void {
  if (!validVersionName(version)) throw new Error(`versión inválida para active.json: ${version}`);
  const dest = join(root, ACTIVE_FILE);
  const tmp = join(root, `${ACTIVE_FILE}.tmp`);
  try {
    const raw = readFileSync(dest, 'utf8');
    if (readJsonFile(dest) !== null) writeFileSync(join(root, `${ACTIVE_FILE}.bak`), raw);
  } catch { /* no valid previous one: nothing to back up */ }
  writeFileSync(tmp, JSON.stringify({ version }));
  try {
    if (existsSync(dest)) rmSync(dest, { force: true });
  } catch { /* noop */ }
  renameSync(tmp, dest);
}

/** Legacy flat binaries that a fresh versioned installation archives. */
const LEGACY_FLAT_BINS = ['bundeck-daemon', 'libredeck-daemon', 'bundeck-cli', 'bundeck-updater', 'bundeck-spotify-auth', 'bundeck-input'];

/**
 * Migrates a legacy flat installation (loose `bundeck-daemon` in `root`,
 * without `active.json` or `versions/`) to the versioned layout:
 * copies the exes + `web-dist/` to `versions/<current>/` and atomically flips
 * `active.json`. Returns the migrated version or null if there was
 * nothing to migrate (empty dir, no binaries, or already versioned).
 *
 * It COPIES (does not move): the running daemon may be the flat exe itself
 * and on Windows a locked file cannot be renamed. The launcher archives
 * with rename when applying (process stopped); here copying is enough
 * for `resolve_daemon_exe` to prefer the versioned one.
 * Explicit `version` (installer/scripts know it); by default the one the
 * daemon itself reports (`getVersion()`).
 */
export function migrateLegacyLayout(root: string, version?: string): string | null {
  try {
    if (existsSync(join(root, ACTIVE_FILE)) || existsSync(join(root, 'versions'))) return null;
    const suffix = process.platform === 'win32' ? '.exe' : '';
    const hasFlat = LEGACY_FLAT_BINS.some((b) => existsSync(join(root, `${b}${suffix}`)));
    if (!hasFlat) return null;
    const current = version ?? getVersion();
    if (!validVersionName(current)) return null;
    const dest = join(root, 'versions', current);
    mkdirSync(join(dest, 'web-dist'), { recursive: true });
    for (const b of LEGACY_FLAT_BINS) {
      const src = join(root, `${b}${suffix}`);
      const dst = join(dest, `${b}${suffix}`);
      try {
        if (existsSync(src) && !existsSync(dst)) copyFileSync(src, dst);
      } catch { /* best-effort per binary */ }
    }
    const flatWeb = join(root, 'web-dist', 'index.html');
    const destWeb = join(dest, 'web-dist', 'index.html');
    try {
      if (existsSync(flatWeb) && !existsSync(destWeb)) copyFileSync(flatWeb, destWeb);
    } catch { /* noop */ }
    writeActiveAtomic(root, current);
    return current;
  } catch {
    return null;
  }
}

function readJsonFile(path: string): unknown | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function validVersionName(v: unknown): v is string {
  if (typeof v !== 'string' || !v || v.startsWith('.') || v.endsWith('.')) return false;
  return v.split('.').every((p) => p !== '' && /^[0-9]+$/.test(p));
}

function versionParts(s: string): number[] {
  return s
    .trim()
    .replace(/^[vV]+/, '')
    .split('.')
    .map((p) => {
      const m = /^(\d+)/.exec(p);
      return m ? parseInt(m[1], 10) : 0;
    });
}

/** true if `latest` is newer than `installed` ("dev" always updates). */
export function isNewerVersion(installed: string, latest: string): boolean {
  const a = versionParts(installed);
  const b = versionParts(latest);
  const n = Math.max(a.length, b.length, 1);
  while (a.length < n) a.push(0);
  while (b.length < n) b.push(0);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return b[i] > a[i];
  }
  return false;
}

function currentTarget(): string {
  if (process.platform === 'win32') return 'windows-x64';
  if (process.platform === 'darwin')
    return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
  return process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
}

interface ManifestAsset {
  bundle: string;
  url: string;
  sha256: string;
  size: number;
  signature?: string | null;
}

interface UpdateManifest {
  version: string;
  channel?: string;
  assets: Record<string, ManifestAsset>;
}

async function fetchManifest(): Promise<UpdateManifest> {
  const res = await fetch(UPDATE_MANIFEST_URL, {
    headers: { 'User-Agent': 'bundeck-daemon', Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`manifiesto HTTP ${res.status}`);
  const data = (await res.json()) as UpdateManifest;
  if (!data || typeof data.version !== 'string' || !data.assets) {
    throw new Error('manifiesto inválido');
  }
  return data;
}

/** Last N lines of the launcher log (best-effort). */
function launcherLogTail(lines = 30): string[] {
  try {
    const custom = (process.env.BUNDECK_DATA_DIR || '').trim();
    const base =
      custom ||
      (process.platform === 'win32'
        ? join(process.env.APPDATA || process.env.LOCALAPPDATA || '.', 'BunDeck', 'data')
        : join(process.env.HOME || '.', '.local', 'share', 'BunDeck', 'data'));
    const raw = readFileSync(join(base, 'launcher-update.log'), 'utf8');
    return raw.trim().split('\n').slice(-lines);
  } catch {
    return [];
  }
}

function buildStatus(): Record<string, unknown> {
  const current = getVersion();
  const root = resolveInstallRoot();
  if (!root) {
    return {
      managed: false,
      current,
      channel: getUpdateChannel(),
      active: null,
      pending: null,
      stagedComplete: false,
      staged: null,
      download: null,
      logTail: launcherLogTail(),
    };
  }
  const activeDoc = readJsonFile(join(root, ACTIVE_FILE)) as { version?: unknown } | null;
  const active = typeof activeDoc?.version === 'string' ? activeDoc.version : null;
  const pendingDoc = readJsonFile(join(root, PENDING_FILE)) as { version?: unknown } | null;
  const pendingRaw = typeof pendingDoc?.version === 'string' ? pendingDoc.version : null;
  // `pending` only counts if the stage is complete (daemon+cli+launcher+updater+web-dist).
  let stagedComplete = false;
  if (pendingRaw && validVersionName(pendingRaw)) {
    const stage = join(root, 'versions', pendingRaw);
    const suffix = process.platform === 'win32' ? '.exe' : '';
    stagedComplete =
      existsSync(join(stage, `bundeck-daemon${suffix}`)) &&
      existsSync(join(stage, `bundeck-cli${suffix}`)) &&
      existsSync(join(stage, `bundeck-launcher${suffix}`)) &&
      existsSync(join(stage, `bundeck-updater${suffix}`)) &&
      existsSync(join(stage, 'web-dist', 'index.html'));
  }
  const statusDoc = readJsonFile(join(root, UPDATE_STATUS_FILE)) as Record<string, unknown> | null;
  return {
    managed: true,
    current,
    channel: getUpdateChannel(),
    active,
    pending: stagedComplete ? pendingRaw : null,
    stagedComplete,
    staged: statusDoc?.staged_version ?? null,
    download: statusDoc
      ? {
          stage: statusDoc.stage ?? null,
          downloaded: statusDoc.downloaded ?? null,
          total: statusDoc.total ?? null,
          done: statusDoc.done ?? false,
          error: statusDoc.error ?? null,
        }
      : null,
    logTail: launcherLogTail(),
  };
}

function queueRequest(action: 'check' | 'download' | 'apply', version?: string): void {
  const root = resolveInstallRoot();
  if (!root) throw new Error('instalación no gestionada (sin layout versions/)');
  const body: Record<string, string> = { action };
  if (version) {
    if (!validVersionName(version)) throw new Error('versión inválida');
    body.version = version;
  }
  const tmp = join(root, `${UPDATE_REQUEST_FILE}.tmp`);
  const dest = join(root, UPDATE_REQUEST_FILE);
  writeFileSync(tmp, JSON.stringify(body));
  try {
    rmSync(dest, { force: true });
  } catch { /* noop */ }
  // Atomic flip: the reader (tray) never sees a half-written update-request.json.
  renameSync(tmp, dest);
}

export const handleUpdates: ApiHandler = async (_req, { method, path }) => {
  if (path === '/api/v1/update/status' && method === 'GET') {
    return jsonResponse(buildStatus());
  }

  if (path === '/api/v1/update/check') {
    if (method === 'POST' || method === 'GET') {
      try {
        const manifest = await fetchManifest();
        const target = currentTarget();
        const asset = manifest.assets?.[target];
        if (!asset) {
          return jsonResponse({ error: `la release ${manifest.version} no trae bundle para ${target}` }, 502);
        }
        const current = getVersion();
        return jsonResponse({
          current,
          latest: manifest.version,
          channel: manifest.channel ?? null,
          hasUpdate: isNewerVersion(current, manifest.version),
          notes_url: `https://github.com/${GITHUB_REPO}/releases/tag/v${manifest.version}`,
          asset: {
            bundle: asset.bundle,
            size: asset.size,
            signed: !!(asset.signature && asset.signature.length > 0),
          },
        });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 502);
      }
    }
  }

  if (path === '/api/v1/update/download' && method === 'POST') {
    const denied = denyLanGuest(_req);
    if (denied) return denied;
    let body: { version?: unknown } = {};
    try {
      body = (await _req.json()) as { version?: unknown };
    } catch { body = {}; }
    const version = typeof body.version === 'string' ? body.version : undefined;
    try {
      queueRequest('download', version);
      return jsonResponse({ success: true, queued: 'download', version: version ?? null });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }

  if (path === '/api/v1/update/apply' && method === 'POST') {
    const denied = denyLanGuest(_req);
    if (denied) return denied;
    let body: { version?: unknown } = {};
    try {
      body = (await _req.json()) as { version?: unknown };
    } catch { body = {}; }
    const version = typeof body.version === 'string' ? body.version : undefined;
    try {
      queueRequest('apply', version);
      return jsonResponse({ success: true, queued: 'apply', version: version ?? null });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }

  return null;
};
