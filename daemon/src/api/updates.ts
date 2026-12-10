/**
 * Rutas `/api/v1/update/*`: estado y disparo de actualizaciones para el front.
 *
 * El dueño de la actualización sigue siendo el launcher Rust en gestión
 * (`launcher/src/updater.rs` + `bundeck-updater`): este módulo NO descarga ni
 * aplica nada. Lee el estado que el tray deja en disco (`update-status.json`,
 * `active.json`, `pending-update.json`, `launcher-update.log`) y escribe
 * peticiones (`update-request.json`) que el tray consume en su bucle de fondo
 * (~5s). Así el front (`SystemUpdateDialog.vue`) muestra versión activa,
 * disponible y progreso sin hablar con ningún puerto del launcher.
 *
 * - `GET  /api/v1/update/status` → estado legible para cualquiera (útil en
 *   remoto/túnel: solo lectura, sin rutas sensibles).
 * - `POST /api/v1/update/check` → consulta el manifiesto oficial y compara.
 *   Sin efectos secundarios. Requiere red.
 * - `POST /api/v1/update/download {version?}` → solo anfitrión. Encola la
 *   descarga en el tray.
 * - `POST /api/v1/update/apply {version}` → solo anfitrión. Encola el apply
 *   (backup + health-check + rollback los hace el launcher).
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

/** Solo-anfitrión para download/apply (mismo criterio que admin reset/shutdown). */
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

/** Raíz de instalación gestionada o null (dev / standalone sin layout). */
export function resolveInstallRoot(): string | null {
  const custom = (process.env.BUNDECK_INSTALL_DIR || '').trim();
  if (custom) {
    // BUNDECK_INSTALL_DIR apunta al layout gestionado (active.json +
    // versions/): si no hay rastro del layout (dir vacío/inexistente de un
    // test o de un standalone), se trata como no gestionado para no afirmar
    // `managed:true` ni escribir `update-request.json` en un dir arbitrario.
    try {
      if (existsSync(join(custom, ACTIVE_FILE)) || existsSync(join(custom, 'versions'))) return custom;
      // Instalación plana legacy (daemon suelto sin versions/): se migra
      // sola a `versions/<current>/` + flip atómico de active.json, igual
      // que hacen el instalador y los scripts (ver migrateLegacyLayout).
      // Dir vacío o sin binarios → null (no managed fantasma).
      if (migrateLegacyLayout(custom)) return custom;
    } catch { /* noop */ }
    return null;
  }
  // El daemon gestionado vive en `<root>/versions/<ver>/bundeck-daemon(.exe)`
  // o junto al launcher en `<root>/`. Se sube buscando `active.json` o `versions/`.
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
 * Escritura atómica de `active.json`: tmp + rename (mismo patrón que
 * `queueRequest` y que el launcher en `updater.rs::write_active`). Guarda
 * `.bak` del anterior válido para recovery ante un kill a mitad del flip.
 */
export function writeActiveAtomic(root: string, version: string): void {
  if (!validVersionName(version)) throw new Error(`versión inválida para active.json: ${version}`);
  const dest = join(root, ACTIVE_FILE);
  const tmp = join(root, `${ACTIVE_FILE}.tmp`);
  try {
    const raw = readFileSync(dest, 'utf8');
    if (readJsonFile(dest) !== null) writeFileSync(join(root, `${ACTIVE_FILE}.bak`), raw);
  } catch { /* sin anterior válido: nada que respaldar */ }
  writeFileSync(tmp, JSON.stringify({ version }));
  try {
    if (existsSync(dest)) rmSync(dest, { force: true });
  } catch { /* noop */ }
  renameSync(tmp, dest);
}

/** Binarios planos legacy que una instalación fresca versionada archiva. */
const LEGACY_FLAT_BINS = ['bundeck-daemon', 'libredeck-daemon', 'bundeck-cli', 'bundeck-updater', 'bundeck-spotify-auth', 'bundeck-input'];

/**
 * Migra una instalación plana legacy (`bundeck-daemon` suelto en `root`,
 * sin `active.json` ni `versions/`) al layout versionado:
 * copia los exes + `web-dist/` a `versions/<current>/` y hace flip
 * atómico de `active.json`. Devuelve la versión migrada o null si no
 * había nada que migrar (dir vacío, sin binarios, o ya versionado).
 *
 * Se COPIA (no se mueve): el daemon en ejecución puede ser el propio exe
 * plano y en Windows un fichero bloqueado no se puede renombrar. El
 * launcher archiva con rename al aplicar (proceso parado); aquí basta la
 * copia para que `resolve_daemon_exe` prefiera el versionado.
 * `version` explícita (instalador/scripts la conocen); por defecto la que
 * responde el propio daemon (`getVersion()`).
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
      } catch { /* mejor esfuerzo por binario */ }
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

/** true si `latest` es más nuevo que `installed` ("dev" siempre actualiza). */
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

/** Últimas N líneas del log del launcher (best-effort). */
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
  // `pending` solo cuenta si el stage está íntegro (daemon+cli+launcher+updater+web-dist).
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
  // Flip atómico: el lector (tray) nunca ve un update-request.json a medias.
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
