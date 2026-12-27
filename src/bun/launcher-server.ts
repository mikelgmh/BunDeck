/**
 * launcher-server.ts — localhost-only mini API for the GPUI mini-window
 * (control panel). Dev only (`electrobun dev`): in production the owner
 * of updates is the Rust launcher (see UPDATE_SYSTEM.md) and these update
 * routes are legacy — the launcher no longer calls them.
 *
 * Routes:
 * - GET  /__launcher/ping         -> { ok: true, host: 'electrobun' } (presence, no side effects)
 * - POST /__launcher/open-window  -> opens the dashboard BrowserWindow
 * - GET  /__launcher/update-check -> { updateAvailable, version? } (legacy dev)
 * - POST /__launcher/update-apply -> { ok } (legacy dev)
 */

export interface OpenWindowResult {
  opened: boolean;
  url?: string;
  reason?: string;
}

export interface UpdateCheckResult {
  updateAvailable: boolean;
  updateReady?: boolean;
  version?: string;
}

export interface LauncherServerDeps {
  openWindow: () => OpenWindowResult | Promise<OpenWindowResult>;
  checkUpdate: () => UpdateCheckResult | Promise<UpdateCheckResult>;
  applyUpdate: () => { ok: boolean } | Promise<{ ok: boolean }>;
  /** Controls of the frameless window (optional: the GPUI launcher does not use them). */
  windowMinimize?: () => void | Promise<void>;
  windowToggleMaximize?: () => { maximized: boolean } | Promise<{ maximized: boolean }>;
  windowClose?: () => void | Promise<void>;
  windowIsMaximized?: () => boolean | Promise<boolean>;
}

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

export async function handleLauncherRequest(req: Request, deps: LauncherServerDeps): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }
  try {
    if (url.pathname === '/__launcher/ping' && req.method === 'GET') {
      return json({ ok: true, host: 'electrobun' });
    }
    if (url.pathname === '/__launcher/open-window' && req.method === 'POST') {
      const res = await deps.openWindow();
      return json({ ok: true, ...res });
    }
    if (url.pathname === '/__launcher/update-check' && req.method === 'GET') {
      const res = await deps.checkUpdate();
      return json({ ok: true, ...res });
    }
    if (url.pathname === '/__launcher/update-apply' && req.method === 'POST') {
      const res = await deps.applyUpdate();
      return json({ ok: true, ...res });
    }
    if (url.pathname === '/__launcher/window-minimize' && req.method === 'POST') {
      await deps.windowMinimize?.();
      return json({ ok: true });
    }
    if (url.pathname === '/__launcher/window-toggle-maximize' && req.method === 'POST') {
      const res = (await deps.windowToggleMaximize?.()) ?? { maximized: false };
      return json({ ok: true, ...res });
    }
    if (url.pathname === '/__launcher/window-close' && req.method === 'POST') {
      await deps.windowClose?.();
      return json({ ok: true });
    }
    if (url.pathname === '/__launcher/window-state' && req.method === 'GET') {
      const maximized = (await deps.windowIsMaximized?.()) ?? false;
      return json({ ok: true, maximized });
    }
  } catch (e) {
    return json({ ok: false, error: String(e) }, 500);
  }
  return json({ ok: false, error: 'not-found' }, 404);
}

/** Serves the API on 127.0.0.1 (never LAN). Throws if the port is taken. */
export function startLauncherServer(deps: LauncherServerDeps, port: number, hostname = '127.0.0.1') {
  return Bun.serve({
    port,
    hostname,
    fetch: (req: Request) => handleLauncherRequest(req, deps),
    error: () => new Response('Launcher API error', { status: 500 }),
  });
}
