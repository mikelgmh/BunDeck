/**
 * MCP routes: the daemon IS the MCP server (Streamable HTTP + JSON).
 * `POST /api/v1/mcp` requires `Authorization: Bearer <token from Settings → MCP>`.
 */
import { handleMcpBody } from '../mcp/server';
import {
  listMcpTokens,
  createMcpToken,
  updateMcpToken,
  revokeMcpToken,
  verifyMcpToken,
  bearerFromHeaders,
} from '../mcp/tokens';
import { MCP_SCOPES } from '../mcp/scopes';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';

export const handleMcp: ApiHandler = async (_req, { method, path, db, services }) => {
  if (path === '/api/v1/mcp') {
    if (method === 'GET') {
      return jsonResponse({
        name: 'bundeck',
        protocol: 'mcp-streamable-http-json',
        endpoint: '/api/v1/mcp',
        auth: 'Bearer (token de Ajustes → MCP)',
        howto:
          'Crea un token en Ajustes → MCP (marca sus permisos) y conéctalo desde tu cliente MCP. Control total: perfiles, páginas, botones, acciones, plugins, ajustes y logs.',
      });
    }
    if (method === 'POST') {
      const secret = bearerFromHeaders(_req);
      const token = verifyMcpToken(db, secret);
      if (!token) {
        return jsonResponse({ error: 'No autorizado: usa Authorization: Bearer <token MCP>' }, 401);
      }
      try {
        const body = await _req.json();
        const { status, payload } = await handleMcpBody(body, {
          pluginLoader: services.pluginLoader,
          actionRunner: services.actionRunner,
          db,
          auth: { tokenId: token.id, tokenName: token.name, scopes: token.scopes },
          ws: services.wsManager,
          repaint: (pageId: string) => {
            if (streamDeckDriver.isConnected()) {
              // Like the REST routes: only refresh if the HW already shows that
              // page. An unconditional repaint (scheduleUpdateFromPage)
              // HIJACKED the physical deck's session: editing via MCP a
              // page of another size (e.g. XL 8×4) painted it on a 5×3 HW and
              // left the session pinned to it.
              streamDeckDriver.scheduleRefreshIfVisible(pageId);
            }
          },
        });
        if (status === 202) return new Response(null, { status: 202 });
        return jsonResponse(payload, status);
      } catch (e) {
        return jsonResponse(
          { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
          400
        );
      }
    }
  }

  // Catalog of checkable permissions when creating/editing an MCP token (no auth: public metadata).
  if (path === '/api/v1/mcp/scopes') {
    if (method === 'GET') {
      return jsonResponse({ scopes: MCP_SCOPES });
    }
  }

  if (path === '/api/v1/mcp/tokens') {
    if (method === 'GET') {
      return jsonResponse({ tokens: listMcpTokens(db) });
    }
    if (method === 'POST') {
      const body = await _req.json().catch(() => ({}));
      try {
        const { record, secret } = createMcpToken(db, body?.name ?? '', body?.scopes);
        return jsonResponse({ token: record, secret, warning: 'Guárdalo: el secreto no se vuelve a mostrar' }, 201);
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
  }

  if (path.startsWith('/api/v1/mcp/tokens/')) {
    const tokenId = decodeURIComponent(path.split('/')[5] ?? '');
    if (method === 'PUT') {
      const body = await _req.json().catch(() => ({}));
      try {
        const record = updateMcpToken(db, tokenId, { name: body?.name, scopes: body?.scopes });
        if (!record) return jsonResponse({ error: 'Token not found' }, 404);
        return jsonResponse({ success: true, token: record });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
    if (method === 'DELETE') {
      const ok = revokeMcpToken(db, tokenId);
      if (!ok) return jsonResponse({ error: 'Token not found' }, 404);
      return jsonResponse({ success: true });
    }
  }

  return null;
};
