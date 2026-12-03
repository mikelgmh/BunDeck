/**
 * Rutas `/api/v1/input/*` — keypads/numpads externos ("Stream Deck sin
 * pantallas", helper `bundeck-input` por stdio).
 *
 * - `GET /api/v1/input/keyboards` → `{keyboards, registered, helper:{alive,version,caps}, permissions}`
 *   `keyboards`: teclados DETECTADOS por el helper (crudos, para onboarding;
 *   `isPrimary` tal cual del helper —siempre `false`, sin auto-marcado—);
 *   `registered`: keypads lógicos configurados (con cols/rows, present/grabbed).
 * - `POST /api/v1/input/learn/start {deviceId}` → `{ok, sessionId}`
 * - `POST /api/v1/input/learn/stop` → `{ok, stopped}`
 * - `POST /api/v1/input/detect/start` → `{ok, sessionId, expiresAt}`
 *   (paso 1 del wizard: monitor-grabs `swallow=false` inocuos en los
 *   no-primarios sin vincular; la selección ocurre en el cliente con el
 *   primer `input.key`)
 * - `POST /api/v1/input/detect/stop` → `{ok, stopped}`
 * - `GET /api/v1/input/status` → `{helper, permissions, learning, detect, detected, registered, safeMode}`
 */
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';
import { keypadManager } from '../input/keypad-manager';

export const handleInput: ApiHandler = async (_req, { url, method, path }) => {
  void url;

  if (path === '/api/v1/input/keyboards' && method === 'GET') {
    const s = keypadManager.statusView();
    return jsonResponse({
      keyboards: keypadManager.getDetectedKeyboards(),
      registered: keypadManager.getKeyboards(),
      helper: s.helper,
      permissions: s.permissions,
    });
  }

  if (path === '/api/v1/input/learn/start' && method === 'POST') {
    const body: any = await _req.json().catch(() => ({}));
    const deviceId = typeof body?.deviceId === 'string' ? body.deviceId : null;
    if (!deviceId) {
      return jsonResponse({ error: 'deviceId requerido' }, 400);
    }
    try {
      const { sessionId } = keypadManager.startLearn(deviceId);
      return jsonResponse({ ok: true, sessionId });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const code = /no encontrado/i.test(msg) ? 404 : 400;
      return jsonResponse({ error: msg }, code);
    }
  }

  if (path === '/api/v1/input/learn/stop' && method === 'POST') {
    const { stopped } = keypadManager.stopLearn();
    return jsonResponse({ ok: true, stopped });
  }

  if (path === '/api/v1/input/detect/start' && method === 'POST') {
    const { sessionId } = keypadManager.startDetect();
    const s = keypadManager.statusView();
    return jsonResponse({ ok: true, sessionId, expiresAt: s.detect.expiresAt });
  }

  if (path === '/api/v1/input/detect/stop' && method === 'POST') {
    const { stopped } = keypadManager.stopDetect();
    return jsonResponse({ ok: true, stopped });
  }

  if (path === '/api/v1/input/status' && method === 'GET') {
    const s = keypadManager.statusView();
    return jsonResponse({
      helper: s.helper,
      permissions: s.permissions,
      learning: s.learning,
      detect: s.detect,
      detected: keypadManager.getDetectedKeyboards(),
      keyboards: keypadManager.getKeyboards(),
      safeMode: s.safeMode,
    });
  }

  return null;
};
