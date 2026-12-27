/**
 * Routes `/api/v1/hotkey-capture/*` — global shortcut recording via the launcher.
 *
 * Flow (the launcher pushes over WS; the web does not poll the launcher):
 * 1. The web requests `POST start` (local session only) → the daemon creates the session
 *    and broadcasts `hotkey.capture-requested` (topic `hotkey`).
 * 2. The launcher (WS client subscribed to `hotkey`) installs its low-level
 *    hook, captures the combination swallowing the keys (suppresses Snipping Tool,
 *    Win, etc.; `Ctrl+Alt+Del` is impossible by Windows design) and
 *    returns it with `POST result`.
 * 3. The daemon broadcasts `hotkey.capture-result` (topic `hotkey`) and the web
 *    fills the field (or falls back to the browser recorder if there is no launcher).
 *
 * With no launcher (or no platform support) the session expires by timeout
 * and the web uses its local recorder: the `timeout`/`unsupported` result is
 * a signal, not a fatal error.
 */
import { jsonResponse } from './http-helpers';
import { getLanContext } from '../http/lan-guard';
import type { ApiHandler } from './types';

export const CAPTURE_TOPIC = 'hotkey';
export const CAPTURE_TIMEOUT_DEFAULT_MS = 15000;
export const CAPTURE_TIMEOUT_MAX_MS = 60000;

export type CaptureStatus = 'pending' | 'captured' | 'cancelled' | 'timeout' | 'unsupported';

interface CaptureSession {
  session: string;
  status: CaptureStatus;
  combo: string | null;
  createdAt: number;
  timeoutMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const sessions = new Map<string, CaptureSession>();

function isLocal(req: Request): boolean {
  // Same as /files/select: the tunnel cannot capture keys from the PC.
  return getLanContext(req)?.via !== 'tunnel';
}

function localOnly(): Response {
  return jsonResponse(
    { success: false, error: 'hotkey capture solo disponible en sesión local (este PC)' },
    501,
  );
}

function validSessionId(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 80 || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
  return s;
}

function sweep(session: CaptureSession, services: any): void {
  if (session.status !== 'pending') return;
  if (Date.now() - session.createdAt < session.timeoutMs) return;
  finish(session, 'timeout', null, services);
}

function finish(session: CaptureSession, status: CaptureStatus, combo: string | null, services: any): void {
  if (session.status !== 'pending') return;
  if (session.timer) {
    clearTimeout(session.timer);
    session.timer = null;
  }
  session.status = status;
  session.combo = combo;
  try {
    services.wsManager?.broadcast?.(
      'hotkey.capture-result',
      { session: session.session, status, combo, timestamp: Date.now() },
      CAPTURE_TOPIC,
    );
  } catch { /* best-effort */ }
}

export const handleHotkeyCapture: ApiHandler = async (req, { url, method, path, services }) => {
  // POST /api/v1/hotkey-capture/start { session?, timeoutMs? }
  if (path === '/api/v1/hotkey-capture/start' && method === 'POST') {
    if (!isLocal(req)) return localOnly();
    const body: any = await req.json().catch(() => ({}));
    // Only one active capture at a time (the global hook is exclusive).
    for (const s of sessions.values()) {
      sweep(s, services);
      if (s.status === 'pending') {
        return jsonResponse({ success: false, error: 'ya hay una captura en curso', session: s.session }, 409);
      }
    }
    const session = validSessionId(body?.session) ?? crypto.randomUUID();
    if (sessions.has(session)) {
      return jsonResponse({ success: false, error: 'sesión duplicada' }, 409);
    }
    const timeoutMs = Math.min(
      Math.max(Number(body?.timeoutMs) || CAPTURE_TIMEOUT_DEFAULT_MS, 1000),
      CAPTURE_TIMEOUT_MAX_MS,
    );
    const entry: CaptureSession = {
      session,
      status: 'pending',
      combo: null,
      createdAt: Date.now(),
      timeoutMs,
      timer: null,
    };
    entry.timer = setTimeout(() => finish(entry, 'timeout', null, services), timeoutMs);
    sessions.set(session, entry);
    try {
      services.wsManager?.broadcast?.(
        'hotkey.capture-requested',
        { session, timeoutMs, timestamp: Date.now() },
        CAPTURE_TOPIC,
      );
    } catch { /* best-effort */ }
    // Pruning of old sessions (bounded memory).
    if (sessions.size > 20) {
      const done = [...sessions.values()].filter((s) => s.status !== 'pending').sort((a, b) => a.createdAt - b.createdAt);
      for (let i = 0; i < sessions.size - 20 && i < done.length; i++) sessions.delete(done[i].session);
    }
    return jsonResponse({ success: true, session, timeoutMs });
  }

  // GET /api/v1/hotkey-capture/result?session=… (fallback if the WS is lost)
  if (path === '/api/v1/hotkey-capture/result' && method === 'GET') {
    const session = validSessionId(url.searchParams.get('session'));
    if (!session) return jsonResponse({ error: 'session requerida' }, 400);
    const entry = sessions.get(session);
    if (!entry) return jsonResponse({ error: 'sesión desconocida' }, 404);
    sweep(entry, services);
    return jsonResponse({ session: entry.session, status: entry.status, combo: entry.combo });
  }

  // POST /api/v1/hotkey-capture/result { session, combo } | { session, cancelled } | { session, unsupported }
  // Called by the launcher after capturing (or when it cannot: unsupported platform).
  if (path === '/api/v1/hotkey-capture/result' && method === 'POST') {
    if (!isLocal(req)) return localOnly();
    const body: any = await req.json().catch(() => ({}));
    const session = validSessionId(body?.session);
    if (!session) return jsonResponse({ error: 'session requerida' }, 400);
    const entry = sessions.get(session);
    if (!entry) return jsonResponse({ error: 'sesión desconocida' }, 404);
    sweep(entry, services);
    if (entry.status !== 'pending') {
      return jsonResponse({ session: entry.session, status: entry.status, combo: entry.combo });
    }
    if (body?.cancelled === true) {
      finish(entry, 'cancelled', null, services);
      return jsonResponse({ session: entry.session, status: entry.status, combo: null });
    }
    if (body?.unsupported === true) {
      finish(entry, 'unsupported', null, services);
      return jsonResponse({ session: entry.session, status: entry.status, combo: null });
    }
    const combo = String(body?.combo ?? '').trim().slice(0, 100);
    if (!combo) return jsonResponse({ error: 'combo requerido' }, 400);
    finish(entry, 'captured', combo, services);
    return jsonResponse({ session: entry.session, status: entry.status, combo: entry.combo });
  }

  // POST /api/v1/hotkey-capture/cancel { session } (the web aborts: closes the dialog, presses Esc…)
  if (path === '/api/v1/hotkey-capture/cancel' && method === 'POST') {
    const body: any = await req.json().catch(() => ({}));
    const session = validSessionId(body?.session);
    if (!session) return jsonResponse({ error: 'session requerida' }, 400);
    const entry = sessions.get(session);
    if (!entry) return jsonResponse({ error: 'sesión desconocida' }, 404);
    sweep(entry, services);
    if (entry.status === 'pending') finish(entry, 'cancelled', null, services);
    return jsonResponse({ session: entry.session, status: entry.status, combo: entry.combo });
  }

  return null;
};
