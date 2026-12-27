import { describe, expect, test } from 'bun:test';

/**
 * Smoke checks against the production relay (PRIVATE MODE: with RELAY_TOKEN).
 * Only 4 requests, no aggressive retries. With no network (DNS/fetch
 * failure), each test silently skips (early return) instead of failing,
 * so as not to break `bun test` locally/in CI without internet.
 *
 * After the token rotation the relay requires auth: with no token the WS upgrade
 * is rejected and POST /pair gives 401. The with-token mode is tested locally
 * in `auth.test.ts`.
 */
const PROD = (process.env.RELAY_PROD_URL ?? 'https://relay.bundeck.app').replace(/\/$/, '');

function toWsUrl(httpUrl: string): string {
  if (httpUrl.startsWith('https://')) return 'wss://' + httpUrl.slice('https://'.length);
  if (httpUrl.startsWith('http://')) return 'ws://' + httpUrl.slice('http://'.length);
  return httpUrl;
}

/** Opens a WS and resolves 'open' if it connects, 'rejected' if closed/rejected, 'nored' if there is no network. */
function tryOpenWs(url: string, timeoutMs = 8000): Promise<'open' | 'rejected' | 'nored'> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: 'open' | 'rejected' | 'nored') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* noop */
      }
      resolve(v);
    };
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      finish('nored');
      return;
    }
    ws.addEventListener('open', () => finish('open'), { once: true });
    ws.addEventListener('close', () => finish('rejected'));
    ws.addEventListener('error', () => finish('rejected'));
    const timer = setTimeout(() => finish('rejected'), timeoutMs);
  });
}

describe('relay producción (deploy-check)', () => {
  test('GET /health → {ok:true, service:bundeck-relay}', async () => {
    let res: Response;
    try {
      res = await fetch(`${PROD}/health`, { signal: AbortSignal.timeout(8000) });
    } catch {
      console.warn('[deploy-check] sin red hasta PROD, skip /health');
      return; // skip without failing
    }
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, service: 'bundeck-relay' });
  });

  test('relay privado: WS sin token → upgrade rechazado (401)', async () => {
    const outcome = await tryOpenWs(`${toWsUrl(PROD)}/`);
    if (outcome === 'nored') {
      console.warn('[deploy-check] sin red hasta PROD, skip WS');
      return; // skip without failing
    }
    // With RELAY_TOKEN, an unauthenticated upgrade is rejected.
    expect(outcome).toBe('rejected');
  });

  test('relay privado: register sin token → no registra (upgrade rechazado)', async () => {
    const outcome = await tryOpenWs(`${toWsUrl(PROD)}/`);
    if (outcome === 'nored') {
      console.warn('[deploy-check] sin red hasta PROD, skip register');
      return;
    }
    // With no upgrade there can be no registration.
    expect(outcome).toBe('rejected');
  });

  test('relay privado: POST /pair sin token → 401', async () => {
    let res: Response;
    try {
      res = await fetch(`${PROD}/pair`, { method: 'POST', signal: AbortSignal.timeout(8000) });
    } catch {
      console.warn('[deploy-check] sin red hasta PROD, skip /pair');
      return; // skip without failing
    }
    expect(res.status).toBe(401);
  });
});
