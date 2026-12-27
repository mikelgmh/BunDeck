/**
 * Centralized CORS for the daemon HTTP servers (API + embedded frontend).
 *
 * Policy:
 * - If the `Origin` is local (localhost / 127.0.0.1 / ::1 / LAN 10/8, 172.16/12,
 *   192.168/16, over http or https) the origin is echoed and
 *   `Access-Control-Allow-Credentials: true` is allowed. Keeps LAN compatibility
 *   (dev.sh, panel on mobile/QR).
 * - In any other case the response is `Access-Control-Allow-Origin: *`
 *   WITHOUT credentials (combining `*` with `Allow-Credentials: true` violates the
 *   Fetch spec and browsers reject it).
 *
 * `Access-Control-Allow-Private-Network: true` is also always sent:
 * the relay callback page (`https://relay.bundeck.app`, public network)
 * fetches `http://127.0.0.1:<apiPort>` (private network) and Chrome
 * (Private Network Access) requires that header on preflight; without it the
 * browser blocks the request before it reaches the API.
 */

/** Hosts considered local (no port). */
const LOCAL_HOST_RE =
  /^(localhost|127\.0\.0\.1|::1|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|192\.168\.\d+\.\d+)$/i;

/**
 * Is the Origin local? Accepts `null`/absent as NOT local
 * (the caller will decide the safe response for those cases).
 */
export function isLocalOrigin(origin: string | null): boolean {
  if (!origin || origin === 'null') return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return LOCAL_HOST_RE.test(url.hostname);
  } catch {
    return false;
  }
}

/** CORS headers to respond to `origin`. */
export function buildCorsHeaders(origin: string | null): Record<string, string> {
  const base = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Lan-Invite',
    // Private Network Access: allows a public page (the relay's
    // https callback) to call this daemon on loopback/LAN. Chrome requires
    // this header on preflight for https→http://127.0.0.1.
    'Access-Control-Allow-Private-Network': 'true',
  };
  if (origin && isLocalOrigin(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      ...base,
      'Access-Control-Allow-Credentials': 'true',
      Vary: 'Origin',
    };
  }
  // Non-local, absent or `null` origin: open but WITHOUT credentials.
  return {
    'Access-Control-Allow-Origin': '*',
    ...base,
  };
}

/** Is it a preflight OPTIONS request? */
export function isPreflight(req: Request): boolean {
  return req.method === 'OPTIONS';
}

/** 204 response for preflight with the appropriate CORS headers. */
export function preflightResponse(req: Request): Response {
  const origin = req.headers.get('origin');
  return new Response(null, { status: 204, headers: buildCorsHeaders(origin) });
}

/** Returns a copy of `res` with the CORS headers added. */
export function withCors(res: Response, origin: string | null): Response {
  const headers = new Headers(res.headers);
  for (const [key, value] of Object.entries(buildCorsHeaders(origin))) {
    headers.set(key, value);
  }
  return new Response(res.body, { status: res.status, headers });
}
