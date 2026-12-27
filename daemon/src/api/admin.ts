/**
 * Routes `/api/v1/admin/*` and `/api/v1/update`.
 *
 * Contract for `POST /api/v1/admin/shutdown` (coordinated with the host):
 * replies `{success:true}` IMMEDIATELY and shuts down deferred
 * (via `services.onShutdown`, which server.ts injects from lifecycle.ts).
 * Without `onShutdown` (tests) it replies the same way without shutting down.
 *
 * `POST /api/v1/update`: canonical 501 — updates are handled by the
 * launcher (see UPDATE_SYSTEM.md), not the daemon API.
 */
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';
import { resetDatabaseToDefaults } from '../db';
import { normalizeSeedLocale } from '../default-profile';
import { getLanContext } from '../http/lan-guard';

/**
 * Host-only for destructive operations (reset/shutdown):
 * if the request carries an invited-LAN LanContext (`via: 'invite'`) it is
 * denied with 403 (same code as invitation management). Loopback
 * and the relay tunnel (the relay already authenticates) keep access. With no context
 * (direct handler calls: tests/unit) it is allowed for compatibility
 * — the HTTP guard (`lan-guard.ts`) already filtered out non-guests beforehand.
 *
 * TODO(P0 follow-up): extend host-only to all of `/api/v1/admin/*` and to
 * `prepare-update` once confirmed that no legitimate LAN client
 * (guest mobile panel, remote CLI) needs them; today only reset+shutdown
 * are restricted so as not to break existing flows.
 */
function denyLanGuest(req: Request): ReturnType<typeof jsonResponse> | null {
  const via = getLanContext(req)?.via;
  if (via === 'invite' || via === 'public' || via === 'denied') {
    return jsonResponse(
      { error: 'Solo el anfitrión (localhost) puede ejecutar esta acción.', code: 'LAN_HOST_ONLY' },
      403,
    );
  }
  return null;
}

export const handleAdmin: ApiHandler = async (_req, { method, path, services }) => {
  // Full reset to factory values. Requires explicit confirmation
  // ({ "confirm": true }): without it, it replies 400 touching nothing.
  // Deletes EVERYTHING (profiles, pages, buttons, variables, settings, sessions…)
  // and restores the default seed (profile + built-in plugins).
  if (path === '/api/v1/admin/reset') {
    if (method === 'POST') {
      const denied = denyLanGuest(_req);
      if (denied) return denied;
      let body: any = {};
      try { body = await _req.json(); } catch { body = {}; }
      if (body?.confirm !== true) {
        return jsonResponse(
          { error: 'Confirmación requerida', hint: 'Repite la petición con { "confirm": true }.' },
          400
        );
      }
      try {
        // Optional `locale` ('es'/'en'): language of the recreated seed. Without it,
        // the saved `ui.language` is respected (the frontend persists it when
        // the language is changed in Settings).
        const locale = normalizeSeedLocale((body as any)?.locale) ?? undefined;
        const result = await resetDatabaseToDefaults(locale ? { locale } : undefined);
        try {
          services.wsManager?.broadcast('profile.updated', { profileId: result.profileId, reset: true }, 'profiles');
        } catch { /* noop: the frontend reloads after the reset */ }
        return jsonResponse({ success: true, reset: true, ...result });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 500);
      }
    }
  }

  if (path === '/api/v1/admin/shutdown') {
    if (method === 'POST') {
      const denied = denyLanGuest(_req);
      if (denied) return denied;
      console.log('Shutdown requested via API');

      // Deferred shutdown via lifecycle (2s) so the CLI/web can process
      // the response before the process dies.
      services.onShutdown?.();

      return jsonResponse({ success: true, message: 'Shutting down...' });
    }
  }

  // Deprecated: update flow moved to the launcher (ver UPDATE_SYSTEM.md).
  // Kept as 501 so old clients fail loudly instead of hanging.
  if (path === '/api/v1/update') {
    if (method === 'POST') {
      return jsonResponse(
        { error: 'Gone', message: 'Updates are managed by the launcher updater, not the daemon API.' },
        501
      );
    }
  }

  return null;
};
