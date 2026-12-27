import { join, dirname, resolve, basename } from 'path';

/**
 * Default daemon ports.
 *
 * Single source of truth: daemon/src/config.ts (API_PORT=3001, WS_PORT=3003).
 * The CLI binary travels without the daemon (bun --compile), so it CANNOT
 * import daemon/src/config.ts: these values are a replica and must be
 * kept manually in sync with the daemon.
 */
export const DEFAULT_API_PORT = 3001;
export const DEFAULT_WS_PORT = 3003;

export function normalizePort(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && Number.isInteger(n) ? n : fallback;
}

export function buildApiBase(port: unknown): string {
  return `http://localhost:${normalizePort(port, DEFAULT_API_PORT)}`;
}

export function buildWsUrl(port: unknown): string {
  return `ws://localhost:${normalizePort(port, DEFAULT_WS_PORT)}`;
}

export interface ParsedHealth {
  online: boolean;
  timestamp?: number;
  version?: string;
  /** WS port as returned by /health (number) or legacy objects. */
  wsPort?: number;
  /** Only present if the daemon returns a { clients } object (legacy). */
  wsClients?: number;
  raw: unknown;
}

/**
 * Parses the daemon's real /health:
 *   { status, timestamp, version, websocket: <port number> }
 * Tolerates legacy variants: websocket as { port, clients } or { clients }.
 */
export function parseHealth(data: any): ParsedHealth {
  if (!data || typeof data !== 'object') {
    return { online: false, raw: data };
  }
  const ws = (data as any).websocket;
  let wsPort: number | undefined;
  let wsClients: number | undefined;
  if (typeof ws === 'number' && Number.isFinite(ws)) {
    wsPort = ws;
  } else if (ws && typeof ws === 'object') {
    if (Number.isFinite(Number((ws as any).port))) {
      wsPort = Number((ws as any).port);
    }
    if (Number.isFinite(Number((ws as any).clients))) {
      wsClients = Number((ws as any).clients);
    }
  }
  return {
    online: true,
    timestamp: typeof data.timestamp === 'number' ? data.timestamp : undefined,
    version: typeof data.version === 'string' ? data.version : undefined,
    wsPort,
    wsClients,
    raw: data,
  };
}

export interface DaemonExeVersion {
  file: string;
  version: string;
  hasVersion: boolean;
}

export function extractDaemonVersion(file: string): DaemonExeVersion {
  const versionMatch = file.match(/bundeck-daemon-v([0-9]+\.[0-9]+\.[0-9]+)/);
  if (versionMatch) {
    return { file, version: versionMatch[1], hasVersion: true };
  }
  return { file, version: '0.0.0', hasVersion: false };
}

/** Returns -1 if a sorts before b (higher version first). */
export function compareDaemonVersions(a: DaemonExeVersion, b: DaemonExeVersion): number {
  if (a.hasVersion && !b.hasVersion) return -1;
  if (!a.hasVersion && b.hasVersion) return 1;
  const aParts = a.version.split('.').map(Number);
  const bParts = b.version.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const ap = aParts[i] ?? 0;
    const bp = bParts[i] ?? 0;
    if (ap > bp) return -1;
    if (ap < bp) return 1;
  }
  return 0;
}

export function isDaemonExeFile(file: string): boolean {
  return (
    file.startsWith('bundeck-daemon') &&
    (file.endsWith('.exe') || !file.includes('.')) &&
    !file.includes('-backup')
  );
}

/** Sorts candidates from highest to lowest version (versioned first). */
export function sortDaemonExes(files: string[]): string[] {
  return files
    .filter(isDaemonExeFile)
    .map(extractDaemonVersion)
    .sort(compareDaemonVersions)
    .map((v) => v.file);
}

/** Picks the exe with the highest version, or null if there are no candidates. */
export function pickLatestDaemonExe(files: string[]): string | null {
  const sorted = sortDaemonExes(files);
  return sorted.length > 0 ? sorted[0] : null;
}

export interface DataDirEnv {
  BUNDECK_DATA_DIR?: string;
  ELECTROBUN_DATA_DIR?: string;
  APPDATA?: string;
  LOCALAPPDATA?: string;
}

/**
 * Replicates the daemon's resolution (daemon/src/config.ts) from the CLI:
 * BUNDECK_DATA_DIR > ELECTROBUN_DATA_DIR/bundeck
 * > %APPDATA%/BunDeck/data (installed) > <repo>/data (dev).
 */
export function resolveDataDir(opts?: {
  execPath?: string;
  cwd?: string;
  env?: DataDirEnv;
}): string {
  const env = opts?.env ?? (process.env as DataDirEnv);
  if (env.BUNDECK_DATA_DIR) return env.BUNDECK_DATA_DIR;
  if (env.ELECTROBUN_DATA_DIR) return join(env.ELECTROBUN_DATA_DIR, 'bundeck');
  const execPath = opts?.execPath ?? process.execPath ?? '';
  const cwd = opts?.cwd ?? process.cwd();
  const isInstalled =
    execPath.includes('Program Files') ||
    execPath.includes('Program Files (x86)') ||
    basename(execPath).toLowerCase().startsWith('bundeck');
  if (isInstalled) {
    const base = env.APPDATA || env.LOCALAPPDATA || cwd;
    return join(base, 'BunDeck', 'data');
  }
  // Dev: if the CWD is cli/, the data dir is ../data; otherwise ./data
  if (basename(resolve(cwd)).toLowerCase() === 'cli') {
    return resolve(cwd, '..', 'data');
  }
  return resolve(cwd, 'data');
}

export function pidFilePath(dataDir: string): string {
  return join(dataDir, 'daemon.pid');
}

export function daemonLogPath(dataDir: string): string {
  return join(dataDir, 'logs', 'daemon.log');
}

export function pidFileDir(dataDir: string): string {
  return dirname(pidFilePath(dataDir));
}
