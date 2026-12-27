/**
 * Shared HTTP handler of the daemon (API + statics + /config + /health).
 *
 * Extracted from `server.ts` without changing behavior: the API's `Bun.serve`
 * and the TUNNEL CLIENT (`remote/tunnel.ts`) use the same function so that
 * what the relay serves is identical to the local one.
 */
import { setupAPIRoutes } from '../api/routes';
import { buildCorsHeaders, isPreflight, preflightResponse, withCors } from './cors';
import {
  evaluateLanAccess,
  lanDeniedResponse,
  markLanContext,
  withLanCookie,
  getPeerIp,
} from './lan-guard';
import { DatabaseService } from '../db';
import chokidar from 'chokidar';
import {
  findWebDistFile,
  findWebDistIndex,
  getContentType,
  resolveWebSrcCandidates,
  serveDataAsset,
  webDistCacheHeaders,
  webDistStale,
} from './static';
import { getVersion } from '../version';
import { getHidSupportStatus } from '../hw-driver/streamdeck-driver';
import { API_PORT as PORT, WS_PORT, FRONTEND_PORT } from '../config';
import type { APIServices } from '../api/types';
import fs from 'node:fs';
import path from 'node:path';

/** Minimum interval between frontend auto-rebuilds in DEV. */
export const WEB_BUILD_MIN_INTERVAL_MS = 60_000;

let webBuildRunning = false;
let webBuildLastTrigger = 0;

/** Tests only: resets the auto-rebuild state. */
export function __resetWebDistRebuildForTests(): void {
  webBuildRunning = false;
  webBuildLastTrigger = 0;
}

let webDistWatcher: chokidar.FSWatcher | null = null;
let webDistDebounce: ReturnType<typeof setTimeout> | null = null;

/** Watcher debounce: rebuilds X ms after the last change. */
export const WEBDIST_WATCH_DEBOUNCE_MS = 8000;

/** Tests only: closes the watcher and clears the debounce. */
export function __resetWebDistWatcherForTests(): void {
  if (webDistDebounce) clearTimeout(webDistDebounce);
  webDistDebounce = null;
  if (webDistWatcher) {
    try {
      void webDistWatcher.close();
    } catch { /* noop */ }
    webDistWatcher = null;
  }
}

/**
 * DEV: watches `web/src` and rebuilds `web/dist` in the background on save.
 *
 * The lazy rebuild (when an .html was requested) arrived too late — mid-test of the
 * relay kiosk — and burned CPU at the worst moment. The watcher rebuilds
 * right after editing (with debounce) and respects the "a build is already
 * in progress" guard of `maybeRebuildWebDist`. It only starts if `web/src` exists
 * (in prod/installed there are no sources: it does nothing).
 */
export function startWebDistWatcher(opts?: {
  debounceMs?: number;
  spawnFn?: (webDir: string) => void;
  /** Tests only: src directory to watch (without this it uses the real candidates). */
  srcDir?: string;
}): void {
  if (webDistWatcher) return;
  if (process.env.DEV_MODE !== 'true') return;
  const srcDir =
    opts?.srcDir ??
    (resolveWebSrcCandidates().find((d) => {
      try {
        return fs.statSync(d).isDirectory();
      } catch {
        return false;
      }
    }) ?? null);
  if (!srcDir) return;
  // In tests, dist goes next to the injected srcDir; in real runs it is resolved
  // with the candidates (web/dist first in DEV).
  const testing = opts?.srcDir !== undefined;
  const sibling = path.join(path.dirname(srcDir), 'dist', 'index.html');
  const distIndex = testing ? (fs.existsSync(sibling) ? sibling : null) : undefined;
  const base = {
    ...(opts?.spawnFn ? { spawnFn: opts.spawnFn } : {}),
    ...(testing ? { srcDir, distIndex } : {}),
  };
  // If already stale at startup, an initial background rebuild.
  void maybeRebuildWebDist(base).catch(() => {});
  const debounceMs = opts?.debounceMs ?? WEBDIST_WATCH_DEBOUNCE_MS;
  webDistWatcher = chokidar.watch(srcDir, {
    ignored: /(^|[\/\\])\../,
    persistent: true,
    ignoreInitial: true,
    depth: 12,
  });
  webDistWatcher.on('all', () => {
    if (webDistDebounce) clearTimeout(webDistDebounce);
    webDistDebounce = setTimeout(() => {
      webDistDebounce = null;
      void maybeRebuildWebDist(base).catch(() => {});
    }, debounceMs);
  });
  console.log(`👀 Vigilando ${srcDir} → rebuild de web-dist al guardar (debounce ${debounceMs / 1000}s)`);
}

function defaultSpawnWebBuild(webDir: string): void {
  try {
    console.log(`🔨 web-dist obsoleto: reconstruyendo en segundo plano (npm run build en ${webDir})…`);
    const t0 = Date.now();
    const cmd =
      process.platform === 'win32' ? ['cmd', '/c', 'npm', 'run', 'build'] : ['npm', 'run', 'build'];
    const proc = Bun.spawn(cmd, { cwd: webDir, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    void proc.exited
      .then(() => {
        webBuildRunning = false;
        console.log(`✅ web-dist reconstruido en ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      })
      .catch((e) => {
        webBuildRunning = false;
        console.warn(`⚠️ web-dist: falló la reconstrucción en segundo plano: ${e instanceof Error ? e.message : e}`);
      });
  } catch {
    webBuildRunning = false;
  }
}

/**
 * DEV_MODE: if `web/src` is newer than `web/dist`, fires `npm run build`
 * in the background (max. 1 per minute, no overlap). So the tunnel serves a fresh UI
 * with no intervention. Non-blocking: the current build is served while it
 * rebuilds (Vite empties `dist` at start: there may be a brief 404
 * gap that clears on reload).
 */
export async function maybeRebuildWebDist(opts?: {
  nowMs?: number;
  spawnFn?: (webDir: string) => void;
  /** Tests only: src/dist override (by default, real candidates). */
  srcDir?: string | null;
  distIndex?: string | null;
}): Promise<boolean> {
  if (process.env.DEV_MODE !== 'true') return false;
  if (webBuildRunning) return false;
  const now = opts?.nowMs ?? Date.now();
  if (now - webBuildLastTrigger < WEB_BUILD_MIN_INTERVAL_MS) return false;
  const srcDir =
    opts?.srcDir !== undefined
      ? opts.srcDir
      : (resolveWebSrcCandidates().find((d) => {
          try {
            return fs.statSync(d).isDirectory();
          } catch {
            return false;
          }
        }) ?? null);
  if (!srcDir) return false;
  const webDir = path.dirname(srcDir);
  const distIndex =
    opts?.distIndex !== undefined ? opts.distIndex : await findWebDistIndex().catch(() => null);
  if (!webDistStale(srcDir, distIndex)) return false;
  webBuildRunning = true;
  webBuildLastTrigger = now;
  try {
    (opts?.spawnFn ?? defaultSpawnWebBuild)(webDir);
  } catch {
    webBuildRunning = false;
  }
  return true;
}

export interface DaemonHttpDeps {
  wsManager: APIServices['wsManager'];
  pluginLoader: APIServices['pluginLoader'];
  actionRunner: APIServices['actionRunner'];
  windowWatcher: APIServices['windowWatcher'];
  onShutdown?: () => void;
}

/** Builds the `fetch` used by `Bun.serve` for the API. Reusable by the tunnel. */
export function createDaemonFetch(deps: DaemonHttpDeps): (req: Request, server?: any) => Promise<Response> {
  return async (req: Request, server?: any): Promise<Response> => {
    const url = new URL(req.url);
    const origin = req.headers.get('origin');
    const corsHeaders = buildCorsHeaders(origin);

    // Handle preflight OPTIONS
    if (isPreflight(req)) {
      return preflightResponse(req);
    }

    // Invite-only LAN guard (see http/lan-guard.ts). The relay tunnel
    // calls with no socket (server undefined → via 'tunnel', already authenticated
    // by the relay) and localhost is exempt.
    const peerIp = getPeerIp(req, server);
    let verdict;
    try {
      // With no socket (relay tunnel) the IP is null by design: the relay already
      // authenticated. With a real socket, null is denied (see lan-guard).
      verdict = evaluateLanAccess(new DatabaseService(), req, peerIp, { allowNullPeer: server == null });
    } catch {
      // No DB (pure handler tests): loopback/tunnel/public only.
      verdict = { ok: false as const, status: 401 as const, code: 'LAN_INVITE_REQUIRED', message: 'Sin permiso' };
      if (peerIp === null && server == null) verdict = { ok: true as const, via: 'tunnel' as const };
    }
    markLanContext(req, { via: verdict.ok ? verdict.via : 'denied', peerIp });
    if (!verdict.ok) {
      return withCors(lanDeniedResponse(req, verdict), origin);
    }
    const finish = (res: Response): Response => withCors(withLanCookie(res, verdict), origin);

    // Serve static assets (uploaded by the user in <data>/assets)
    if (url.pathname.startsWith('/assets/')) {
      const served = await serveDataAsset(url.pathname.replace('/assets/', ''), corsHeaders);
      if (served) return finish(served);

      return finish(new Response('Asset not found', {
        status: 404,
        headers: corsHeaders,
      }));
    }

    // Handle API routes
    if (url.pathname.startsWith('/api/')) {
      const response = await setupAPIRoutes(req, {
        wsManager: deps.wsManager!,
        pluginLoader: deps.pluginLoader!,
        actionRunner: deps.actionRunner!,
        windowWatcher: deps.windowWatcher,
        onShutdown: deps.onShutdown,
      });

      return finish(response);
    }

    // Config for the frontend (centralized ports).
    // Also served by the embedded frontend in prod; here for DEV_MODE.
    // `fp`/`dev` are PUBLIC identity (already exposed in QR/status, no secrets).
    if (url.pathname === '/config') {
      let fp = '';
      let dev = '';
      try {
        const { publicIdentity } = await import('../remote/identity');
        const pub = publicIdentity(new DatabaseService());
        fp = pub.fingerprint;
        dev = pub.deviceId;
      } catch { /* no DB: config without identity */ }
      return finish(new Response(
        JSON.stringify({
          wsPort: WS_PORT,
          apiPort: PORT,
          frontendPort: FRONTEND_PORT,
          fp,
          dev,
        }),
        {
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
          },
        }
      ));
    }

    // Health check
    if (url.pathname === '/health') {
      return finish(new Response(
        JSON.stringify({
          status: 'ok',
          timestamp: Date.now(),
          version: getVersion(),
          websocket: WS_PORT,
          // HID diagnostics: without this, a missing binding in production was
          // indistinguishable from "no StreamDeck connected".
          hid: getHidSupportStatus(),
        }),
        {
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
          },
        }
      ));
    }

    // Embedded frontend (web-dist): same as the dedicated `server.ts` server,
    // so the tunnel (`/t/<token>/…`) serves the real UI on the
    // mobile instead of the API's plain text. NOTE: in DEV the tunnel does NOT proxy
    // to Astro dev even if fresher: dev bundles (`/@id/`, HMR…)
    // do not survive the relay's URL rewriter and the app would be left without
    // JS; the build is served and rebuilt only if stale (below).
    try {
      const filePath = url.pathname === '/' ? '/index.html' : url.pathname;
      const found = await findWebDistFile(filePath);
      if (found) {
        if (filePath.endsWith('.html')) {
          // Documents only (not every asset): if the build is stale,
          // rebuild in the background for the next load.
          void maybeRebuildWebDist().catch(() => {});
        }
        return finish(new Response(Bun.file(found), {
          headers: {
            ...corsHeaders,
            'Content-Type': getContentType(filePath),
            ...webDistCacheHeaders(filePath),
          },
        }));
      }
    } catch {
      /* falls through to the SPA fallback */
    }

    // SPA fallback to index.html (frontend routes with no file of their own).
    try {
      const indexPath = await findWebDistIndex();
      if (indexPath) {
        void maybeRebuildWebDist().catch(() => {});
        return finish(new Response(Bun.file(indexPath), {
          headers: {
            ...corsHeaders,
            'Content-Type': 'text/html',
            'Cache-Control': 'no-store',
          },
        }));
      }
    } catch {
      /* no web-dist: diagnostic message */
    }

    return finish(new Response('BunDeck API Server', {
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/plain; charset=utf-8',
      },
    }));
  };
}
