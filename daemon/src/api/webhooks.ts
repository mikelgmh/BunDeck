/**
 * Routes `/api/v1/webhooks/*` — LAN webhooks (smart home and similar).
 *
 * Concept: HTTP endpoints that live ONLY on the local network and, on receiving a
 * request, run a list of actions via the existing ActionRunner
 * (e.g. switching profile from Home Assistant).
 *
 * Security model (documented):
 * - Each webhook has a random 256-bit token (hex, 64 chars) that is
 *   part of the URL: `POST /api/v1/webhooks/<token>`. No IDs are
 *   predictable: the token IS the credential (capability URL).
 * - LAN ONLY: if the request arrives via tunnel/relay
 *   (`getLanContext(req)?.via === 'tunnel'`), ALL routes in this
 *   module (management AND triggering) respond 403 `WEBHOOK_RELAY_FORBIDDEN`.
 *   Defense in depth: `remote/tunnel.ts` (`isAllowedTunnelPath`) and
 *   `remote/rtc.ts` also deny these routes before they get here.
 * - Management (CRUD/regenerate/test) is only reachable via the local UI or
 *   the local API (the general LAN guard already requires LAN invite/session for
 *   non-loopback; here the relay veto is reinforced).
 * - The token is NEVER logged (neither in `logs` nor in broadcasts: it only travels in
 *   management responses, which only exist locally).
 * - Best-effort in-memory rate-limit: 60 triggers/min per token
 *   (LAN anti-spam; not an anti-DDoS defense, it only avoids accidental
 *   loops in a home-automation system). 429 if exceeded.
 */
import { v4 as uuidv4 } from 'uuid';
import { jsonResponse } from './http-helpers';
import { getLanContext } from '../http/lan-guard';
import { RateLimiter } from '../http/rate-limit';
import type { ApiHandler } from './types';

export const WEBHOOK_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** 256-bit tokens in hex (64 chars); 48–128 accepted for slack. */
export const WEBHOOK_TOKEN_RE = /^[0-9a-f]{48,128}$/i;

/** Maximum actions per webhook (same as execute-many). */
export const WEBHOOK_MAX_ACTIONS = 32;

/** Triggers per minute and per token (in-memory sliding window). */
export const WEBHOOK_TRIGGER_LIMIT = 60;

const triggerLimiter = new RateLimiter(WEBHOOK_TRIGGER_LIMIT, 60_000);

/** Tests only: resets the trigger limiter. */
export function __resetWebhookLimiterForTests(): void {
  triggerLimiter.clear();
}

function randomToken(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { randomBytes } = require('node:crypto');
  return randomBytes(32).toString('hex');
}

function relayBlocked(): ReturnType<typeof jsonResponse> {
  return jsonResponse(
    { error: 'Webhooks solo disponibles en red local (túnel/relay rechazado)', code: 'WEBHOOK_RELAY_FORBIDDEN' },
    403,
  );
}

function validateActions(actions: unknown): { ok: true; actions: any[] } | { ok: false; error: string } {
  if (actions === undefined) return { ok: true, actions: [] };
  if (!Array.isArray(actions)) return { ok: false, error: 'actions debe ser un array' };
  if (actions.length > WEBHOOK_MAX_ACTIONS) {
    return { ok: false, error: `demasiadas acciones (máx ${WEBHOOK_MAX_ACTIONS})` };
  }
  for (const a of actions) {
    if (!a || typeof a !== 'object' || typeof (a as any).type !== 'string' || !(a as any).type) {
      return { ok: false, error: 'cada acción necesita type (string no vacío)' };
    }
  }
  return { ok: true, actions: actions as any[] };
}

function validateMethod(method: unknown): { ok: true; method: string } | { ok: false; error: string } {
  if (method === undefined) return { ok: true, method: 'POST' };
  const m = String(method).toUpperCase();
  if (!(WEBHOOK_METHODS as readonly string[]).includes(m)) {
    return { ok: false, error: `method inválido (usa ${WEBHOOK_METHODS.join('|')})` };
  }
  return { ok: true, method: m };
}

/** Runs the action list and returns the summary (without tokens). */
async function runWebhookActions(services: any, webhook: any): Promise<{ executed: number; failed: number; results: any[] }> {
  const results: any[] = [];
  let executed = 0;
  let failed = 0;
  const actions: any[] = Array.isArray(webhook.actions) ? webhook.actions : [];
  for (const action of actions) {
    try {
      const r = await services.actionRunner?.executeAction?.(action, {
        source: 'webhook',
        webhookId: webhook.id,
        timestamp: Date.now(),
      });
      results.push({ type: action?.type ?? 'unknown', success: r?.success !== false });
      if (r?.success !== false) executed++;
      else failed++;
    } catch (e) {
      results.push({ type: action?.type ?? 'unknown', success: false, error: e instanceof Error ? e.message : String(e) });
      failed++;
    }
  }
  return { executed, failed, results };
}

export const handleWebhooks: ApiHandler = async (req, { method, path, db, services }) => {
  // Relay/tunnel veto: webhooks live ONLY on LAN (see header).
  // In direct tests without LAN context the veto does not apply (local).
  if (path === '/api/v1/webhooks' || path.startsWith('/api/v1/webhooks/')) {
    if (getLanContext(req)?.via === 'tunnel') return relayBlocked();
  } else {
    return null;
  }

  // ---- Management: list and creation ----
  if (path === '/api/v1/webhooks' && method === 'GET') {
    return jsonResponse(db.listWebhooks());
  }
  if (path === '/api/v1/webhooks' && method === 'POST') {
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const name = String(body?.name ?? '').trim();
    if (!name) return jsonResponse({ error: 'name requerido' }, 400);
    const m = validateMethod(body?.method);
    if (!m.ok) return jsonResponse({ error: (m as any).error }, 400);
    const a = validateActions(body?.actions);
    if (!a.ok) return jsonResponse({ error: (a as any).error }, 400);
    try {
      const created = db.createWebhook({
        id: uuidv4(),
        name: name.slice(0, 120),
        token: randomToken(),
        method: (m as any).method,
        enabled: body?.enabled === false ? 0 : 1,
        actions: (a as any).actions,
      });
      try { services.wsManager?.broadcast?.('webhook.created', { id: created.id, name: created.name, ts: Date.now() }, 'webhooks'); } catch { /* noop */ }
      return jsonResponse(created, 201);
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  }

  const base = '/api/v1/webhooks/';
  const seg = decodeURIComponent(path.slice(base.length));

  // ---- Management sub-actions (before token triggering) ----
  const regenMatch = seg.match(/^([^/]+)\/regenerate$/);
  if (regenMatch && method === 'POST') {
    const id = regenMatch[1];
    if (WEBHOOK_TOKEN_RE.test(id)) return jsonResponse({ error: 'Webhook no encontrado' }, 404);
    try {
      const next = db.regenerateWebhookToken(id, randomToken());
      try { services.wsManager?.broadcast?.('webhook.updated', { id: next.id, name: next.name, ts: Date.now() }, 'webhooks'); } catch { /* noop */ }
      return jsonResponse(next);
    } catch {
      return jsonResponse({ error: 'Webhook no encontrado' }, 404);
    }
  }
  const testMatch = seg.match(/^([^/]+)\/test$/);
  if (testMatch && method === 'POST') {
    const id = testMatch[1];
    if (WEBHOOK_TOKEN_RE.test(id)) return jsonResponse({ error: 'Webhook no encontrado' }, 404);
    const webhook = db.getWebhook(id);
    if (!webhook) return jsonResponse({ error: 'Webhook no encontrado' }, 404);
    // Local manual test: triggers even if disabled (explicit
    // user gesture; on/off only governs the HTTP endpoint).
    const summary = await runWebhookActions(services, webhook);
    try { db.recordWebhookTrigger(id); } catch { /* noop */ }
    try {
      services.wsManager?.broadcast?.(
        'webhook.triggered',
        { id: webhook.id, name: webhook.name, via: 'test', executed: summary.executed, failed: summary.failed, ts: Date.now() },
        'webhooks',
      );
    } catch { /* noop */ }
    return jsonResponse({ ok: true, id: webhook.id, ...summary });
  }

  // ---- Management by id (only if it does NOT look like a token) ----
  if (!WEBHOOK_TOKEN_RE.test(seg) && !seg.includes('/')) {
    const id = seg;
    if (method === 'GET') {
      const w = db.getWebhook(id);
      if (!w) return jsonResponse({ error: 'Webhook no encontrado' }, 404);
      return jsonResponse(w);
    }
    if (method === 'PUT') {
      let body: any = {};
      try { body = await req.json(); } catch { body = {}; }
      const patch: { name?: string; method?: string; enabled?: number; actions?: any[] } = {};
      if (body?.name !== undefined) {
        const name = String(body.name).trim();
        if (!name) return jsonResponse({ error: 'name inválido' }, 400);
        patch.name = name.slice(0, 120);
      }
      if (body?.method !== undefined) {
        const m = validateMethod(body.method);
        if (!m.ok) return jsonResponse({ error: (m as any).error }, 400);
        patch.method = (m as any).method;
      }
      if (body?.enabled !== undefined) patch.enabled = body.enabled ? 1 : 0;
      if (body?.actions !== undefined) {
        const a = validateActions(body.actions);
        if (!a.ok) return jsonResponse({ error: (a as any).error }, 400);
        patch.actions = (a as any).actions;
      }
      try {
        const updated = db.updateWebhook(id, patch);
        try { services.wsManager?.broadcast?.('webhook.updated', { id: updated.id, name: updated.name, ts: Date.now() }, 'webhooks'); } catch { /* noop */ }
        return jsonResponse(updated);
      } catch {
        return jsonResponse({ error: 'Webhook no encontrado' }, 404);
      }
    }
    if (method === 'DELETE') {
      const w = db.getWebhook(id);
      if (!w) return jsonResponse({ error: 'Webhook no encontrado' }, 404);
      db.deleteWebhook(id);
      try { services.wsManager?.broadcast?.('webhook.deleted', { id, ts: Date.now() }, 'webhooks'); } catch { /* noop */ }
      return jsonResponse({ ok: true, deleted: id });
    }
    return null;
  }

  // ---- Token trigger: (GET|POST|PUT|PATCH|DELETE) /api/v1/webhooks/<token> ----
  // No subpaths: only the bare token (tokens never contain `/`).
  if (seg.includes('/')) return jsonResponse({ error: 'Webhook no encontrado' }, 404);
  const token = seg;
  const webhook = db.getWebhookByToken(token);
  // Disabled or nonexistent: indistinguishable 404 (do not leak existence).
  if (!webhook || webhook.enabled !== 1) {
    return jsonResponse({ error: 'Webhook no encontrado' }, 404);
  }
  if (webhook.method !== method.toUpperCase()) {
    return jsonResponse({ error: `usa ${webhook.method}`, code: 'WEBHOOK_METHOD_MISMATCH' }, 405);
  }
  if (!triggerLimiter.allow(`webhook:${webhook.id}`)) {
    return jsonResponse({ error: 'Demasiadas peticiones: espera un momento.', code: 'WEBHOOK_RATE_LIMITED' }, 429);
  }
  const summary = await runWebhookActions(services, webhook);
  try { db.recordWebhookTrigger(webhook.id); } catch { /* noop */ }
  try {
    db.addLog?.({
      level: summary.failed > 0 ? 'error' : 'info',
      message: `Webhook "${webhook.name}": ${summary.executed}/${summary.executed + summary.failed} acciones ok`,
      meta: { webhookId: webhook.id, executed: summary.executed, failed: summary.failed },
      ts: Date.now(),
    });
  } catch { /* best-effort */ }
  try {
    services.wsManager?.broadcast?.(
      'webhook.triggered',
      { id: webhook.id, name: webhook.name, executed: summary.executed, failed: summary.failed, ts: Date.now() },
      'webhooks',
    );
  } catch { /* noop */ }
  return jsonResponse({ ok: true, id: webhook.id, ...summary });
};
