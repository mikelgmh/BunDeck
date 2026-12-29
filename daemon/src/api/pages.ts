/** Rutas `/api/v1/pages*` — CRUD de páginas. */
import { v4 as uuidv4 } from 'uuid';
import { jsonResponse, dataTooLarge, MAX_PAGE_PROFILE_DATA_BYTES } from './http-helpers';
import { validatePageLayouts, hasPageLayouts, cellsPageFitError } from '../page-layouts';
import { parseLayoutMode, resolvePageSize } from '../devices';
import type { ApiHandler } from './types';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';

export const handlePages: ApiHandler = async (_req, { url, method, path, db, services }) => {
  if (path === '/api/v1/pages') {
    if (method === 'GET') {
      const profileId = url.searchParams.get('profileId');
      if (!profileId) {
        return jsonResponse({ error: 'profileId parameter required' }, 400);
      }

      const pages = db.getPagesByProfile(profileId);
      return jsonResponse(pages);
    }

    if (method === 'POST') {
      const body = await _req.json();
      if (dataTooLarge(body.data)) {
        return jsonResponse(
          { error: `page data exceeds ${MAX_PAGE_PROFILE_DATA_BYTES} bytes (possible corrupted payload)` },
          413
        );
      }
      // Una página recién creada aún no tiene widgets: layouts solo se
      // escriben después, vía PUT sobre la página existente (ver abajo).
      if (hasPageLayouts(body.data)) {
        return jsonResponse(
          { error: 'invalid page layouts: layouts can only be set on an existing page (PUT /pages/:id)' },
          400,
        );
      }
      const page = {
        id: uuidv4(),
        profile_id: body.profile_id,
        name: body.name,
        order_idx: body.order_idx || 0,
        is_folder: body.is_folder || 0,
        parent_id: body.parent_id ?? null,
        grid_cols: body.grid_cols ?? null,
        grid_rows: body.grid_rows ?? null,
        data: body.data || {},
      };
      // Explicit id passthrough for undo restore (re-POST of a deleted
      // locked screen keeps its id so bindings survive the round-trip).
      // Falls back to a fresh id when in use.
      if (typeof body?.id === 'string' && body.id.length >= 1 && body.id.length <= 64) {
        try {
          if (!db.getPage(body.id)) page.id = body.id;
        } catch { /* best-effort: keep the fresh id */ }
      }

      try {
        db.createPage(page);
        services.wsManager.broadcastPageCreated(page.id, page);

        return jsonResponse(page, 201);
      } catch (error) {
        if (error instanceof Error && error.message.includes('already exists')) {
          return jsonResponse({ error: error.message }, 409);
        }
        throw error;
      }
    }
  }

  // Endpoint compuesto (Fase C+D): evita N llamadas serie en loadProfile.
  // GET /api/v1/pages/:id/context → { page, buttons, assignments, pageVersion }
  // Solo aditivo: no altera las rutas existentes. Debe evaluarse ANTES que
  // el genérico /api/v1/pages/:id.
  const contextMatch = path.match(/^\/api\/v1\/pages\/([^/]+)\/context$/);
  if (contextMatch && method === 'GET') {
    const pageId = contextMatch[1];
    const page = db.getPage(pageId);
    if (!page) {
      return jsonResponse({ error: 'Page not found' }, 404);
    }
    const buttons = db.getButtonsByPage(pageId);
    let assignments: Record<string, string> = {};
    try {
      assignments = db.getAssignments(page.profile_id);
    } catch { /* mejor esfuerzo */ }
    return jsonResponse({ page, buttons, assignments, pageVersion: Date.now() });
  }

  if (path.startsWith('/api/v1/pages/')) {
    const pageId = path.split('/')[4];

    if (method === 'GET') {
      const page = db.getPage(pageId);
      if (!page) {
        return jsonResponse({ error: 'Page not found' }, 404);
      }
      return jsonResponse(page);
    }

    if (method === 'PUT') {
      const body = await _req.json();
      if (dataTooLarge(body.data)) {
        return jsonResponse(
          { error: `page data exceeds ${MAX_PAGE_PROFILE_DATA_BYTES} bytes (possible corrupted payload)` },
          413
        );
      }
      const page = db.getPage(pageId);
      if (!page) {
        return jsonResponse({ error: 'Page not found' }, 404);
      }

      // Celdas: reducir cols/rows por debajo de widgets existentes se
      // rechaza (sin mover widgets por sorpresa). El modo resultante manda:
      // el del body si viene data; si no, el actual de la página.
      const resultingData = body.data !== undefined ? body.data : page.data;
      if (parseLayoutMode(resultingData) === 'cells'
        && (body.grid_cols !== undefined || body.grid_rows !== undefined)) {
        let profileData: any;
        try { profileData = db.getProfile(page.profile_id)?.data; } catch { /* defecto */ }
        const { cols, rows } = resolvePageSize(
          { grid_cols: body.grid_cols ?? page.grid_cols, grid_rows: body.grid_rows ?? page.grid_rows } as any,
          profileData,
        );
        const fitError = cellsPageFitError(db.getButtonsByPage(pageId), cols, rows);
        if (fitError) {
          return jsonResponse({ error: fitError }, 400);
        }
      }

      // Layouts por dispositivo (libre y celdas): se validan contra los
      // widgets que la página tiene ahora en BD. Sin layouts, intacto.
      if (body.data !== undefined && hasPageLayouts(body.data)) {
        const widgetIds = new Set(db.getButtonsByPage(pageId).map((b: any) => String(b.id)));
        const layoutsError = validatePageLayouts(body.data, widgetIds);
        if (layoutsError) {
          return jsonResponse({ error: layoutsError }, 400);
        }
      }

      try {
        db.updatePage(pageId, body);
        const updatedPage = db.getPage(pageId);
        services.wsManager.broadcast('page.updated', { pageId, page: updatedPage }, 'pages');
        // Refrescar el HW solo si muestra esta página (editar otra página en
        // el editor no debe mover el deck físico).
        if (body.data !== undefined || body.grid_cols !== undefined || body.grid_rows !== undefined) {
          try {
            if (streamDeckDriver.isConnected()) streamDeckDriver.scheduleRefreshIfVisible(pageId);
          } catch { /* noop */ }
        }
        return jsonResponse(updatedPage);
      } catch (error) {
        if (error instanceof Error && error.message.includes('already exists')) {
          return jsonResponse({ error: error.message }, 409);
        }
        throw error;
      }
    }

    if (method === 'DELETE') {
      const page = db.getPage(pageId);
      if (!page) {
        return jsonResponse({ error: 'Page not found' }, 404);
      }

      db.deletePage(pageId);
      services.wsManager.broadcastPageDeleted(pageId);
      return jsonResponse({ success: true });
    }
  }

  return null;
};
