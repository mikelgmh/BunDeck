/**
 * Routes `/api/v1/shortcuts/*` — global keyboard shortcuts.
 *
 * - The web app registers its shortcuts in `settings` (`shortcuts.config`); the
 *   Rust launcher polls them and registers them with RegisterHotKey (Win32).
 * - POST /api/v1/shortcuts/trigger { id, source?, executionId? } runs the
 *   server actions (next/previous profile, mute all) and broadcasts
 *   `shortcut.triggered` (topic `shortcuts`) so web clients apply the
 *   UI-only actions (panels, kiosk).
 *
 * Anti-double-execution rule ("the first one to capture wins"): window of
 * 800 ms per id; a second trigger with another `executionId` inside the
 * window is rejected with { deduped: true }. The same `executionId`
 * repeated (retry/echo) is also rejected. Web clients additionally ignore
 * broadcasts whose `executionId` they already ran locally.
 */
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';

export const SHORTCUT_IDS = [
  'toggle-panels',
  'next-profile',
  'prev-profile',
  'mute-all',
  'toggle-kiosk',
] as const;

export type ShortcutId = (typeof SHORTCUT_IDS)[number];

/** UI-only: the daemon does not run them, it only broadcasts them to clients. */
const UI_ONLY: ReadonlySet<string> = new Set(['toggle-panels', 'toggle-kiosk']);

/** "First one wins" window per id (ms) + echo memory (ms). */
export const FIRST_WINS_MS = 800;
const ECHO_MEMORY_MS = 30_000;

interface TriggerRecord {
  executionId: string | null;
  at: number;
}

const lastById = new Map<string, TriggerRecord>();

function now(): number {
  return Date.now();
}

export function stepProfileIds(ids: string[], activeId: string | null, dir: 1 | -1): string | null {
  if (ids.length === 0) return null;
  if (ids.length === 1) return ids[0];
  const i = activeId ? ids.indexOf(activeId) : -1;
  if (i === -1) return dir === 1 ? ids[0] : ids[ids.length - 1];
  return ids[(i + dir + ids.length) % ids.length];
}

export const handleShortcuts: ApiHandler = async (_req, { url, method, path, db, services }) => {
  if (path === '/api/v1/shortcuts/trigger' && method === 'POST') {
    const body: any = await _req.json().catch(() => ({}));
    const id = String(body?.id ?? '');
    const source = String(body?.source ?? 'unknown');
    const executionId = typeof body?.executionId === 'string' && body.executionId ? body.executionId : null;

    if (!id || !(SHORTCUT_IDS as readonly string[]).includes(id)) {
      return jsonResponse({ error: `id de atajo desconocido: ${id || '(vacío)'}`, known: [...SHORTCUT_IDS] }, 400);
    }

    // `notifyOnly` (the web app already ran it locally): it is a notice, not a
    // capture — it does not compete in the first-wins window nor poison it: it only
    // broadcasts to other clients without re-running server actions.
    if (body?.notifyOnly === true) {
      try {
        services.wsManager?.broadcast?.(
          'shortcut.triggered',
          { id, source, executionId, server: { handled: false, notified: true }, timestamp: Date.now() },
          'shortcuts',
        );
      } catch {
        /* best-effort */
      }
      return jsonResponse({ ok: true, id, deduped: false, notified: true });
    }

    // Anti-double-execution: the first to capture wins.
    const prev = lastById.get(id);
    const t = now();
    if (prev) {
      if (executionId && prev.executionId === executionId && t - prev.at < ECHO_MEMORY_MS) {
        return jsonResponse({ ok: true, id, deduped: true, reason: 'echo' });
      }
      if (t - prev.at < FIRST_WINS_MS && prev.executionId !== executionId) {
        return jsonResponse({ ok: true, id, deduped: true, reason: 'first-wins' });
      }
    }
    lastById.set(id, { executionId, at: t });

    let serverResult: any = { handled: false };

    if (id === 'next-profile' || id === 'prev-profile') {
      const profiles = db.getProfiles();
      if (profiles.length === 0) {
        return jsonResponse({ error: 'Sin perfiles' }, 404);
      }
      const current = db.getSetting('current.profile_id');
      const target = stepProfileIds(
        profiles.map((p: any) => p.id),
        current,
        id === 'next-profile' ? 1 : -1,
      );
      if (!target) return jsonResponse({ error: 'Sin perfiles' }, 404);
      if (typeof services.wsManager?.navigateProfileTo === 'function') {
        services.wsManager.navigateProfileTo({
          profileId: target,
          originDeviceId: null,
          targets: { kind: 'all' as const },
          context: { source: 'shortcut', shortcutId: id, executionId },
        });
      } else {
        db.setCurrentProfile(target);
        services.wsManager?.broadcast?.('profile.navigate', { profileId: target }, 'profiles');
      }
      serverResult = { handled: true, profileId: target };
    } else if (id === 'mute-all') {
      try {
        const result = await services.actionRunner?.executeAction?.(
          { type: 'app-volume', pluginId: 'audio-mixer', parameters: { mute: 'true' } },
          { source: 'shortcut', shortcutId: id, executionId, timestamp: Date.now() },
        );
        serverResult = { handled: true, result: result?.result ?? result ?? null };
      } catch (error) {
        serverResult = { handled: false, error: error instanceof Error ? error.message : String(error) };
      }
    } else {
      // toggle-panels / toggle-kiosk: UI-only, the daemon only broadcasts.
      serverResult = { handled: false, uiOnly: true };
    }

    try {
      services.wsManager?.broadcast?.(
        'shortcut.triggered',
        { id, source, executionId, server: serverResult, timestamp: Date.now() },
        'shortcuts',
      );
    } catch {
      /* best-effort */
    }

    return jsonResponse({ ok: true, id, deduped: false, ...serverResult });
  }

  // List of known ids (the launcher validates before registering).
  if (path === '/api/v1/shortcuts' && method === 'GET') {
    void url;
    return jsonResponse({ ids: [...SHORTCUT_IDS], uiOnly: [...UI_ONLY], firstWinsMs: FIRST_WINS_MS });
  }

  return null;
};
