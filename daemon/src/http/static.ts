/**
 * Static file serving shared by the API server
 * (`/assets/*`, from the data-dir) and the embedded frontend (web-dist).
 *
 * Centralizes:
 * - `resolveWebDistCandidates()`: documented dev/prod locations where
 *   the compiled UI may live (before: lists of 5 duplicated paths in
 *   server.ts). Order: prod (executable CWD) → dev (web/dist).
 * - `serveDataAsset()`: user-uploaded files under `<data>/assets`.
 * - `getContentType()`: extension map (before: private method in server.ts).
 */

import path from 'path';
import fs from 'node:fs';
import { getDataDir } from '../paths';
import { managedVersionSubdir } from '../managed-layout';

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html',
  css: 'text/css',
  js: 'application/javascript',
  mjs: 'application/javascript',
  json: 'application/json',
  map: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
};

export function getContentType(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  return CONTENT_TYPES[ext] ?? 'text/plain';
}

/**
 * Candidates where the compiled UI may live, in priority order.
 * - Managed installation (stable anti-firewall shim at the root):
 *   `versions/<active>/web-dist` wins in prod. Without it, the root exe
 *   did not see the UI and the panel fell back to the diagnostics page after updating.
 * - Prod (`bun run start`, compiled binary): `web-dist` next to the CWD or the
 *   executable, and `daemon/web-dist` (build.sh copies web/dist → daemon/web-dist).
 * - Dev (`npm run dev` in web/): `web/dist` (live build).
 * - In DEV_MODE `web/dist` goes first: `daemon/web-dist` is usually a stale copy
 *   that would otherwise shadow the fresh build and the mobile would see an old UI.
 */
export function resolveWebDistCandidates(): string[] {
  const fromCwd = path.join(process.cwd(), 'web-dist');
  const nearExec = path.join(path.dirname(process.execPath), 'web-dist');
  // NOTE: this file lives in daemon/src/http/, not in daemon/src.
  const inDaemon = path.join(import.meta.dir, '..', '..', 'web-dist'); // daemon/web-dist (build.sh)
  const cwdWeb = path.join(process.cwd(), 'web', 'dist');
  const repoWeb = path.join(import.meta.dir, '..', '..', '..', 'web', 'dist'); // repo web/dist
  // Managed layout: null in dev/flat (changes nothing); in installed with
  // shim it points to `versions/<active>/web-dist`.
  const managed = managedVersionSubdir('web-dist');
  const prodRest = [fromCwd, nearExec, inDaemon, cwdWeb, repoWeb];
  if (process.env.DEV_MODE === 'true') {
    return [cwdWeb, repoWeb, ...(managed ? [managed] : []), fromCwd, nearExec, inDaemon];
  }
  return managed ? [managed, ...prodRest] : prodRest;
}

/** Candidates for the SPA fallback `index.html` (same order). */
export function resolveWebDistIndexCandidates(): string[] {
  return resolveWebDistCandidates().map((base) => path.join(base, 'index.html'));
}

/**
 * Cache for the embedded UI:
 * - HTML (SPA shell): `no-store` — iOS/Safari caches aggressively and without this the
 *   mobile stays on an old version even when there is a new build.
 * - `/_astro/*` (build with hash in the name): immutable 1 year.
 * - Rest: no header (browser heuristic).
 */
export function webDistCacheHeaders(filePath: string): Record<string, string> {
  const p = filePath.toLowerCase();
  if (p.endsWith('.html')) return { 'Cache-Control': 'no-store' };
  if (p.includes('/_astro/')) return { 'Cache-Control': 'public, max-age=31536000, immutable' };
  return {};
}

/** Candidates for `web/src` (same logic as web-dist, to detect staleness in DEV).
 * NOTE: this file lives in daemon/src/http/ (one level deeper than
 * daemon/src), so the relative path needs THREE `..` to reach the root. */
export function resolveWebSrcCandidates(): string[] {
  return [
    path.join(process.cwd(), 'web', 'src'),
    path.join(import.meta.dir, '..', '..', '..', 'web', 'src'),
  ];
}

/** Most recent mtime under a directory (recursive, best-effort). */
export function newestMtimeMs(dir: string): number {
  let newest = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (e.isFile()) {
        try {
          const m = fs.statSync(full).mtimeMs;
          if (m > newest) newest = m;
        } catch { /* noop */ }
      }
    }
  }
  return newest;
}

/**
 * Is the build stale? `web/src` newer than `web/dist/index.html`
 * (or dist absent). Only used in DEV to rebuild automatically.
 */
export function webDistStale(webSrcDir: string | null, distIndex: string | null): boolean {
  if (!distIndex) return true;
  if (!webSrcDir) return false;
  try {
    const distStat = fs.statSync(distIndex);
    return newestMtimeMs(webSrcDir) > distStat.mtimeMs;
  } catch {
    return false;
  }
}

/** Searches for `requestPath` (e.g. `/js/app.js`) in the web-dist candidates. */
export async function findWebDistFile(requestPath: string): Promise<string | null> {
  const relative = requestPath.replace(/^\/+/, '');
  for (const base of resolveWebDistCandidates()) {
    const fullPath = path.join(base, relative);
    try {
      if (await Bun.file(fullPath).exists()) return fullPath;
    } catch {
      // Continue with the next location
    }
  }
  return null;
}

/** Searches for the SPA fallback `index.html`. */
export async function findWebDistIndex(): Promise<string | null> {
  for (const indexPath of resolveWebDistIndexCandidates()) {
    try {
      if (await Bun.file(indexPath).exists()) return indexPath;
    } catch {
      // Keep searching
    }
  }
  return null;
}

/**
 * Serves a user asset (`/assets/<rel>`) from `<data>/assets`.
 * Returns `null` if it does not exist (the caller responds 404).
 */
export async function serveDataAsset(
  relativePath: string,
  corsHeaders: Record<string, string>
): Promise<Response | null> {
  // Avoid path traversal: normalize and reject `..`.
  const normalized = path.normalize(relativePath).replace(/^(\.\.[/\\])+/, '');
  if (normalized.startsWith('..')) return null;
  try {
    const fullPath = path.join(getDataDir(), 'assets', normalized);
    const file = Bun.file(fullPath);
    if (await file.exists()) {
      return new Response(file, {
        headers: { ...corsHeaders, 'Cache-Control': 'public, max-age=3600' },
      });
    }
  } catch (error) {
    console.error('Error serving asset:', error);
  }
  return null;
}
