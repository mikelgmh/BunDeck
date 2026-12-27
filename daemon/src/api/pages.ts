/** Routes `/api/v1/pages*` — page CRUD. */
import { v4 as uuidv4 } from 'uuid';
import { jsonResponse, dataTooLarge, MAX_PAGE_PROFILE_DATA_BYTES } from './http-helpers';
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

  // Composite endpoint (Phase C+D): avoids N serial calls in loadProfile.
  // GET /api/v1/pages/:id/context → { page, buttons, assignments, pageVersion }
  // Additive only: it does not alter existing routes. It must be evaluated BEFORE
  // the generic /api/v1/pages/:id.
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
    } catch { /* best-effort */ }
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

      try {
        db.updatePage(pageId, body);
        const updatedPage = db.getPage(pageId);
        services.wsManager.broadcast('page.updated', { pageId, page: updatedPage }, 'pages');
        // Refresh the HW only if it shows this page (editing another page in
        // the editor must not move the physical deck).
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
