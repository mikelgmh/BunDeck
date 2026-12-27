/**
 * Rutas `/api/v1/encoders*` — CRUD de diales por página (item 231).
 * Mismo patrón que buttons.ts (jsonResponse, 400/404/409, broadcasts):
 * - GET    /api/v1/encoders?pageId=<id>        lista de la página
 * - POST   /api/v1/encoders {page_id, encoder_index, data, id?}
 *          upsert por (page_id, encoder_index): 201 si crea, 200 si actualiza
 * - GET    /api/v1/encoders/:id
 * - PUT    /api/v1/encoders/:id {data?, encoder_index?}
 * - DELETE /api/v1/encoders/:id
 * El `data` es la forma EncoderData de db.ts (validación mínima: objeto
 * JSON). La ejecución de gestos de dial (item 232, Fase 2) va por
 * POST /api/v1/encoders/press, el camino interno que usa el driver HW;
 * el pintado de la tira es Fase 3 (item 233), cuyos gestos
 * touch/longTouch/swipe también entran por este press (con position
 * y from/to de swipe en el contexto).
 */
import { jsonResponse, isUniqueConstraintError } from './http-helpers';
import { broadcastNavSideEffects } from './flows';
import type { ApiHandler } from './types';

function sendEncoderError(error: unknown, fallback409?: string): Response {
  if (isUniqueConstraintError(error)) {
    return jsonResponse({ error: fallback409 ?? 'Conflicto de unicidad' }, 409);
  }
  if (error instanceof Error) {
    if (/conflicto/i.test(error.message)) return jsonResponse({ error: error.message }, 409);
    if (/no encontrad[ao]/i.test(error.message)) return jsonResponse({ error: error.message }, 404);
    // Payload inválido (encoder_index, data no objeto, page_id ausente…): 400, no 500.
    if (/inv[aá]lid|requerido|objeto/i.test(error.message)) {
      return jsonResponse({ error: error.message }, 400);
    }
  }
  throw error;
}

const ENCODER_TRIGGERS = ['cw', 'ccw', 'push', 'touch', 'longTouch', 'swipe'] as const;

/** Posición {x,y} finita desde el body/contexto (null si no vale). */
function validPosition(v: any): { x: number; y: number } | null {
  if (!v || typeof v !== 'object') return null;
  const x = Number(v.x);
  const y = Number(v.y);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}
const ENCODER_PUSH_TYPES = ['short', 'long', 'double', 'triple'] as const;

export const handleEncoders: ApiHandler = async (_req, { url, method, path, db, services }) => {
  // ---- Ejecución de un gesto de dial (item 232): camino canónico del
  // driver HW (POST interno) y del "Probar" de la UI. Resuelve el
  // encoder persistido y ejecuta UNA vez su flujo para el trigger:
  // cw/ccw por rotación discreta (ticks con signo en el contexto) o
  // push por pressType. Antes del bloque /:id para que `press` no se
  // confunda con un id de encoder. ----
  if (path === '/api/v1/encoders/press' && method === 'POST') {
    const body: any = await _req.json().catch(() => ({}));
    const triggerRaw = body.trigger ?? body.context?.trigger;
    if (typeof triggerRaw !== 'string' || !(ENCODER_TRIGGERS as readonly string[]).includes(triggerRaw)) {
      return jsonResponse({ error: `trigger inválido: ${triggerRaw} (cw|ccw|push|touch|longTouch|swipe requerido)` }, 400);
    }
    const trigger = triggerRaw as (typeof ENCODER_TRIGGERS)[number];
    let pressType: string | undefined;
    if (trigger === 'push') {
      const rawPt = body.pressType ?? body.context?.pressType;
      pressType = typeof rawPt === 'string' && (ENCODER_PUSH_TYPES as readonly string[]).includes(rawPt) ? rawPt : 'short';
    }
    let encoder: any = null;
    if (body.encoderId) {
      encoder = db.getEncoder(String(body.encoderId));
      if (!encoder) return jsonResponse({ error: 'Encoder not found' }, 404);
    } else if (body.pageId && body.encoderIndex !== undefined) {
      if (!Number.isInteger(Number(body.encoderIndex)) || Number(body.encoderIndex) < 0) {
        return jsonResponse({ error: `encoderIndex inválido: ${body.encoderIndex}` }, 400);
      }
      encoder = db.getEncoderByIndex(String(body.pageId), Number(body.encoderIndex));
      if (!encoder) {
        return jsonResponse({ success: true, empty: true, trigger, ...(pressType ? { pressType } : {}), encoderIndex: Number(body.encoderIndex) });
      }
    } else {
      return jsonResponse({ error: 'encoderId o (pageId + encoderIndex) requeridos' }, 400);
    }
    let profileId: string | undefined = body.context?.profileId;
    if (!profileId) {
      try { profileId = db.getPage(encoder.page_id)?.profile_id ?? undefined; } catch { /* sin perfil */ }
    }
    const ticksRaw = Number(body.context?.ticks);
    // Tira táctil (item 233): position/from/to saneados (x/y finitos).
    const stripPosition = validPosition(body.context?.position ?? body.position);
    const stripFrom = validPosition(body.context?.from ?? body.from);
    const stripTo = validPosition(body.context?.to ?? body.to);
    const context: any = {
      ...(body.context ?? {}),
      encoderId: encoder.id,
      encoderIndex: encoder.encoder_index,
      pageId: encoder.page_id,
      ...(profileId ? { profileId } : {}),
      trigger,
      ...(pressType ? { pressType } : {}),
      ticks: Number.isFinite(ticksRaw) ? ticksRaw : (trigger === 'cw' ? 1 : trigger === 'ccw' ? -1 : 0),
      pressed: body.context?.pressed === true,
      ...(stripPosition ? { position: stripPosition } : {}),
      ...(stripFrom ? { from: stripFrom } : {}),
      ...(stripTo ? { to: stripTo } : {}),
      source: body.context?.source ?? 'api',
      timestamp: Date.now(),
    };
    const runner: any = services?.actionRunner;
    if (typeof runner?.executeEncoderFlow !== 'function') {
      return jsonResponse({ error: 'Action runner no disponible' }, 501);
    }
    const result = await runner.executeEncoderFlow(encoder, context);
    broadcastNavSideEffects(services, result, context);
    return jsonResponse({ ...result, trigger, ...(pressType ? { pressType } : {}), encoderIndex: encoder.encoder_index });
  }

  if (path === '/api/v1/encoders') {
    if (method === 'GET') {
      const pageId = url.searchParams.get('pageId');
      if (!pageId) {
        return jsonResponse({ error: 'pageId parameter required' }, 400);
      }
      if (!db.getPage(pageId)) {
        return jsonResponse({ error: 'Page not found' }, 404);
      }
      return jsonResponse(db.getEncodersByPage(pageId));
    }

    if (method === 'POST') {
      const body = await _req.json();
      if (!body?.page_id || typeof body.page_id !== 'string') {
        return jsonResponse({ error: 'page_id requerido' }, 400);
      }
      if (!Number.isInteger(body.encoder_index) || body.encoder_index < 0) {
        return jsonResponse({ error: `encoder_index inválido: ${body.encoder_index} (entero >= 0 requerido)` }, 400);
      }
      if (!db.getPage(body.page_id)) {
        return jsonResponse({ error: 'Page not found' }, 404);
      }
      // Upsert: 201 si nace la fila, 200 si sobrescribe (201/200 como el
      // resto de la API: POST crea, PUT/actualización devuelve 200).
      const byIndex = db.getEncoderByIndex(body.page_id, body.encoder_index);
      const byId = typeof body?.id === 'string' ? db.getEncoder(body.id) : null;
      const created = !byIndex && !byId;
      let encoder;
      try {
        encoder = db.upsertEncoder({
          id: typeof body?.id === 'string' && body.id.length >= 1 && body.id.length <= 64 ? body.id : undefined,
          page_id: body.page_id,
          encoder_index: body.encoder_index,
          data: body.data ?? {},
        });
      } catch (error) {
        return sendEncoderError(error, `El encoder ${body.encoder_index} ya está ocupado en esta página`);
      }
      services.wsManager.broadcast(
        'encoder.upserted',
        { encoderId: encoder.id, encoder, pageId: encoder.page_id, mutationId: (body as any)?.mutationId, timestamp: Date.now() },
      );
      return jsonResponse(encoder, created ? 201 : 200);
    }
  }

  if (path.startsWith('/api/v1/encoders/')) {
    const encoderId = path.split('/')[4];

    if (method === 'GET') {
      const encoder = db.getEncoder(encoderId);
      if (!encoder) {
        return jsonResponse({ error: 'Encoder not found' }, 404);
      }
      return jsonResponse(encoder);
    }

    if (method === 'PUT') {
      const body = await _req.json();
      let updated;
      try {
        updated = db.updateEncoderComplete(encoderId, {
          data: body.data,
          encoder_index: body.encoder_index,
        });
      } catch (error) {
        return sendEncoderError(error, `El encoder ${body.encoder_index} ya está ocupado en esta página`);
      }
      services.wsManager.broadcast(
        'encoder.updated',
        { encoderId, encoder: updated, pageId: updated.page_id, mutationId: (body as any)?.mutationId, timestamp: Date.now() },
      );
      return jsonResponse(updated);
    }

    if (method === 'DELETE') {
      const encoder = db.getEncoder(encoderId);
      if (!encoder) {
        return jsonResponse({ error: 'Encoder not found' }, 404);
      }
      const pageId = encoder.page_id;
      db.deleteEncoder(encoderId);
      const deleteBody = await _req.json().catch(() => ({}));
      services.wsManager.broadcast(
        'encoder.deleted',
        { encoderId, pageId, mutationId: (deleteBody as any)?.mutationId, timestamp: Date.now() },
      );
      return jsonResponse({ success: true });
    }
  }

  return null;
};
