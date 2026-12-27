/**
 * Routes for logs per press × action (`button_press_logs`).
 *
 * - GET /api/v1/buttons/:id/logs?limit=&offset=&success=&pressType=&deviceId=&since=&until=
 * - GET /api/v1/actions/logs?actionType=REQ&... (same filters; actionType required)
 * - GET /api/v1/press-logs?buttonId=&actionType=&deviceId=&... (combinable generic)
 * - DELETE /api/v1/buttons/:id/logs
 * - DELETE /api/v1/actions/logs?actionType=
 * - DELETE /api/v1/press-logs?buttonId=&actionType=&before=
 *
 * Deleted button → GET returns `{items: [], total: 0}` (not 404): the
 * history survives the button. All responses use `jsonResponse`
 * (CORS is added by the server's HTTP layer). They never expose `parameters`.
 */
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';
import { DatabaseService, type PressLogFilters } from '../db';

const BUTTON_LOGS_RE = /^\/api\/v1\/buttons\/([^/]+)\/logs$/;

function badRequest(message: string): Response {
  return jsonResponse({ error: message }, 400);
}

/** Query integer: null if absent/empty; NaN if non-numeric. */
function queryNumber(raw: string | null): number | null | undefined {
  if (raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Validates the shared limit/offset/since/until. Returns the filters or a
 * literal `{ error }` with the 400 message.
 */
function parseListQuery(url: URL): { filters: PressLogFilters } | { error: string } {
  const limitRaw = queryNumber(url.searchParams.get('limit'));
  if (limitRaw === null) return { error: 'limit debe ser numérico (máx. 500)' };
  const limit = limitRaw === undefined ? 50 : Math.floor(limitRaw);
  if (limit < 0 || limit > 500) return { error: 'limit debe estar entre 0 y 500' };

  const offsetRaw = queryNumber(url.searchParams.get('offset'));
  if (offsetRaw === null) return { error: 'offset debe ser numérico (>= 0)' };
  const offset = offsetRaw === undefined ? 0 : Math.floor(offsetRaw);
  if (offset < 0) return { error: 'offset debe ser numérico (>= 0)' };

  const since = queryNumber(url.searchParams.get('since'));
  if (since === null) return { error: 'since debe ser numérico (ms epoch)' };
  const until = queryNumber(url.searchParams.get('until'));
  if (until === null) return { error: 'until debe ser numérico (ms epoch)' };

  const filters: PressLogFilters = { limit, offset };
  const buttonId = url.searchParams.get('buttonId');
  if (buttonId !== null && buttonId !== '') filters.buttonId = buttonId;
  const actionType = url.searchParams.get('actionType');
  if (actionType !== null && actionType !== '') filters.actionType = actionType;
  const deviceId = url.searchParams.get('deviceId');
  if (deviceId !== null && deviceId !== '') filters.deviceId = deviceId;
  const pressType = url.searchParams.get('pressType');
  // Tolerant of legacy values (`press`/`click` → `short`): the dialog
  // used to send them and rows are already normalized on write.
  if (pressType !== null && pressType !== '') filters.pressType = DatabaseService.normalizePressType(pressType);
  const successRaw = url.searchParams.get('success');
  if (successRaw === 'true' || successRaw === '1') filters.success = true;
  else if (successRaw === 'false' || successRaw === '0') filters.success = false;
  if (since !== undefined) filters.since = since;
  if (until !== undefined) filters.until = until;
  return { filters };
}

function toListResponse(result: { items: unknown[]; total: number }, filters: PressLogFilters): Response {
  return jsonResponse({
    items: result.items,
    total: result.total,
    limit: filters.limit ?? 50,
    offset: filters.offset ?? 0,
  });
}

export const handlePressLogs: ApiHandler = async (_req, { url, method, path, db }) => {
  // ---- /api/v1/buttons/:id/logs ----
  const buttonMatch = path.match(BUTTON_LOGS_RE);
  if (buttonMatch) {
    const buttonId = decodeURIComponent(buttonMatch[1]);
    if (method === 'GET') {
      const parsed = parseListQuery(url);
      if ('error' in parsed) return badRequest(parsed.error);
      // No 404 even if the button no longer exists: the history survives.
      return toListResponse(db.listPressLogs({ ...parsed.filters, buttonId }), parsed.filters);
    }
    if (method === 'DELETE') {
      return jsonResponse({ deleted: db.clearPressLogs({ buttonId }) });
    }
    return null;
  }

  // ---- /api/v1/actions/logs ----
  if (path === '/api/v1/actions/logs') {
    const actionType = url.searchParams.get('actionType');
    if (!actionType) return badRequest('actionType requerido');
    if (method === 'GET') {
      const parsed = parseListQuery(url);
      if ('error' in parsed) return badRequest(parsed.error);
      return toListResponse(db.listPressLogs({ ...parsed.filters, actionType }), parsed.filters);
    }
    if (method === 'DELETE') {
      return jsonResponse({ deleted: db.clearPressLogs({ actionType }) });
    }
    return null;
  }

  // ---- /api/v1/press-logs (generic) ----
  if (path === '/api/v1/press-logs') {
    // POST /api/v1/press-logs (client beacon): `local.*` actions
    // run on the client (they never reach the daemon) but are also
    // key activity: the front-end reports them here best-effort after
    // running them so Logs has no gaps. Only
    // type/result/timestamps: never `parameters` (secrets).
    if (method === 'POST') {
      let body: any = null;
      try {
        body = await _req.json();
      } catch {
        return badRequest('cuerpo JSON inválido');
      }
      const buttonId = typeof body?.buttonId === 'string' && body.buttonId ? body.buttonId : null;
      const actionType = typeof body?.actionType === 'string' && body.actionType ? body.actionType : null;
      if (!buttonId) return badRequest('buttonId requerido');
      if (!actionType) return badRequest('actionType requerido');
      const success = body?.success === false ? false : true;
      const err = typeof body?.error === 'string' ? body.error.slice(0, 500) : null;
      const deviceId = body?.deviceId === null || body?.deviceId === undefined ? null : String(body.deviceId);
      try {
        db.addPressLog({
          buttonId,
          pageId: typeof body?.pageId === 'string' ? body.pageId : null,
          profileId: typeof body?.profileId === 'string' ? body.profileId : null,
          position: Number.isInteger(body?.position) ? body.position : null,
          pressType: DatabaseService.normalizePressType(body?.pressType),
          deviceId,
          deviceName: typeof body?.deviceName === 'string' ? body.deviceName : null,
          source: typeof body?.source === 'string' ? body.source : 'web',
          actionType,
          actionIndex: Number.isInteger(body?.actionIndex) ? body.actionIndex : 0,
          actionId: typeof body?.actionId === 'string' ? body.actionId : null,
          runId: null,
          success,
          error: success ? null : err,
          durationMs: Number.isFinite(body?.durationMs) ? Math.max(0, Math.floor(body.durationMs)) : null,
        });
      } catch (e) {
        return badRequest(e instanceof Error ? e.message : String(e));
      }
      return jsonResponse({ ok: true });
    }
    if (method === 'GET') {
      const parsed = parseListQuery(url);
      if ('error' in parsed) return badRequest(parsed.error);
      return toListResponse(db.listPressLogs(parsed.filters), parsed.filters);
    }
    if (method === 'DELETE') {
      const before = queryNumber(url.searchParams.get('before'));
      if (before === null) return badRequest('before debe ser numérico (ms epoch)');
      const buttonId = url.searchParams.get('buttonId');
      const actionType = url.searchParams.get('actionType');
      return jsonResponse({
        deleted: db.clearPressLogs({
          ...(buttonId ? { buttonId } : {}),
          ...(actionType ? { actionType } : {}),
          ...(before !== undefined ? { before } : {}),
        }),
      });
    }
    return null;
  }

  return null;
};
