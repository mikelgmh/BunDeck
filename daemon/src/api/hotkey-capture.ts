/**
 * Rutas `/api/v1/hotkey-capture/*` — grabación global de atajos vía launcher.
 *
 * Flujo (el launcher empuja por WS, la web no sondea al launcher):
 * 1. La web pide `POST start` (solo sesión local) → el daemon crea la sesión
 *    y difunde `hotkey.capture-requested` (topic `hotkey`).
 * 2. El launcher (cliente WS suscrito a `hotkey`) instala su hook de bajo
 *    nivel, captura la combinación tragando las teclas (suprime Recortes,
 *    Win, etc.; `Ctrl+Alt+Supr` es imposible por diseño de Windows) y la
 *    devuelve con `POST result`.
 * 3. El daemon difunde `hotkey.capture-result` (topic `hotkey`) y la web
 *    rellena el campo (o cae al grabador del navegador si no hay launcher).
 *
 * Sin launcher (o sin soporte en la plataforma) la sesión expira por timeout
 * y la web usa su grabador local: el resultado `timeout`/`unsupported` es
 * una señal, no un error fatal.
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
  // Igual que /files/select: el túnel no puede capturar teclas del PC.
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
  } catch { /* mejor esfuerzo */ }
}

export const handleHotkeyCapture: ApiHandler = async (req, { url, method, path, services }) => {
  // POST /api/v1/hotkey-capture/start { session?, timeoutMs? }
  if (path === '/api/v1/hotkey-capture/start' && method === 'POST') {
    if (!isLocal(req)) return localOnly();
    const body: any = await req.json().catch(() => ({}));
    // Una sola captura activa cada vez (el hook global es exclusivo).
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
    } catch { /* mejor esfuerzo */ }
    // Poda de sesiones viejas (memoria acotada).
    if (sessions.size > 20) {
      const done = [...sessions.values()].filter((s) => s.status !== 'pending').sort((a, b) => a.createdAt - b.createdAt);
      for (let i = 0; i < sessions.size - 20 && i < done.length; i++) sessions.delete(done[i].session);
    }
    return jsonResponse({ success: true, session, timeoutMs });
  }

  // GET /api/v1/hotkey-capture/result?session=… (fallback por si se pierde el WS)
  if (path === '/api/v1/hotkey-capture/result' && method === 'GET') {
    const session = validSessionId(url.searchParams.get('session'));
    if (!session) return jsonResponse({ error: 'session requerida' }, 400);
    const entry = sessions.get(session);
    if (!entry) return jsonResponse({ error: 'sesión desconocida' }, 404);
    sweep(entry, services);
    return jsonResponse({ session: entry.session, status: entry.status, combo: entry.combo });
  }

  // POST /api/v1/hotkey-capture/result { session, combo } | { session, cancelled } | { session, unsupported }
  // Lo llama el launcher tras capturar (o al no poder: plataforma sin soporte).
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

  // POST /api/v1/hotkey-capture/cancel { session } (la web aborta: cierra el diálogo, pulsa Esc…)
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
