/**
 * Routes `/api/v1/buttons*` — CRUD + atomic reorder.
 * NOTICE: `/api/v1/buttons/reorder` must be evaluated BEFORE `/api/v1/buttons/:id`.
 */
import { v4 as uuidv4 } from 'uuid';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';
import { jsonResponse } from './http-helpers';
import { isUniqueConstraintError } from './http-helpers';
import type { ApiHandler } from './types';

export const handleButtons: ApiHandler = async (_req, { url, method, path, db, services }) => {
  if (path === '/api/v1/buttons') {
    if (method === 'GET') {
      const pageId = url.searchParams.get('pageId');
      if (!pageId) {
        return jsonResponse({ error: 'pageId parameter required' }, 400);
      }

      const buttons = db.getButtonsByPage(pageId);
      return jsonResponse(buttons);
    }

    if (method === 'POST') {
      const body = await _req.json();
      const hasGeometry =
        body.x !== undefined || body.y !== undefined ||
        body.w !== undefined || body.h !== undefined ||
        body.widget_type !== undefined || body.kind !== undefined;
      // GridStack geometry: create as a widget (x/y/w/h) keeping the legacy position.
      if (hasGeometry) {
        try {
          // Explicit id passthrough for undo restore (keeps button identity).
          let widgetId = uuidv4();
          if (typeof body?.id === 'string' && body.id.length >= 1 && body.id.length <= 64) {
            try {
              if (!db.getButton(body.id)) widgetId = body.id;
            } catch { /* best-effort: keep the fresh id */ }
          }
          const created = db.createButtonWidget({
            id: widgetId,
            page_id: body.page_id,
            position: body.position,
            kind: body.widget_type ?? body.kind ?? 'action_button',
            x: body.x ?? null,
            y: body.y ?? null,
            w: body.w ?? 1,
            h: body.h ?? 1,
            parent_widget_id: body.parent_widget_id ?? null,
            data: body.data || {},
          });
          services.wsManager.broadcast('button.created', { buttonId: created.id, button: created, pageId: created.page_id, mutationId: (body as any)?.mutationId, timestamp: Date.now() }, 'buttons');
          // load/timer/var rules off the critical path (see scheduleResyncButtonAutomations).
          try { (services.actionRunner as any)?.scheduleResyncButtonAutomations?.(); } catch { /* noop */ }
          if (streamDeckDriver.isConnected()) {
            streamDeckDriver.scheduleRefreshIfVisible(created.page_id);
          }
          return jsonResponse(created, 201);
        } catch (error) {
          if (isUniqueConstraintError(error)) {
            return jsonResponse({ error: `La posición ${body.position} ya está ocupada en esta página` }, 409);
          }
          return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 400);
        }
      }
      const button = {
        id: uuidv4(),
        page_id: body.page_id,
        position: body.position,
        data: body.data || {},
      };
      // Explicit id passthrough for undo restore (keeps button identity).
      if (typeof body?.id === 'string' && body.id.length >= 1 && body.id.length <= 64) {
        try {
          if (!db.getButton(body.id)) button.id = body.id;
        } catch { /* best-effort: keep the fresh id */ }
      }

      try {
        db.createButton(button);
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          return jsonResponse({ error: `La posición ${body.position} ya está ocupada en esta página` }, 409);
        }
        throw error;
      }
      services.wsManager.broadcast('button.created', { buttonId: button.id, button, pageId: button.page_id, mutationId: (body as any)?.mutationId, timestamp: Date.now() }, 'buttons');

      // The key's load/timer/var rules work with the UI closed:
      // re-sync automations off the critical path (best-effort, non-blocking).
      try { (services.actionRunner as any)?.scheduleResyncButtonAutomations?.(); } catch { /* noop */ }

      // Deferred repaint (does not block the response): emptying/creating
      // replied after a full repaint and looked "stuck".
      if (streamDeckDriver.isConnected()) {
        streamDeckDriver.scheduleRefreshIfVisible(button.page_id);
      }

      return jsonResponse(button, 201);
    }
  }

  // Atomic button reorder (drag & drop): a single DB transaction,
  // a single broadcast and a single StreamDeck repaint. Avoids duplicate positions
  // from partial failures of N individual PUTs.
  if (path === '/api/v1/buttons/reorder') {
    if (method === 'POST') {
      try {
        const raw = (await _req.json()) as any;
        const { page_id, order } = raw ?? {};
        if (!page_id || !Array.isArray(order)) {
          return jsonResponse({ error: 'page_id y order (array) requeridos' }, 400);
        }

        const updated = db.reorderButtons(page_id, order);
        // Monotonic pageVersion issued by the server so the frontend
        // discards stale responses with no client timestamp:
        // it only accepts them if pageVersion advances. Additive field; the contract
        // {success, buttons} does not change.
        const pageVersion = Date.now();
        services.wsManager.broadcastButtonsReordered(page_id, updated, (raw as any)?.mutationId, pageVersion);
        // Off the critical path (see scheduleResyncButtonAutomations).
        try { (services.actionRunner as any)?.scheduleResyncButtonAutomations?.(); } catch { /* noop */ }

        // Deferred, coalesced repaint (does not block the response).
        if (streamDeckDriver.isConnected()) {
          streamDeckDriver.scheduleRefreshIfVisible(page_id);
        }

        return jsonResponse({ success: true, buttons: updated, pageVersion, mutationId: (raw as any)?.mutationId ?? null });
      } catch (error) {
        if (error instanceof Error && /no encontrado|no pertenece|duplicada|inválido|vacío/.test(error.message)) {
          return jsonResponse({ error: error.message }, 400);
        }
        if (isUniqueConstraintError(error)) {
          return jsonResponse({ error: 'Conflicto de posiciones: recarga los botones e inténtalo de nuevo' }, 409);
        }
        throw error;
      }
    }
  }

  if (path.startsWith('/api/v1/buttons/')) {
    const buttonId = path.split('/')[4];

    if (method === 'GET') {
      const button = db.getButton(buttonId);
      if (!button) {
        return jsonResponse({ error: 'Button not found' }, 404);
      }
      return jsonResponse(button);
    }

    if (method === 'PUT') {
      const body = await _req.json();
      const hasGeometry =
        body.x !== undefined || body.y !== undefined ||
        body.w !== undefined || body.h !== undefined ||
        body.widget_type !== undefined || body.kind !== undefined ||
        body.parent_widget_id !== undefined;

      try {
        // GridStack geometry: update x/y/w/h/type without touching data if absent.
        if (hasGeometry) {
          db.updateButtonWidget(buttonId, {
            kind: body.widget_type ?? body.kind,
            x: body.x ?? undefined,
            y: body.y ?? undefined,
            w: body.w ?? undefined,
            h: body.h ?? undefined,
            parent_widget_id: body.parent_widget_id,
            data: body.data,
            position: body.position,
            page_id: body.page_id,
          });
        } else if (body.position !== undefined) {
          db.updateButtonComplete(buttonId, {
            data: body.data,
            position: body.position,
          });
        } else {
          db.updateButton(buttonId, body.data);
        }
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          return jsonResponse({ error: `La posición ${body.position} ya está ocupada en esta página` }, 409);
        }
        // Unknown IDs (e.g. duplicate GridStack nodes with suffix
        // `_1`, late echoes after deletion): 404, not 500. The generic 500
        // hides the problem and breaks the editing flow in free mode.
        if (error instanceof Error && /no encontrado/i.test(error.message)) {
          return jsonResponse({ error: error.message }, 404);
        }
        // Invalid geometry/payload (w=99, x=-1, empty ids…): 400, not 500.
        if (error instanceof Error && /inv[aá]lid|requerido/i.test(error.message)) {
          return jsonResponse({ error: error.message }, 400);
        }
        throw error;
      }

      const updatedButton = db.getButton(buttonId);
      if (!updatedButton) {
        return jsonResponse({ error: `Botón no encontrado: ${buttonId}` }, 404);
      }
      services.wsManager.broadcastButtonUpdate(buttonId, updatedButton, (body as any)?.mutationId);

      // Off the critical path (see scheduleResyncButtonAutomations).
      try { (services.actionRunner as any)?.scheduleResyncButtonAutomations?.(); } catch { /* noop */ }

      // Deferred repaint (does not block the response).
      if (streamDeckDriver.isConnected() && updatedButton) {
        streamDeckDriver.scheduleRefreshIfVisible(updatedButton.page_id);
      }

      return jsonResponse(updatedButton);
    }

    if (method === 'DELETE') {
      const button = db.getButton(buttonId);
      if (!button) {
        return jsonResponse({ error: 'Button not found' }, 404);
      }

      const pageId = button.page_id;
      db.deleteButton(buttonId);
      const deleteBody = await _req.json().catch(() => ({}));
      services.wsManager.broadcastButtonDeleted(buttonId, (deleteBody as any)?.mutationId, pageId);

      // Off the critical path (see scheduleResyncButtonAutomations).
      try { (services.actionRunner as any)?.scheduleResyncButtonAutomations?.(); } catch { /* noop */ }

      // Deferred repaint (does not block the response): emptying replied
      // after the full repaint and the UI looked frozen.
      if (streamDeckDriver.isConnected()) {
        streamDeckDriver.scheduleRefreshIfVisible(pageId);
      }

      return jsonResponse({ success: true });
    }
  }

  return null;
};
