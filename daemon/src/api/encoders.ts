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
 * JSON). Sin ejecución ni pintado: eso es Fase 2/3.
 */
import { jsonResponse, isUniqueConstraintError } from './http-helpers';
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

export const handleEncoders: ApiHandler = async (_req, { url, method, path, db, services }) => {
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
