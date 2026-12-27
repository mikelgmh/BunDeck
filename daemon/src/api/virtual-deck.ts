/**
 * Rutas dev del Virtual Deck simulador (item 234):
 *
 * - `GET  /api/v1/devices/virtual-deck/state` — estado + geometría +
 *   firmas capturadas + logs (emitidos y resueltos). Con la flag
 *   apagada responde `{enabled:false}` (la UI devuelve 200 sin secretos
 *   para poder ocultarse; el resto de rutas es 404).
 * - `POST /api/v1/devices/virtual-deck/connect` `{modelId?}` ·
 *   `POST .../disconnect` — ciclo de vida de la conexión virtual.
 * - `POST /api/v1/devices/virtual-deck/inject` `{event}` o `{events}` —
 *   inyección inmediata de uno o varios eventos en orden.
 * - `POST /api/v1/devices/virtual-deck/script` `{events:[{atMs,...}]}` —
 *   guion determinista (esperas reales incrementales; ver manager).
 * - `GET  /api/v1/devices/virtual-deck/keys/:index/data` ·
 *   `GET  /api/v1/devices/virtual-deck/segments/:index/data` — buffer
 *   RGB capturado (base64 + tamaño) para pintar la placa dev.
 *
 * GUARDAS (todas las rutas): flag `BUNDECK_VIRTUAL_DECK=1` para mutar y
 * solo-anfitrión LAN (mismo `denyLanGuest` que admin: un invitado LAN
 * `invite`/`public`/`denied` recibe 403 aunque presente sesión; sin
 * LanContext —llamadas directas/tests— se permite por compatibilidad,
 * el guard HTTP ya filtró antes). Esto es superficie de DESARROLLO
 * local, nunca controlable desde LAN.
 */
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';
import { getLanContext } from '../http/lan-guard';
import {
  virtualDeckManager,
  normalizeVirtualModelId,
  type VirtualScriptEvent,
} from '../hw-driver/virtual-deck-manager';

function denyLanGuest(req: Request): ReturnType<typeof jsonResponse> | null {
  const via = getLanContext(req)?.via;
  if (via === 'invite' || via === 'public' || via === 'denied') {
    return jsonResponse(
      { error: 'Solo el anfitrión (localhost) puede usar el simulador dev.', code: 'LAN_HOST_ONLY' },
      403,
    );
  }
  return null;
}

function disabledResponse(): ReturnType<typeof jsonResponse> {
  return jsonResponse(
    { error: 'Virtual Deck dev feature disabled (set BUNDECK_VIRTUAL_DECK=1)', code: 'VIRTUAL_DECK_DISABLED' },
    404,
  );
}

const PREFIX = '/api/v1/devices/virtual-deck';

export const handleVirtualDeck: ApiHandler = async (req, { method, path, services }) => {
  if (!path.startsWith(PREFIX)) return null;
  const denied = denyLanGuest(req);
  if (denied) return denied;
  // Broadcast en vivo para el panel dev (best-effort).
  try {
    virtualDeckManager.setBroadcaster((event, payload, topic) => {
      try { (services as any)?.wsManager?.broadcast?.(event, payload, topic); } catch { /* noop */ }
    });
  } catch { /* noop */ }

  const enabled = virtualDeckManager.isEnabled();

  if (path === `${PREFIX}/state`) {
    if (method !== 'GET') return null;
    return jsonResponse(virtualDeckManager.getState());
  }

  if (!enabled) return disabledResponse();

  if (path === `${PREFIX}/connect`) {
    if (method !== 'POST') return null;
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    try {
      const { deviceId, modelId } = await virtualDeckManager.connect(normalizeVirtualModelId(body?.modelId));
      return jsonResponse({ success: true, deviceId, modelId, state: virtualDeckManager.getState() });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  }

  if (path === `${PREFIX}/disconnect`) {
    if (method !== 'POST') return null;
    const disconnected = await virtualDeckManager.disconnect().catch(() => false);
    return jsonResponse({ success: true, disconnected, state: virtualDeckManager.getState() });
  }

  if (path === `${PREFIX}/inject`) {
    if (method !== 'POST') return null;
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const events: VirtualScriptEvent[] = Array.isArray(body?.events)
      ? body.events
      : body?.event ? [body.event] : [];
    if (!events.length) {
      return jsonResponse({ error: 'event (objeto) o events (lista) requerido' }, 400);
    }
    try {
      for (const evt of events) virtualDeckManager.injectOne(evt);
      return jsonResponse({ success: true, executed: events.length, state: virtualDeckManager.getState() });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  }

  if (path === `${PREFIX}/script`) {
    if (method !== 'POST') return null;
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const events = Array.isArray(body?.events) ? body.events as VirtualScriptEvent[] : null;
    if (!events) return jsonResponse({ error: 'events (lista ordenada) requerido' }, 400);
    try {
      const { executed } = await virtualDeckManager.runScript(events);
      return jsonResponse({ success: true, executed, state: virtualDeckManager.getState() });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  }

  const keyDataMatch = path.match(new RegExp(`^${PREFIX}/keys/(\\d+)/data$`));
  if (keyDataMatch) {
    if (method !== 'GET') return null;
    const deck = virtualDeckManager.getDeck();
    if (!deck) return jsonResponse({ error: 'Virtual Deck dev no conectado' }, 404);
    const idx = Number(keyDataMatch[1]);
    const captured = deck.getCapturedKey(idx);
    if (!captured || (captured.buffer === null && captured.color === null)) {
      return jsonResponse({ error: 'Sin captura para esa tecla' }, 404);
    }
    return jsonResponse({
      index: idx,
      sig: captured.sig,
      format: captured.format,
      width: captured.width,
      height: captured.height,
      color: captured.color,
      data: captured.buffer ? captured.buffer.toString('base64') : null,
    });
  }

  const segDataMatch = path.match(new RegExp(`^${PREFIX}/segments/(\\d+)/data$`));
  if (segDataMatch) {
    if (method !== 'GET') return null;
    const deck = virtualDeckManager.getDeck();
    if (!deck) return jsonResponse({ error: 'Virtual Deck dev no conectado' }, 404);
    const idx = Number(segDataMatch[1]);
    const captured = deck.getCapturedSegment(idx);
    if (!captured || captured.buffer === null) {
      return jsonResponse({ error: 'Sin captura para ese segmento' }, 404);
    }
    const geo = deck.getStripGeometry();
    const isFullWindow = captured.len !== captured.width * captured.height * 3;
    return jsonResponse({
      index: idx,
      sig: captured.sig,
      format: 'rgb',
      x: captured.x, y: captured.y,
      width: captured.width, height: captured.height,
      windowWidth: geo?.windowWidth ?? null,
      windowHeight: geo?.windowHeight ?? null,
      fullWindow: isFullWindow,
      data: captured.buffer.toString('base64'),
    });
  }

  return null;
};
