import type { Server, ServerWebSocket } from 'bun';
import { timingSafeEqual } from 'node:crypto';
import type { DeviceStore } from './store';
import type { PairingStore } from './pairing';
import { DeviceAuthStore, verifyDeviceRegisterSignature } from './device-auth';
import { pickLang, publicHostname, relayWsUrl, renderLanding } from './landing';
import JSQR_VENDOR_JS from './vendor/jsqr-1.4.0.js' with { type: 'text' };
import { RateLimiter } from './ratelimit';
import {
  TunnelState,
  getUiPageHandler,
  injectBase,
  injectBaseForPrefix,
  parseCookies,
  isValidSid,
  isValidSecret,
  TUNNEL_SESSION_COOKIE,
  HTTP_TIMEOUT_MS,
  MAX_TUNNEL_BODY_BYTES,
  type HttpResult,
  type TunnelSessionPersist,
} from './tunnel';
import { renderTunnelGonePage, renderUiGonePage, wantsHtmlPage, waitingLang, type TunnelGoneReason } from './waiting';
import { renderPrivacyPage, renderTermsPage } from './legal';
import {
  DISCORD_CALLBACK_PATH,
  DISCORD_RPC_TOKEN_PATH,
  discordProxyPreflight,
  handleDiscordRpcToken,
  renderDiscordCallbackPage,
} from './discord';

export { getUiPageHandler, setUiPageHandler } from './tunnel';

export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_BYTES = 64 * 1024; // 64 KB
export const EXP_SKEW_MS = 5 * 60 * 1000; // accepts exp up to 5 min in the past
export const RATE_LIMIT_PER_MIN = 60;
// New differentiated defaults: the /t/* data plane needs bursts of
// initial load (HTML + assets + API); the rest stays strict.
export const RATE_LIMIT_T_PER_MIN = 600;
export const RATE_LIMIT_UI_PER_MIN = 120;
export const RATE_LIMIT_WS_PER_MIN = 120;
/** Data traffic daemon→relay (`http-res`, `ws-msg`…): load bursts
 * initial after approval, bounded by the HTTP /t/* limiter (600/min). */
export const RATE_LIMIT_WS_DATA_PER_MIN = 600;
export const RATE_LIMIT_PAIR_PER_MIN = 30;

/** Daemon→relay WS kinds that are DATA traffic (replies to the tunneled
 * HTTP/WS plane). They do not share a bucket with control (`tunnel-register`,
 * `ui-*`, `tunnel-ping`): an initial dashboard load exceeds 120 msg/min
 * and the limiter used to throw `http-res` away, hanging the request for 30 s. */
const WS_DATA_KINDS = new Set(['http-res', 'ws-msg', 'ws-close', 'tunnel-pong']);

type WsData = {
  ip: string;
  tunnelBridge?: { id: string; token: string; deviceId: string };
  /** Socket auth: master = shared secret (legacy), device = per-device token. */
  authKind?: 'master' | 'device' | 'open';
  /** deviceId bound to the token (device authKind only). */
  boundDeviceId?: string;
  /** sha256 of the device token (to recover its pubKey without storing the token). */
  tokenHash?: string;
  /** After a failed tunnel-register (signature), kinds are ignored: until a valid register. */
  tunnelBlocked?: boolean;
  /** Socket open time, epoch ms (observability: lightning-fast closes). */
  openedAt?: number;
};
type AnyWs = ServerWebSocket<WsData>;
type TunnelBridgeData = NonNullable<WsData['tunnelBridge']>;

export interface WireMessage {
  v?: unknown;
  type?: unknown;
  from?: unknown;
  to?: unknown;
  nonce?: unknown;
  exp?: unknown;
  payload?: unknown;
  payloadEncrypted?: unknown;
}

export interface RelayServerOptions {
  /** Shared secret. Empty = no auth (local dev only). */
  token?: string;
  /** Provisioning secret for POST /api/device-claim. Empty = claim disabled. */
  provisionToken?: string;
  /** Per-IP, per-day claim quota (default 200). */
  claimPerDay?: number;
  /** Per-IP, per-hour claim burst (default 50). */
  claimBurstPerHour?: number;
  /** Grace after rotating: the old token stays valid (default 5 min). */
  rotateGraceMs?: number;
  /** Data directory for device-tokens.json. Null = memory only (tests/dev). */
  dataDir?: string | null;
  /** Injectable store (tests). If given, it wins over dataDir. */
  deviceAuth?: DeviceAuthStore | null;
  rateLimitPerMin?: number;
  rateLimitT?: number;
  rateLimitUi?: number;
  rateLimitWs?: number;
  rateLimitWsData?: number;
  rateLimitPair?: number;
  /** POST /api/discord/rpc-token quota per IP (default 30/min). */
  rateLimitDiscord?: number;
  /** If true, honours X-Forwarded-For / X-Real-IP for rate limits (trusted proxy). */
  trustProxy?: boolean;
  store: DeviceStore;
  pairing: PairingStore;
  version?: string;
  /** Public domain for the landing page (RELAY_DOMAIN). If empty, auto-detected from Host. */
  publicHost?: string;
  startedAt?: number;
  now?: () => number;
  /** With no daemon decision within this time, the poll becomes `denied` (default 120 s). */
  uiRequestTimeoutMs?: number;
  /** Daemon reply to `http-req` within this time or 504 (default 30 s). */
  httpTimeoutMs?: number;
  /** Optional persistence of tunnel sessions (SQLite: they survive a restart). */
  tunnelPersist?: TunnelSessionPersist | null;
  /**
   * Post-startup grace window for unknown tokens (default 0 = off).
   * Production enables it via RELAY_UNKNOWN_TOKEN_GRACE_MS (default 90 s, see
   * config.ts): a token/sid that is not in memory just after boot
   * replies 502 daemon-offline + Retry-After (the daemon has not re-announced
   * with ui-rebind yet) instead of 401.
   */
  unknownTokenGraceMs?: number;
  /** Maintainer's Discord app for the OAuth proxy (secret NEVER exposed). */
  discordClientId?: string;
  discordClientSecret?: string;
  /** Injectable fetch for the Discord proxy (tests). */
  discordFetchFn?: typeof fetch;
  /** Daemon API port the callback page probes by default (default 3001). */
  discordApiPort?: number;
}

function rateLimitedResponse(): Response {
  return Response.json({ error: 'rate-limited' }, { status: 429, headers: { 'retry-after': '5' } });
}

/** Real client IP: direct unless trustProxy, where the proxy headers are honoured. */
export function getClientIp(req: Request, server: Server<WsData>, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers.get('x-forwarded-for');
    if (xff) {
      const first = xff.split(',')[0]?.trim();
      if (first) return first;
    }
    const real = req.headers.get('x-real-ip')?.trim();
    if (real) return real;
    const cf = req.headers.get('cf-connecting-ip')?.trim();
    if (cf) return cf;
  }
  try {
    return server.requestIP(req)?.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Extracts sessionToken from /t/<token>/... if it looks like a hex token (32+ chars). */
export function extractTunnelToken(pathname: string): string | null {
  const m = /^\/t\/([^/]+)/.exec(pathname);
  if (!m) return null;
  const tok = m[1];
  if (/^[0-9a-fA-F]{32,}$/.test(tok)) return tok;
  return null;
}

/** Extracts the public sid from /s/<sid>/... (hex, 16+ chars). The secret goes in a cookie, never here. */
export function extractSidToken(pathname: string): string | null {
  const m = /^\/s\/([^/]+)/.exec(pathname);
  if (!m) return null;
  const sid = m[1];
  if (isValidSid(sid)) return sid;
  return null;
}

function serverEnvelope(to: unknown, reason: string, detail?: string, now = Date.now()): string {
  return JSON.stringify({
    v: PROTOCOL_VERSION,
    type: 'error',
    to: to ?? null,
    nonce: `srv-${now}-${Math.floor(Math.random() * 1e6)}`,
    exp: now + 60_000,
    reason,
    ...(detail ? { detail } : {}),
  });
}

/** Perennial session cookie (`exp=0`): 400-day Max-Age (browser cap). */
const PERENNIAL_SID_COOKIE_MAX_AGE_SEC = 400 * 24 * 60 * 60;

/** Sanitises a value for a log line: no controls/newlines, bounded. Never secrets. */
function logSafe(v: string, max = 120): string {
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
}

/** Bounded `code=… error=…` from an error, for logs (no raw message: it could carry a payload). */
function errLogInfo(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  const name = e instanceof Error ? e.name : 'UnknownError';
  return `code=${logSafe(typeof code === 'string' || typeof code === 'number' ? String(code) : 'unknown', 40)} error=${logSafe(name, 40)}`;
}

/** deviceId prefix for logs (never the full id nor pubKeys/names). */
function devicePrefix(id: unknown): string {
  return typeof id === 'string' && id ? id.slice(0, 8) : '-';
}

function sameSecret(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Extracts the token from ?token=, Authorization: Bearer or x-relay-token. */
export function extractToken(req: Request): string {
  const url = new URL(req.url);
  const q = url.searchParams.get('token');
  if (q) return q;
  const auth = req.headers.get('authorization');
  if (auth?.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return req.headers.get('x-relay-token') ?? '';
}

/**
 * E2E relay: routes opaque messages by deviceId. NEVER decrypts
 * `payloadEncrypted`: it forwards it as-is. No queue: if the destination is
 * offline it replies { type: 'error', reason: 'offline' }.
 */
export class RelayServer {
  private server: Server<WsData> | null = null;
  /** deviceId -> socket (registered devices only). */
  private byDevice = new Map<string, AnyWs>();
  /** socket -> deviceId. */
  private deviceByWs = new Map<AnyWs, string>();
  private pairLimiter: RateLimiter;
  private uiLimiter: RateLimiter;
  private tLimiter: RateLimiter;
  private wsLimiter: RateLimiter;
  private wsDataLimiter: RateLimiter;
  private discordLimiter: RateLimiter;
  /** Drops due to the WS rate limit (visible at GET /stats). */
  private rateLimitedWsControl = 0;
  private rateLimitedWsData = 0;
  /** Contained store write failures (e.g. SQLITE_FULL): visible at /stats. */
  private storeWriteErrors = 0;
  /** Escaped WS-handler exceptions, contained by the global barrier. */
  private wsHandlerErrors = 0;
  /** Upgrade-log sampling: max. 1 line/min/IP (anti log-storm). */
  private readonly upgradeLogLimiter: RateLimiter;
  private now: () => number;
  readonly startedAt: number;
  /** Tokens per device (self-provisioning; JSON persisted in dataDir). */
  readonly deviceTokens: DeviceAuthStore;
  /** POST /api/device-claim quota per IP. */
  private readonly claimPerDay: number;
  private readonly claimBurstPerHour: number;
  private readonly claimHits = new Map<string, number[]>();
  /** deviceId -> WS sockets authenticated with a device token (to close on revoke). */
  private deviceSockets = new Map<string, Set<AnyWs>>();
  readonly tunnel: TunnelState;
  private readonly httpTimeoutMs: number;
  /**
   * Post-startup grace window for unknown tokens.
   * 0 = disabled (library/tests default; production enables it via
   * RELAY_UNKNOWN_TOKEN_GRACE_MS with a 90 s default from config.ts).
   */
  private readonly unknownTokenGraceMs: number;

  constructor(private opts: RelayServerOptions) {
    const legacy = opts.rateLimitPerMin;
    const nowFn = opts.now ?? Date.now;
    this.pairLimiter = new RateLimiter(opts.rateLimitPair ?? legacy ?? RATE_LIMIT_PAIR_PER_MIN, 60_000, nowFn);
    this.uiLimiter = new RateLimiter(opts.rateLimitUi ?? legacy ?? RATE_LIMIT_UI_PER_MIN, 60_000, nowFn);
    this.tLimiter = new RateLimiter(opts.rateLimitT ?? legacy ?? RATE_LIMIT_T_PER_MIN, 60_000, nowFn);
    this.wsLimiter = new RateLimiter(opts.rateLimitWs ?? legacy ?? RATE_LIMIT_WS_PER_MIN, 60_000, nowFn);
    this.wsDataLimiter = new RateLimiter(opts.rateLimitWsData ?? RATE_LIMIT_WS_DATA_PER_MIN, 60_000, nowFn);
    this.discordLimiter = new RateLimiter(opts.rateLimitDiscord ?? 30, 60_000, nowFn);
    this.upgradeLogLimiter = new RateLimiter(1, 60_000, nowFn);
    this.now = opts.now ?? Date.now;
    this.claimPerDay = opts.claimPerDay ?? 200;
    this.claimBurstPerHour = opts.claimBurstPerHour ?? 50;
    this.deviceTokens =
      opts.deviceAuth ?? new DeviceAuthStore(opts.dataDir ?? null, { now: this.now, rotateGraceMs: opts.rotateGraceMs });
    this.startedAt = opts.startedAt ?? this.now();
    this.tunnel = new TunnelState({ now: this.now, uiRequestTimeoutMs: opts.uiRequestTimeoutMs, persist: opts.tunnelPersist ?? null });
    // Rehydrates live persisted sessions (relay restart without losing
    // existing `/t/<token>/` paths). Best-effort: with no persistence or an
    // inaccessible DB it boots empty as before.
    try {
      opts.tunnelPersist?.pruneExpired(this.now());
    } catch {
      /* noop */
    }
    try {
      const restored = this.tunnel.restorePersistedSessions();
      if (restored > 0) console.log(`[relay] restored ${restored} tunnel session(s) from storage`);
    } catch {
      /* noop */
    }
    this.httpTimeoutMs = opts.httpTimeoutMs ?? HTTP_TIMEOUT_MS;
    this.unknownTokenGraceMs = opts.unknownTokenGraceMs ?? 0;
  }

  /**
   * Are we in the post-startup grace window? An unknown token/sid
   * just after a redeploy is almost certainly "the daemon has not re-announced
   * with ui-rebind yet" (backoff 1s→30s), not "revoked session". In that window
   * we reply 502 daemon-offline + Retry-After (retryable) instead of the
   * definitive 401 that would send the user off to ask for a fresh QR.
   */
  private withinUnknownTokenGrace(): boolean {
    if (!(this.unknownTokenGraceMs > 0)) return false;
    try {
      return this.now() - this.startedAt < this.unknownTokenGraceMs;
    } catch {
      return false;
    }
  }

  /** Grace seconds remaining (for `Retry-After`; min 1). */
  private graceRetryAfterSec(): number {
    try {
      const left = this.unknownTokenGraceMs - (this.now() - this.startedAt);
      return Math.max(1, Math.ceil(left / 1000));
    } catch {
      return 5;
    }
  }

  /**
   * Reply for an unknown token/sid: 502 daemon-offline + Retry-After
   * within the grace window, 401 invalid-token after that time.
   * Returns `{ status, error }` for JSON; the caller picks the friendly
   * HTML page via `tunnelGone()` when it is a navigation.
   */
  private unknownTokenResponse(): { status: 502 | 401; error: 'daemon-offline' | 'invalid-token'; retryAfterSec: number | null } {
    if (this.withinUnknownTokenGrace()) {
      return { status: 502, error: 'daemon-offline', retryAfterSec: this.graceRetryAfterSec() };
    }
    return { status: 401, error: 'invalid-token', retryAfterSec: null };
  }

  /** Compat: exposes the data limiter for old tests. */
  get limiter(): RateLimiter {
    return this.tLimiter;
  }

  get authorized(): boolean {
    return true;
  }

  isAuthorized(req: Request): boolean {
    const token = this.opts.token?.trim() ?? '';
    if (!token) return true; // dev with no token
    const got = extractToken(req);
    return got !== '' && sameSecret(got, token);
  }

  listen(port: number, hostname = '0.0.0.0'): Server<WsData> {
    const self = this;
    this.server = Bun.serve<WsData>({
      port,
      hostname,
      fetch(req, server) {
        return self.handleFetch(req, server);
      },
      websocket: {
        open(ws) {
          try {
            ws.data.openedAt = self.now();
            // Tunneled browsers do NOT receive the `connected` envelope:
            // their WS is a raw bridge to the daemon.
            if (ws.data.tunnelBridge) {
              self.onTunnelBridgeOpen(ws, ws.data.tunnelBridge);
              return;
            }
            // Registers sockets with a device token so they can be closed on
            // revoke (best-effort), even if they never do E2E `register`.
            if (ws.data.authKind === 'device' && ws.data.boundDeviceId) {
              let set = self.deviceSockets.get(ws.data.boundDeviceId);
              if (!set) {
                set = new Set();
                self.deviceSockets.set(ws.data.boundDeviceId, set);
              }
              set.add(ws);
            }
            ws.send(
              JSON.stringify({
                v: PROTOCOL_VERSION,
                type: 'connected',
                nonce: `srv-${self.now()}`,
                exp: self.now() + 60_000,
              }),
            );
          } catch (e) {
            self.onWsHandlerError(ws, e);
          }
        },
        message(ws, raw) {
          // Last-resort barrier: no handler exception may
          // take the process down (that was the cause of the SQLITE_FULL crash-loop). It
          // logs bounded, counts it, and closes ONLY this socket.
          try {
            self.handleTunnelOrRelayMessage(ws, raw);
          } catch (e) {
            self.onWsHandlerError(ws, e);
          }
        },
        close(ws) {
          try {
            if (ws.data.tunnelBridge) {
              self.onTunnelBridgeClose(ws.data.tunnelBridge);
              return;
            }
            self.handleSocketClose(ws);
          } catch (e) {
            self.onWsHandlerError(ws, e);
          }
        },
      },
    });
    return this.server;
  }

  get port(): number {
    return this.server?.port ?? 0;
  }

  onlineCount(): number {
    return this.byDevice.size;
  }

  onlineIds(): string[] {
    return [...this.byDevice.keys()];
  }

  stop(): void {
    for (const ws of this.byDevice.values()) {
      try {
        ws.close();
      } catch {
        /* noop */
      }
    }
    this.tunnel.shutdown();
    this.byDevice.clear();
    this.deviceByWs.clear();
    this.deviceSockets.clear();
    this.server?.stop(true);
    this.server = null;
  }

  /** Containment of escaped WS-handler exceptions: bounded log + counter, closes that socket. */
  private onWsHandlerError(ws: AnyWs, e: unknown): void {
    this.wsHandlerErrors++;
    console.error(
      `[relay] ws handler error ip=${ws.data.ip} auth=${ws.data.authKind ?? 'open'} ` +
      `device=${devicePrefix(this.deviceByWs.get(ws) ?? ws.data.boundDeviceId)} ${errLogInfo(e)}`,
    );
    try {
      ws.close(1011, 'internal error');
    } catch {
      /* noop */
    }
  }

  /** Bounded log of accepted WS upgrades (no token: IP, authKind, prefix and truncated UA only). Sampled at 1 line/min/IP. */
  private logUpgrade(req: Request, ip: string, authKind: string, deviceId?: string): void {
    if (!this.upgradeLogLimiter.allow(ip)) return;
    const ua = logSafe(req.headers.get('user-agent') ?? '-', 60);
    console.log(`[relay] ws upgrade ip=${ip} auth=${authKind} device=${devicePrefix(deviceId)} ua=${ua}`);
  }

  /** Periodic tunnel cleanup (called by the index.ts interval). */
  pruneTunnel(): void {
    this.tunnel.prune();
    try {
      this.deviceTokens.prune();
    } catch {
      /* noop */
    }
    // GDPR minimisation: purge devices idle for 90 days.
    try {
      this.opts.store.pruneIdleDevices();
    } catch {
      /* noop */
    }
  }

  // ---- HTTP ----

  private handleFetch(req: Request, server: Server<WsData>): Response | Promise<Response> | undefined {
    const url = new URL(req.url);

    // Public landing: GET / with no auth. HEADS-UP: if it is a WebSocket upgrade
    // (the clients connect to ws(s)://host/?token=…) it is let through to the
    // WS flow below, which does require a token.
    if (url.pathname === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      const upgrade = req.headers.get('upgrade') ?? '';
      if (!upgrade.toLowerCase().includes('websocket')) {
        const version = this.opts.version ?? '0.1.0';
        const accept = req.headers.get('accept') ?? '';
        if (accept.includes('application/json')) {
          return Response.json({ service: 'bundeck-relay', version, online: this.byDevice.size });
        }
        // Prevents an empty Host behind odd proxies.
        const html = renderLanding({
          version,
          online: this.byDevice.size,
          devices: this.opts.store.count(),
          wsUrl: relayWsUrl(req, this.opts.publicHost ?? ''),
          lang: pickLang(req),
        });
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
    }

    if (url.pathname === '/vendor/jsqr-1.4.0.js' && req.method === 'GET') {
      // Compatible QR detector (jsQR 1.4.0 UMD, MIT) for browsers without a
      // native BarcodeDetector (e.g. Safari on iPad). The landing loads it
      // on demand with <script>; immutable cache: versioned in the URL.
      return new Response(JSQR_VENDOR_JS, {
        status: 200,
        headers: {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'public, max-age=31536000, immutable',
        },
      });
    }

    if (url.pathname === '/health' && req.method === 'GET') {
      // `storage` + `graceActive`: post-redeploy check without
      // exposing routes or secrets (mode and remaining seconds only).
      const store = this.opts.store as unknown as { storageMode?: string; storageDir?: string };
      return Response.json({
        ok: true,
        service: 'bundeck-relay',
        version: this.opts.version ?? '0.1.0',
        uptime: Math.floor((this.now() - this.startedAt) / 1000),
        ...(typeof store?.storageMode === 'string' ? { storage: store.storageMode } : {}),
        graceActive: this.withinUnknownTokenGrace(),
      });
    }

    if (url.pathname === '/stats' && req.method === 'GET') {
      // Counts only: no deviceIds, pubKeys or anything sensitive.
      return Response.json({
        online: this.byDevice.size,
        tunnelDevices: this.tunnel.devices.size,
        devices: this.opts.store.count(),
        pairingPending: this.opts.pairing.size(),
        uptime: Math.floor((this.now() - this.startedAt) / 1000),
        rateLimitedWsControl: this.rateLimitedWsControl,
        rateLimitedWsData: this.rateLimitedWsData,
        storeWriteErrors: this.storeWriteErrors,
        wsHandlerErrors: this.wsHandlerErrors,
      });
    }

    if (url.pathname === '/pair' && req.method === 'POST') {
      if (!this.isAuthorized(req)) return new Response('unauthorized', { status: 401 });
      const ip = getClientIp(req, server, this.opts.trustProxy ?? false);
      if (!this.pairLimiter.allow(`pair:${ip}`)) {
        return rateLimitedResponse();
      }
      const entry = this.opts.pairing.create();
      return Response.json({
        code: entry.code,
        expiresIn: Math.round((entry.expiresAt - entry.createdAt) / 1000),
      });
    }

    // Discord OAuth (zero-config, public: the end user's daemon has no
    // RELAY_TOKEN). No auth: per-IP rate limit only.
    // GET /api/discord/callback → page that forwards the code to the local daemon
    // (or shows it for manual copying). POST /api/discord/rpc-token →
    // code→token proxy holding the secret on the server.
    if (url.pathname === DISCORD_CALLBACK_PATH && req.method === 'GET') {
      return new Response(renderDiscordCallbackPage({ lang: pickLang(req), defaultApiPort: this.opts.discordApiPort ?? 3001 }), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    if (url.pathname === DISCORD_RPC_TOKEN_PATH) {
      if (req.method === 'OPTIONS') return discordProxyPreflight();
      if (req.method === 'POST') {
        const ipDiscord = getClientIp(req, server, this.opts.trustProxy ?? false);
        if (!this.discordLimiter.allow(`discord:${ipDiscord}`)) {
          return rateLimitedResponse();
        }
        return handleDiscordRpcToken(req, {
          clientId: this.opts.discordClientId,
          clientSecret: this.opts.discordClientSecret,
          fetchFn: this.opts.discordFetchFn,
        });
      }
      return Response.json({ error: 'method-not-allowed' }, { status: 405 });
    }

    // Reverse tunnel (public, no RELAY_TOKEN: the browser does not have one).
    // /ui/* per IP, /t/* per sessionToken (quota per approved session) with
    // IP fallback while there is no valid token yet.
    // /s/* is the new split-token plane: public sid in the URL + secret in a cookie.
    if (url.pathname === '/ui' || url.pathname.startsWith('/ui/')) {
      const ipUi = getClientIp(req, server, this.opts.trustProxy ?? false);
      if (!this.uiLimiter.allow(`ui:${ipUi}`)) {
        return rateLimitedResponse();
      }
      return this.handleUiFetch(req, server);
    }
    if (url.pathname === '/t' || url.pathname.startsWith('/t/')) {
      const ipT = getClientIp(req, server, this.opts.trustProxy ?? false);
      const tok = extractTunnelToken(url.pathname);
      const key = tok ? `t:tok:${tok}` : `t:${ipT}`;
      if (!this.tLimiter.allow(key)) {
        return rateLimitedResponse();
      }
      return this.handleTunnelFetch(req, server);
    }
    if (url.pathname === '/s' || url.pathname.startsWith('/s/')) {
      const ipS = getClientIp(req, server, this.opts.trustProxy ?? false);
      const sid = extractSidToken(url.pathname);
      const key = sid ? `t:sid:${sid}` : `t:${ipS}`;
      if (!this.tLimiter.allow(key)) {
        return rateLimitedResponse();
      }
      return this.handleSidFetch(req, server);
    }

    // Legal texts (GDPR art. 13 / ePrivacy): public, no auth, with a
    // read rate limit. The point of collection (/ui, /t, /s) must inform
    // even if the user never visits the canonical web page.
    if ((url.pathname === '/privacy' || url.pathname === '/terms') && (req.method === 'GET' || req.method === 'HEAD')) {
      const ipLegal = getClientIp(req, server, this.opts.trustProxy ?? false);
      if (!this.uiLimiter.allow(`ui:${ipLegal}`)) {
        return rateLimitedResponse();
      }
      const res = url.pathname === '/privacy' ? renderPrivacyPage(req) : renderTermsPage(req);
      if (req.method === 'HEAD') return new Response(null, { status: 200, headers: res.headers });
      return res;
    }

    // Per-device auth (self-provisioning; master still works for compat).
    // GET /api/caps is public (daemons tell a new relay from an old one).
    if (url.pathname === '/api/caps' && req.method === 'GET') {
      return Response.json({ deviceAuth: true, version: this.opts.version ?? '0.1.0' });
    }
    if (url.pathname === '/api/device-claim' && req.method === 'POST') {
      return this.handleDeviceClaim(req, server);
    }
    if (url.pathname === '/api/device-revoke' && req.method === 'POST') {
      return this.handleDeviceRevoke(req, server);
    }
    if (url.pathname === '/api/device-rotate' && req.method === 'POST') {
      return this.handleDeviceRotate(req);
    }
    if (
      url.pathname === '/api/device-claim' ||
      url.pathname === '/api/device-revoke' ||
      url.pathname === '/api/device-rotate'
    ) {
      return Response.json({ error: 'method-not-allowed' }, { status: 405 });
    }

    // Everything else: WebSocket (wss in prod behind a reverse proxy; local ws).
    // No token -> 401 auth-required; bad/revoked token -> 401 invalid-token.
    // Valid master -> trusted legacy socket; valid device token ->
    // socket bound to its deviceId.
    const master = this.opts.token?.trim() ?? '';
    if (!master) {
      // Dev with no RELAY_TOKEN: open as before, but if a device token arrives
      // it is bound the same way (compat + tests).
      const ipOpen = getClientIp(req, server, this.opts.trustProxy ?? false);
      const gotOpen = extractToken(req);
      if (gotOpen) {
        const v = this.deviceTokens.verify(gotOpen);
        if (v) {
          const okOpen = server.upgrade(req, {
            data: { ip: ipOpen, authKind: 'device', boundDeviceId: v.deviceId, tokenHash: v.hash } as WsData,
          });
          if (!okOpen) return new Response('websocket only', { status: 426 });
          this.logUpgrade(req, ipOpen, 'device', v.deviceId);
          return undefined;
        }
      }
      const ok = server.upgrade(req, { data: { ip: ipOpen, authKind: 'open' } as WsData });
      if (!ok) return new Response('websocket only', { status: 426 });
      this.logUpgrade(req, ipOpen, 'open');
      return undefined;
    }
    const got = extractToken(req);
    if (!got) return Response.json({ error: 'auth-required' }, { status: 401 });
    if (sameSecret(got, master)) {
      const ip = getClientIp(req, server, this.opts.trustProxy ?? false);
      const ok = server.upgrade(req, { data: { ip, authKind: 'master' } as WsData });
      if (!ok) return new Response('websocket only', { status: 426 });
      this.logUpgrade(req, ip, 'master');
      return undefined;
    }
    const v = this.deviceTokens.verify(got);
    if (!v) return Response.json({ error: 'invalid-token' }, { status: 401 });
    const ipDev = getClientIp(req, server, this.opts.trustProxy ?? false);
    const okDev = server.upgrade(req, {
      data: { ip: ipDev, authKind: 'device', boundDeviceId: v.deviceId, tokenHash: v.hash } as WsData,
    });
    if (!okDev) return new Response('websocket only', { status: 426 });
    this.logUpgrade(req, ipDev, 'device', v.deviceId);
    return undefined;
  }

  /** Does the credential match the master (timing-safe)? */
  private isMaster(got: string): boolean {
    const master = this.opts.token?.trim() ?? '';
    return master !== '' && got !== '' && sameSecret(got, master);
  }

  /** Does the credential match the provisionToken (timing-safe)? */
  private isProvision(got: string): boolean {
    const p = this.opts.provisionToken?.trim() ?? '';
    return p !== '' && got !== '' && sameSecret(got, p);
  }

  private checkClaimLimit(ip: string): { ok: true } | { ok: false; retryAfterMs: number } {
    const now = this.now();
    const arr = (this.claimHits.get(ip) ?? []).filter((ts) => now - ts < 24 * 60 * 60_000);
    const hour = arr.filter((ts) => now - ts < 60 * 60_000);
    if (hour.length >= this.claimBurstPerHour) {
      this.claimHits.set(ip, arr);
      return { ok: false, retryAfterMs: Math.max(1, hour[0] + 60 * 60_000 - now) };
    }
    if (arr.length >= this.claimPerDay) {
      this.claimHits.set(ip, arr);
      return { ok: false, retryAfterMs: Math.max(1, arr[0] + 24 * 60 * 60_000 - now) };
    }
    return { ok: true };
  }

  private recordClaimHit(ip: string): void {
    const now = this.now();
    const arr = (this.claimHits.get(ip) ?? []).filter((ts) => now - ts < 24 * 60 * 60_000);
    arr.push(now);
    this.claimHits.set(ip, arr);
  }

  private async readJsonBody(req: Request): Promise<Record<string, unknown>> {
    try {
      const b = (await req.json()) as unknown;
      return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  /** POST /api/device-claim — issues a device token (auth with provisionToken). */
  private async handleDeviceClaim(req: Request, server: Server<WsData>): Promise<Response> {
    const provision = this.opts.provisionToken?.trim() ?? '';
    if (!provision) return Response.json({ error: 'claim-disabled' }, { status: 503 });
    const ip = getClientIp(req, server, this.opts.trustProxy ?? false);
    const lim = this.checkClaimLimit(ip);
    if (!lim.ok) {
      return Response.json({ error: 'rate-limited', retryAfterMs: lim.retryAfterMs }, { status: 429 });
    }
    this.recordClaimHit(ip);
    const cred = extractToken(req);
    if (!cred) return Response.json({ error: 'provision-required' }, { status: 401 });
    if (!this.isProvision(cred)) return Response.json({ error: 'bad-provision' }, { status: 401 });
    const body = await this.readJsonBody(req);
    const deviceId = body.deviceId;
    if (typeof deviceId !== 'string' || deviceId.length < 1 || deviceId.length > 128) {
      return Response.json({ error: 'bad-device' }, { status: 400 });
    }
    const pubKey = body.pubKeyB64 ?? body.pubKey;
    if (typeof pubKey !== 'string' || pubKey === '') {
      return Response.json({ error: 'bad-pubkey' }, { status: 400 });
    }
    let raw: Buffer;
    try {
      raw = Buffer.from(pubKey, 'base64');
    } catch {
      return Response.json({ error: 'bad-pubkey' }, { status: 400 });
    }
    if (raw.length !== 32) return Response.json({ error: 'bad-pubkey' }, { status: 400 });
    const deviceToken = this.deviceTokens.issue(deviceId, pubKey);
    return Response.json({ deviceToken });
  }

  /** POST /api/device-revoke — the token revokes itself, or the master revokes a whole deviceId. */
  private async handleDeviceRevoke(req: Request, server: Server<WsData>): Promise<Response> {
    const cred = extractToken(req);
    if (!cred) return Response.json({ error: 'auth-required' }, { status: 401 });
    if (this.isMaster(cred)) {
      const body = await this.readJsonBody(req);
      const deviceId = body.deviceId;
      if (typeof deviceId !== 'string' || deviceId.length < 1 || deviceId.length > 128) {
        return Response.json({ error: 'bad-device' }, { status: 400 });
      }
      this.deviceTokens.revokeDevice(deviceId);
      this.tunnel.dropDeviceSessions(deviceId);
      this.dropDeviceSockets(deviceId);
      return Response.json({ revoked: true });
    }
    const v = this.deviceTokens.verify(cred);
    if (!v) return Response.json({ error: 'invalid-token' }, { status: 401 });
    this.deviceTokens.revokeToken(cred);
    this.tunnel.dropDeviceSessions(v.deviceId);
    this.dropDeviceSockets(v.deviceId);
    return Response.json({ revoked: true });
  }

  /** POST /api/device-rotate — swaps a device token for a fresh one (grace for the old one). */
  private async handleDeviceRotate(req: Request): Promise<Response> {
    const cred = extractToken(req);
    if (!cred) return Response.json({ error: 'auth-required' }, { status: 401 });
    const v = this.deviceTokens.verify(cred);
    if (!v) return Response.json({ error: 'invalid-token' }, { status: 401 });
    const next = this.deviceTokens.rotate(cred);
    if (!next) return Response.json({ error: 'invalid-token' }, { status: 401 });
    return Response.json({ deviceToken: next });
  }

  /** Closes (best-effort) the E2E + tunnel sockets of a revoked deviceId. */
  private dropDeviceSockets(deviceId: string): void {
    const seen = new Set<object>();
    const targets: AnyWs[] = [];
    const e2e = this.byDevice.get(deviceId);
    if (e2e) targets.push(e2e);
    const tun = this.tunnel.devices.get(deviceId) as AnyWs | undefined;
    if (tun && !targets.includes(tun)) targets.push(tun);
    for (const ws of this.deviceSockets.get(deviceId) ?? []) {
      if (!targets.includes(ws)) targets.push(ws);
    }
    for (const ws of targets) {
      if (seen.has(ws)) continue;
      seen.add(ws);
      try {
        ws.close(4401, 'revoked');
      } catch {
        /* noop */
      }
      try {
        this.handleSocketClose(ws);
      } catch {
        /* noop */
      }
      try {
        this.tunnel.removeSocket(ws);
      } catch {
        /* noop */
      }
    }
  }

  // ---- Reverse tunnel ----

  /**
   * `GET /ui/<urlCode>` → waiting page (triggers `ui-request` on the
   * first visit). `GET /ui/<urlCode>/status` → flow status.
   */
  private handleUiFetch(req: Request, server: Server<WsData>): Response | Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== 'GET') {
      return Response.json({ error: 'method-not-allowed' }, { status: 405 });
    }
    const parts = url.pathname.slice('/ui'.length).split('/').filter((p) => p !== '');
    if (parts.length === 2 && parts[1] === 'status') {
      return Response.json(this.tunnel.status(parts[0]));
    }
    if (parts.length !== 1) {
      return Response.json({ error: 'not-found' }, { status: 404 });
    }
    const urlCode = parts[0];
    const ensured = this.tunnel.ensureRequest(urlCode, {
      ua: req.headers.get('user-agent') ?? '',
      ip: getClientIp(req, server, this.opts.trustProxy ?? false),
    });
    if ('error' in ensured) {
      // Browsers: friendly page ("Enlace caducado o inválido") instead of
      // the raw JSON `{"error":"unknown-code"}` that explains nothing.
      if (wantsHtmlPage(req)) {
        return new Response(renderUiGonePage(waitingLang(req)), {
          status: 404,
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      return Response.json({ error: ensured.error }, { status: 404 });
    }
    if (ensured.created) {
      const sock = this.tunnel.devices.get(ensured.deviceId);
      if (sock) {
        try {
          sock.send(
            JSON.stringify({
              v: PROTOCOL_VERSION,
              kind: 'ui-request',
              reqId: ensured.reqId,
              urlCode,
              ua: ensured.ua,
              ip: ensured.ip,
            }),
          );
          this.tunnel.markSent(ensured.reqId);
        } catch {
          /* daemon down: forwarded on registration (takeUnsent) */
        }
      }
      // No daemon socket: the request stays pending unsent and is
      // delivered as soon as the daemon registers (takeUnsent).
    }
    const page = getUiPageHandler();
    if (!page) {
      return Response.json({ error: 'ui-page-missing' }, { status: 404 });
    }
    return page(urlCode, req);
  }

  /**
   * Everything under `/t/<sessionToken>/…`. The bridge WS upgrade must be
   * synchronous (Bun does not allow `server.upgrade()` after an `await`), so
   * this part is synchronous and only the HTTP proxy is async.
   */
  private handleTunnelFetch(req: Request, server: Server<WsData>): Response | Promise<Response> | undefined {
    const url = new URL(req.url);
    const m = /^\/t\/([^/]+)([\s\S]*)$/.exec(url.pathname);
    if (!m) {
      const g = this.unknownTokenResponse();
      return this.tunnelGone(req, g.error, g.status, g.retryAfterSec) ?? this.tunnelJsonError(g.error, g.status, g.retryAfterSec);
    }
    const token = m[1];
    const rest = m[2]; // '' or '/…'
    const upgrade = (req.headers.get('upgrade') ?? '').toLowerCase();

    if (upgrade.includes('websocket')) {
      if (rest !== '/ws') return Response.json({ error: 'not-found' }, { status: 404 });
      const sess = this.tunnel.sessions.get(token);
      if (!sess) {
        // Post-startup grace: the daemon has not re-announced yet (ui-rebind).
        // Reply 502 + Retry-After (retryable) instead of a definitive 401;
        // the front tells them apart and auto-retries.
        if (this.withinUnknownTokenGrace()) {
          const ra = this.graceRetryAfterSec();
          return Response.json({ error: 'daemon-offline', retryAfter: ra }, { status: 502, headers: { 'retry-after': String(ra) } });
        }
        return Response.json({ error: 'invalid-token' }, { status: 401 });
      }
      if (sess.exp !== 0 && sess.exp <= this.now()) {
        this.tunnel.expireSession(token);
        return Response.json({ error: 'expired' }, { status: 401 });
      }
      const id = this.tunnel.nextId('ws');
      const ok = server.upgrade(req, {
        data: { ip: getClientIp(req, server, this.opts.trustProxy ?? false), tunnelBridge: { id, token, deviceId: sess.deviceId } },
      });
      if (!ok) return Response.json({ error: 'upgrade-failed' }, { status: 500 });
      return undefined;
    }
    return this.handleTunnelProxy(req, token, rest === '' ? '/' : rest, url.search);
  }

  /**
   * Everything under `/s/<sid>/…` (split-token: public sid in the URL + secret in an HttpOnly cookie).
   * `GET /s/<sid>/claim?ticket=…` exchanges the single-use ticket for the cookie and
   * redirects (HTML with JS to preserve `location.hash`, which never reaches the server).
   */
  private handleSidFetch(req: Request, server: Server<WsData>): Response | Promise<Response> | undefined {
    const url = new URL(req.url);
    const m = /^\/s\/([^/]+)([\s\S]*)$/.exec(url.pathname);
    if (!m) {
      const g = this.unknownTokenResponse();
      return this.tunnelGone(req, g.error, g.status, g.retryAfterSec) ?? this.tunnelJsonError(g.error, g.status, g.retryAfterSec);
    }
    const sid = m[1];
    const rest = m[2]; // '' or '/…'
    if (!isValidSid(sid)) {
      const g = this.unknownTokenResponse();
      return this.tunnelGone(req, g.error, g.status, g.retryAfterSec) ?? this.tunnelJsonError(g.error, g.status, g.retryAfterSec);
    }
    const upgrade = (req.headers.get('upgrade') ?? '').toLowerCase();

    // Ticket claim -> HttpOnly cookie.
    if (rest === '/claim' || rest.startsWith('/claim/') || rest.startsWith('/claim?') || (rest === '' && url.searchParams.has('ticket'))) {
      return this.handleSidClaim(req, sid);
    }

    const cookieSecret = parseCookies(req.headers.get('cookie')).get(TUNNEL_SESSION_COOKIE) ?? null;
    if (upgrade.includes('websocket')) {
      if (rest !== '/ws') return Response.json({ error: 'not-found' }, { status: 404 });
      if (!this.tunnel.validateSid(sid, cookieSecret)) {
        const sess = this.tunnel.sidSessions.get(sid);
        if (!sess) return Response.json({ error: 'invalid-token' }, { status: 401 });
        return Response.json({ error: 'expired' }, { status: 401 });
      }
      const sess = this.tunnel.sidSessions.get(sid);
      if (!sess) return Response.json({ error: 'invalid-token' }, { status: 401 });
      const id = this.tunnel.nextId('ws');
      const ok = server.upgrade(req, {
        data: { ip: getClientIp(req, server, this.opts.trustProxy ?? false), tunnelBridge: { id, token: sid, deviceId: sess.deviceId } },
      });
      if (!ok) return Response.json({ error: 'upgrade-failed' }, { status: 500 });
      return undefined;
    }
    return this.handleSidProxy(req, sid, rest === '' ? '/' : rest, url.search, cookieSecret);
  }

  /** Ticket exchange (single use) -> HttpOnly `Set-Cookie` + hop page that preserves the hash. */
  private handleSidClaim(req: Request, sid: string): Response {
    const url = new URL(req.url);
    const ticket = url.searchParams.get('ticket') ?? '';
    const secret = ticket ? this.tunnel.claimTicket(sid, ticket) : null;
    if (!secret || !isValidSecret(secret)) {
      return this.tunnelGone(req, 'invalid-token', 401) ?? Response.json({ error: 'invalid-token' }, { status: 401 });
    }
    const sess = this.tunnel.sidSessions.get(sid);
    const cookie = this.buildSidCookie(req, sid, secret, sess?.exp ?? 0);
    // Preserves ?kiosk=&mode= (the ticket is removed); the hash is restored by the JS (it never reaches the server).
    const keep = new URLSearchParams();
    for (const [k, v] of url.searchParams) {
      if (k === 'ticket') continue;
      if (k === 'kiosk' || k === 'mode') keep.set(k, v);
    }
    const qs = keep.toString();
    const target = `/s/${encodeURIComponent(sid)}/${qs ? `?${qs}` : ''}`;
    // JSON.stringify alone is not enough in a <script> context: it does not escape `<`
    // (`</script>` would break the block). OWASP: escape `<`, U+2028/2029.
    const jsStr = (s: string): string =>
      JSON.stringify(s).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    if ((req.headers.get('accept') ?? '').includes('application/json') && !wantsHtmlPage(req)) {
      return new Response(JSON.stringify({ ok: true, sid }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'set-cookie': cookie },
      });
    }
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><title>BunDeck</title></head><body><script>(function(){var t=${jsStr(target)};try{var h=location.hash||'';location.replace(t+h);}catch(e){location.href=t;}})();</script></body></html>`;
    return new Response(html, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': cookie },
    });
  }

  /** Builds `Set-Cookie` scoped to `Path=/s/<sid>/` (isolates sessions from each other). */
  private buildSidCookie(req: Request, sid: string, secret: string, exp: number): string {
    const parts = [`${TUNNEL_SESSION_COOKIE}=${encodeURIComponent(secret)}`, `Path=/s/${sid}/`, 'HttpOnly', 'SameSite=Lax'];
    if (exp === 0) {
      // Perennial session: long-lived persistent cookie (browser cap). Without
      // this it was a session cookie and phones lost it when the browser closed.
      parts.push(`Max-Age=${PERENNIAL_SID_COOKIE_MAX_AGE_SEC}`);
    } else if (Number.isFinite(exp)) {
      const maxAge = Math.max(1, Math.floor((exp - this.now()) / 1000));
      parts.push(`Max-Age=${maxAge}`);
    }
    try {
      const url = new URL(req.url);
      const proto = (req.headers.get('x-forwarded-proto') ?? url.protocol.replace(':', '')).toLowerCase();
      if (proto === 'https') parts.push('Secure');
    } catch {
      /* no Secure locally */
    }
    return parts.join('; ');
  }

  /** Split-token HTTP proxy: validates the cookie and rewrites with the `/s/<sid>` prefix. */
  private async handleSidProxy(req: Request, sid: string, rest: string, search: string, cookieSecret: string | null): Promise<Response> {
    const sess = this.tunnel.sidSessions.get(sid);
    if (!sess) {
      const g = this.unknownTokenResponse();
      return this.tunnelGone(req, g.error, g.status, g.retryAfterSec) ?? this.tunnelJsonError(g.error, g.status, g.retryAfterSec);
    }
    if (!this.tunnel.validateSid(sid, cookieSecret)) {
      if (sess.exp !== 0 && sess.exp <= this.now()) {
        this.tunnel.expireSidSession(sid);
        return this.tunnelGone(req, 'expired', 401) ?? Response.json({ error: 'expired' }, { status: 401 });
      }
      return this.tunnelGone(req, 'invalid-token', 401) ?? Response.json({ error: 'invalid-token' }, { status: 401 });
    }
    if (sess.exp !== 0 && sess.exp <= this.now()) {
      this.tunnel.expireSidSession(sid);
      return this.tunnelGone(req, 'expired', 401) ?? Response.json({ error: 'expired' }, { status: 401 });
    }
    const daemon = this.tunnel.devices.get(sess.deviceId);
    if (!daemon) {
      return this.tunnelGone(req, 'daemon-offline', 502, 5) ?? this.tunnelJsonError('daemon-offline', 502, 5);
    }

    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => {
      if (k.toLowerCase() === 'cookie') return; // never forward the session cookie to the daemon
      headers[k] = v;
    });
    let bodyB64: string | null = null;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const buf = await req.arrayBuffer();
      if (buf.byteLength > MAX_TUNNEL_BODY_BYTES) {
        return Response.json({ error: 'body-too-large' }, { status: 413 });
      }
      if (buf.byteLength > 0) bodyB64 = Buffer.from(buf).toString('base64');
    }

    const id = this.tunnel.nextId('http');
    const path = (rest === '/' ? '/' : rest) + search;
    const prefix = `/s/${sid}`;
    const res: HttpResult = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.tunnel.httpPending.delete(id);
        resolve({
          status: 504,
          headers: { 'content-type': 'application/json' },
          bodyB64: Buffer.from(JSON.stringify({ error: 'daemon-timeout' }), 'utf8').toString('base64'),
        });
      }, this.httpTimeoutMs);
      timer.unref?.();
      this.tunnel.httpPending.set(id, {
        deviceId: sess.deviceId,
        token: sid,
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        timer,
      });
      try {
        daemon.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'http-req', id, method: req.method, path, headers, bodyB64 }));
      } catch {
        const e = this.tunnel.takeHttp(id);
        if (e) {
          resolve({
            status: 502,
            headers: { 'content-type': 'application/json' },
            bodyB64: Buffer.from(JSON.stringify({ error: 'daemon-offline' }), 'utf8').toString('base64'),
          });
        }
      }
    });

    const status = Number.isInteger(res.status) && res.status >= 100 && res.status <= 599 ? res.status : 502;
    const outHeaders: Record<string, string> = { ...(res.headers ?? {}) };
    // The cookie belongs to the relay, not the daemon: do not let the daemon stomp on it.
    for (const k of Object.keys(outHeaders)) {
      if (k.toLowerCase() === 'set-cookie') delete outHeaders[k];
    }
    let body: Uint8Array | null = res.bodyB64 ? Buffer.from(res.bodyB64, 'base64') : null;
    const ct = String(outHeaders['content-type'] ?? outHeaders['Content-Type'] ?? '');
    if (body && body.length > 0 && ct.toLowerCase().includes('text/html')) {
      const injected = injectBaseForPrefix(Buffer.from(body).toString('utf8'), prefix);
      body = Buffer.from(injected, 'utf8');
      delete outHeaders['content-length'];
      delete outHeaders['Content-Length'];
    }
    return new Response(body ? new Blob([body as unknown as BlobPart]) : null, { status, headers: outHeaders });
  }

  /**
   * Friendly page for navigations to `/t/<token>/` with a dead session or a
   * down daemon. Replaces the raw JSON (`{"error":"invalid-token"}`) the
   * user used to see on reload. Returns `null` if it is not a page
   * navigation (API/XHR/assets/WS keep receiving JSON).
   * In `daemon-offline` it adds `Retry-After` (the front auto-retries).
   */
  private tunnelGone(req: Request, reason: TunnelGoneReason, status: number, retryAfterSec?: number | null): Response | null {
    if (req.method !== 'GET' || !wantsHtmlPage(req)) return null;
    const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    if (status === 502 && retryAfterSec != null) headers['retry-after'] = String(retryAfterSec);
    return new Response(renderTunnelGonePage(reason, waitingLang(req)), { status, headers });
  }

  /** Error JSON with optional `Retry-After` (grace window). */
  private tunnelJsonError(error: string, status: number, retryAfterSec?: number | null): Response {
    const headers: Record<string, string> = {};
    if (retryAfterSec != null) headers['retry-after'] = String(retryAfterSec);
    return Response.json({ error }, { status, headers });
  }

  /** Tunneled HTTP proxy: injects `http-req` into the daemon and waits for `http-res`. */
  private async handleTunnelProxy(req: Request, token: string, rest: string, search: string): Promise<Response> {
    const sess = this.tunnel.sessions.get(token);
    if (!sess) {
      const g = this.unknownTokenResponse();
      return this.tunnelGone(req, g.error, g.status, g.retryAfterSec) ?? this.tunnelJsonError(g.error, g.status, g.retryAfterSec);
    }
    if (sess.exp !== 0 && sess.exp <= this.now()) {
      this.tunnel.expireSession(token);
      return this.tunnelGone(req, 'expired', 401) ?? Response.json({ error: 'expired' }, { status: 401 });
    }
    const daemon = this.tunnel.devices.get(sess.deviceId);
    if (!daemon) {
      // Known session but daemon down/reconnecting: retryable.
      // Short Retry-After so the front polls instead of asking for a fresh QR.
      return this.tunnelGone(req, 'daemon-offline', 502, 5) ?? this.tunnelJsonError('daemon-offline', 502, 5);
    }

    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => {
      headers[k] = v;
    });
    let bodyB64: string | null = null;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const buf = await req.arrayBuffer();
      if (buf.byteLength > MAX_TUNNEL_BODY_BYTES) {
        return Response.json({ error: 'body-too-large' }, { status: 413 });
      }
      if (buf.byteLength > 0) bodyB64 = Buffer.from(buf).toString('base64');
    }

    const id = this.tunnel.nextId('http');
    const path = (rest === '/' ? '/' : rest) + search;
    const res: HttpResult = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.tunnel.httpPending.delete(id);
        resolve({
          status: 504,
          headers: { 'content-type': 'application/json' },
          bodyB64: Buffer.from(JSON.stringify({ error: 'daemon-timeout' }), 'utf8').toString('base64'),
        });
      }, this.httpTimeoutMs);
      timer.unref?.();
      this.tunnel.httpPending.set(id, {
        deviceId: sess.deviceId,
        token,
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        timer,
      });
      try {
        daemon.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'http-req', id, method: req.method, path, headers, bodyB64 }));
      } catch {
        const e = this.tunnel.takeHttp(id);
        if (e) {
          resolve({
            status: 502,
            headers: { 'content-type': 'application/json' },
            bodyB64: Buffer.from(JSON.stringify({ error: 'daemon-offline' }), 'utf8').toString('base64'),
          });
        }
      }
    });

    const status = Number.isInteger(res.status) && res.status >= 100 && res.status <= 599 ? res.status : 502;
    const outHeaders: Record<string, string> = { ...(res.headers ?? {}) };
    let body: Uint8Array | null = res.bodyB64 ? Buffer.from(res.bodyB64, 'base64') : null;
    const ct = String(outHeaders['content-type'] ?? outHeaders['Content-Type'] ?? '');
    if (body && body.length > 0 && ct.toLowerCase().includes('text/html')) {
      const injected = injectBase(Buffer.from(body).toString('utf8'), token);
      body = Buffer.from(injected, 'utf8');
      delete outHeaders['content-length'];
      delete outHeaders['Content-Length'];
    }
    return new Response(body ? new Blob([body as unknown as BlobPart]) : null, { status, headers: outHeaders });
  }

  // ---- Tunnel WS ----

  /** Single WS entry point: tunneled bridges, daemon `kind:*`, or E2E. */
  private handleTunnelOrRelayMessage(ws: AnyWs, raw: string | Buffer): void {
    const br = ws.data.tunnelBridge;
    if (br) {
      this.onTunnelBridgeMessage(ws, br, raw);
      return;
    }
    const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      typeof (parsed as Record<string, unknown>).kind === 'string' &&
      (parsed as Record<string, unknown>).type === undefined
    ) {
      const kindStr = (parsed as Record<string, unknown>).kind as string;
      // DATA plane (http-res, ws-msg, ws-close, tunnel-pong): its own bucket
      // of 600/min per IP. An initial load exceeds 120 msg/min and the
      // control limiter used to throw `http-res` away, hanging the
      // request for 30 s until the 504. Control (register, ui-*, pings…)
      // keeps the strict 120/min bucket.
      if (WS_DATA_KINDS.has(kindStr)) {
        if (!this.wsDataLimiter.allow(`ws-data:${ws.data.ip}`)) {
          this.rateLimitedWsData++;
          // Fail-fast: a dropped `http-res` must NOT hang for 30 s
          // until the 504; the httpPending is resolved with an immediate 429.
          if (kindStr === 'http-res') {
            const id = (parsed as Record<string, unknown>).id;
            if (typeof id === 'string') {
              const e = this.tunnel.takeHttp(id);
              if (e) {
                try {
                  e.resolve({
                    status: 429,
                    headers: { 'content-type': 'application/json', 'retry-after': '5' },
                    bodyB64: Buffer.from(JSON.stringify({ error: 'rate-limited' }), 'utf8').toString('base64'),
                  });
                } catch {
                  /* noop */
                }
              }
            }
          }
          ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'error', error: 'rate-limited' }));
          return;
        }
        this.onTunnelMessage(ws, parsed as Record<string, unknown>);
        return;
      }
      if (!this.wsLimiter.allow(`ws:${ws.data.ip}`)) {
        this.rateLimitedWsControl++;
        ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'error', error: 'rate-limited' }));
        return;
      }
      this.onTunnelMessage(ws, parsed as Record<string, unknown>);
      return;
    }
    this.handleSocketMessage(ws, text);
  }

  private onTunnelMessage(ws: AnyWs, msg: Record<string, unknown>): void {
    const err = (error: string, detail?: string): void => {
      ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'error', error, ...(detail ? { detail } : {}) }));
    };
    // After a signature-failed tunnel-register, kinds are ignored:
    // until a valid register arrives (anti brute-force).
    if (ws.data.tunnelBlocked === true && msg.kind !== 'tunnel-register') return;
    switch (msg.kind as string) {
      case 'tunnel-register': {
        const deviceId = msg.deviceId;
        if (typeof deviceId !== 'string' || deviceId === '') {
          err('bad-register', 'deviceId required');
          return;
        }
        const authKind = ws.data.authKind ?? 'open';
        if (authKind === 'device') {
          const bound = ws.data.boundDeviceId ?? '';
          const entry = ws.data.tokenHash ? this.deviceTokens.getByHash(ws.data.tokenHash) : null;
          const fail = (detail: string): void => {
            ws.data.tunnelBlocked = true;
            err('bad-register', detail);
          };
          if (!entry) {
            fail('invalid-token');
            return;
          }
          if (deviceId !== bound) {
            fail('device-mismatch');
            return;
          }
          const ok = verifyDeviceRegisterSignature({
            deviceId,
            ts: msg.ts,
            sigHex: msg.sig,
            pubKeyB64: entry.pubKeyB64,
            now: this.now(),
          });
          if (!ok) {
            fail(typeof msg.ts === 'number' ? 'bad-signature' : 'ts required');
            return;
          }
          ws.data.tunnelBlocked = false;
          this.tunnel.registerDevice(ws, deviceId);
          ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'tunnel-registered', deviceId }));
          // Delivers requests created while the daemon was offline.
          for (const p of this.tunnel.takeUnsent(deviceId)) {
            try {
              ws.send(
                JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-request', reqId: p.reqId, urlCode: p.urlCode, ua: p.ua, ip: p.ip }),
              );
            } catch {
              /* noop */
            }
          }
          return;
        }
        this.tunnel.registerDevice(ws, deviceId);
        ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'tunnel-registered', deviceId }));
        // Delivers requests created while the daemon was offline.
        for (const p of this.tunnel.takeUnsent(deviceId)) {
          try {
            ws.send(
              JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-request', reqId: p.reqId, urlCode: p.urlCode, ua: p.ua, ip: p.ip }),
            );
          } catch {
            /* noop */
          }
        }
        return;
      }
      case 'ui-publish': {
        const r = this.tunnel.publish(ws, msg.urlCode, msg.exp, (msg as Record<string, unknown>).lan);
        if ('error' in r) err(r.error);
        else ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-published', urlCode: msg.urlCode }));
        return;
      }
      case 'ui-decision': {
        const r = this.tunnel.decide(msg.reqId, msg.allow);
        if (r !== 'ok') err(r, typeof msg.reqId === 'string' ? msg.reqId : undefined);
        else {
          ws.send(
            JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-decision-ack', reqId: msg.reqId, allow: msg.allow }),
          );
        }
        return;
      }
      case 'ui-bind': {
        // New split-token flow: {urlCode, sid, secret} + legacy {sessionToken} for compat.
        // BOTH are bound (status returns sid+ticket and, once, the legacy sessionToken).
        // Post-approval LAN: `msg.lan` (with `code`) goes ONLY to the legacy bind
        // (single source; the sid binding never stores lan). No lan: compat intact.
        const m = msg as Record<string, unknown>;
        if (typeof m.sid === 'string' && (typeof m.secret === 'string' || typeof m.sessionToken === 'string')) {
          const secret = typeof m.secret === 'string' ? m.secret : m.sessionToken;
          const rSid = this.tunnel.bindSid(msg.urlCode, m.sid, secret, msg.exp, (msg as Record<string, unknown>).turn);
          if (rSid !== 'ok') { err(rSid); return; }
          // Optional legacy (same urlCode, different token): does not delete the sid (bind does not touch sidBindings).
          // Requires a token different from sid and secret so as not to create /t/<sid>/ with the public sid.
          if (typeof m.sessionToken === 'string' && m.sessionToken !== secret && m.sessionToken !== m.sid) {
            const rLeg = this.tunnel.bind(msg.urlCode, m.sessionToken, msg.exp, (msg as Record<string, unknown>).turn, (msg as Record<string, unknown>).lan);
            if (rLeg !== 'ok') { err(rLeg); return; }
          }
          ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-bound', urlCode: msg.urlCode, sid: m.sid }));
          return;
        }
        const r = this.tunnel.bind(msg.urlCode, msg.sessionToken, msg.exp, (msg as Record<string, unknown>).turn, (msg as Record<string, unknown>).lan);
        if (r !== 'ok') err(r);
        else ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-bound', urlCode: msg.urlCode }));
        return;
      }
      case 'ui-rebind': {
        // Re-announcement of a live daemon session (after reconnecting).
        // The socket is already authenticated (RELAY_TOKEN): the daemon asserts its
        // own sessions without needing the original code (already consumed).
        // New: {sid, secret?, exp} + legacy {sessionToken, exp} optional. Both are re-announced.
        const m = msg as Record<string, unknown>;
        if (typeof m.sid === 'string') {
          const r = this.tunnel.rebindSid(this.tunnel.socketDeviceId(ws), m.sid, m.secret ?? m.sessionToken, m.exp);
          if (r !== 'ok') { err(r); return; }
          // Optional legacy: only if it is a token different from the sid and the secret
          // (avoids creating /t/<sid>/ with the public sid).
          if (typeof m.sessionToken === 'string' && m.sessionToken !== m.secret && m.sessionToken !== m.sid && /^[0-9a-fA-F]{32,}$/.test(m.sessionToken)) {
            const rLeg = this.tunnel.rebind(this.tunnel.socketDeviceId(ws), m.sessionToken, m.exp);
            if (rLeg !== 'ok') { err(rLeg); return; }
          }
          ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-rebound', sid: m.sid }));
          return;
        }
        const r = this.tunnel.rebind(this.tunnel.socketDeviceId(ws), msg.sessionToken, msg.exp);
        if (r !== 'ok') err(r);
        else ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-rebound', sessionToken: msg.sessionToken }));
        return;
      }
      case 'ui-unbind': {
        const m = msg as Record<string, unknown>;
        if (typeof m.sid === 'string') {
          const ok = this.tunnel.unbindSid(m.sid);
          if (!ok) err('unknown-token');
          else ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-unbound', sid: m.sid }));
          return;
        }
        const ok = this.tunnel.unbind(msg.sessionToken);
        if (!ok) err('unknown-token');
        else ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-unbound', sessionToken: msg.sessionToken }));
        return;
      }
      case 'ui-unpublish': {
        const ok = this.tunnel.unpublish(msg.urlCode);
        if (!ok) err('unknown-code');
        else ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ui-unpublished', urlCode: msg.urlCode }));
        return;
      }
      case 'http-res': {
        const id = msg.id;
        if (typeof id !== 'string') return;
        const e = this.tunnel.takeHttp(id);
        if (!e) return;
        const headers: Record<string, string> = {};
        if (msg.headers && typeof msg.headers === 'object') {
          for (const [k, v] of Object.entries(msg.headers as Record<string, unknown>)) {
            if (typeof v === 'string') headers[k] = v;
          }
        }
        e.resolve({
          status: typeof msg.status === 'number' ? msg.status : 502,
          headers,
          bodyB64: typeof msg.bodyB64 === 'string' ? msg.bodyB64 : null,
        });
        return;
      }
      case 'ws-msg': {
        // Daemon → browser (bridge).
        if (typeof msg.id !== 'string' || typeof msg.dataB64 !== 'string') return;
        const bridge = this.tunnel.getBridge(msg.id);
        if (!bridge) return;
        const bytes = Buffer.from(msg.dataB64, 'base64');
        try {
          bridge.browser.send(msg.isBinary === true ? bytes : bytes.toString('utf8'));
        } catch {
          /* the bridge is cleaned up when the socket closes */
        }
        return;
      }
      case 'ws-close': {
        // Symmetric extension: the daemon can also close a bridge.
        if (typeof msg.id !== 'string') return;
        const bridge = this.tunnel.removeBridge(msg.id);
        if (bridge) {
          try {
            bridge.browser.close(1000, 'closed by daemon');
          } catch {
            /* noop */
          }
        }
        return;
      }
      case 'tunnel-ping': {
        // Daemon keepalive (~25 s): refreshes the liveness record and
        // replies `pong` so the daemon does not consider the
        // link dead. Without this, the LB cuts the idle socket (micro-cut →
        // heavy resync + hello storm).
        const id = this.tunnel.socketDeviceId(ws);
        if (id) this.tunnel.noteDeviceActivity(id);
        try {
          ws.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'tunnel-pong', ts: this.now() }));
        } catch {
          /* daemon down: cleaned up when the socket closes */
        }
        return;
      }
      case 'tunnel-pong': {
        // Reply to a relay ping (or echo): refreshes the record.
        const id = this.tunnel.socketDeviceId(ws);
        if (id) this.tunnel.noteDeviceActivity(id);
        return;
      }
      default:
        err('unknown-kind', String(msg.kind));
    }
  }

  private onTunnelBridgeOpen(ws: AnyWs, br: TunnelBridgeData): void {
    // The bridge may hang off a legacy session (`/t/<token>/`, `sessions` map)
    // or a split-token one (`/s/<sid>/`, `sidSessions` map): the bridge token
    // is sessionToken or sid depending on the upgrade route. Looking only at
    // `sessions` closed `/s/` bridges with 4401 even with a valid cookie.
    const legacy = this.tunnel.sessions.get(br.token);
    const sess = legacy ?? this.tunnel.sidSessions.get(br.token);
    if (!sess || (sess.exp !== 0 && sess.exp <= this.now())) {
      if (sess) {
        // Really expired: definitive 4401 (ask for a fresh QR).
        if (legacy) this.tunnel.expireSession(br.token);
        else this.tunnel.expireSidSession(br.token);
        try {
          ws.close(4401, 'expired');
        } catch {
          /* noop */
        }
        return;
      }
      // Unknown within the grace window: the daemon has not re-announced yet
      // (ui-rebind). 1013 = retryable; after the grace, definitive 4401.
      try {
        ws.close(this.withinUnknownTokenGrace() ? 1013 : 4401, this.withinUnknownTokenGrace() ? 'daemon offline, retry' : 'invalid token');
      } catch {
        /* noop */
      }
      return;
    }
    const daemon = this.tunnel.devices.get(sess.deviceId);
    if (!daemon) {
      try {
        ws.close(1013, 'daemon offline');
      } catch {
        /* noop */
      }
      return;
    }
    this.tunnel.addBridge(br.id, ws, sess.deviceId, br.token);
    try {
      daemon.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ws-open', id: br.id }));
    } catch {
      this.tunnel.removeBridge(br.id);
      try {
        ws.close(1011, 'daemon unreachable');
      } catch {
        /* noop */
      }
    }
  }

  private onTunnelBridgeMessage(ws: AnyWs, br: TunnelBridgeData, raw: string | Buffer): void {
    const bridge = this.tunnel.getBridge(br.id);
    if (!bridge) return; // unknown bridge: ignore the frame
    const bytes = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.from(raw);
    const daemon = this.tunnel.devices.get(bridge.deviceId);
    if (!daemon) {
      this.tunnel.removeBridge(br.id);
      try {
        ws.close(1013, 'daemon offline');
      } catch {
        /* noop */
      }
      return;
    }
    try {
      daemon.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          kind: 'ws-msg',
          id: br.id,
          dataB64: bytes.toString('base64'),
          isBinary: typeof raw !== 'string',
        }),
      );
    } catch {
      /* daemon down: cleaned up when the socket closes */
    }
  }

  private onTunnelBridgeClose(br: TunnelBridgeData): void {
    const entry = this.tunnel.removeBridge(br.id);
    if (!entry) return;
    const daemon = this.tunnel.devices.get(entry.deviceId);
    if (daemon) {
      try {
        daemon.send(JSON.stringify({ v: PROTOCOL_VERSION, kind: 'ws-close', id: br.id }));
      } catch {
        /* noop */
      }
    }
  }

  // ---- WS ----

  /** Validates minimal structure + size + expiry. The CLIENT validates the nonce/counter. */
  validate(raw: string): { ok: true; msg: WireMessage } | { ok: false; error: string } {
    if (Buffer.byteLength(raw, 'utf8') > MAX_MESSAGE_BYTES) {
      return { ok: false, error: 'too-large' };
    }
    let msg: WireMessage;
    try {
      msg = JSON.parse(raw) as WireMessage;
    } catch {
      return { ok: false, error: 'bad-json' };
    }
    if (typeof msg !== 'object' || msg === null) return { ok: false, error: 'bad-shape' };
    if (msg.v !== PROTOCOL_VERSION) return { ok: false, error: 'bad-version' };
    if (typeof msg.type !== 'string' || msg.type === '') return { ok: false, error: 'bad-type' };
    if (typeof msg.nonce !== 'string' || msg.nonce === '') return { ok: false, error: 'missing-nonce' };
    if (typeof msg.exp !== 'number' || !Number.isFinite(msg.exp)) {
      return { ok: false, error: 'missing-exp' };
    }
    if (msg.exp < this.now() - EXP_SKEW_MS) return { ok: false, error: 'expired' };
    return { ok: true, msg };
  }

  private handleSocketMessage(ws: AnyWs, raw: string): void {
    const ip = ws.data.ip;

    if (!this.wsLimiter.allow(`ws:${ip}`)) {
      this.rateLimitedWsControl++;
      ws.send(serverEnvelope(undefined, 'rate-limited', undefined, this.now()));
      return;
    }

    const res = this.validate(raw);
    if (!res.ok) {
      ws.send(serverEnvelope(undefined, res.error, undefined, this.now()));
      return;
    }
    const msg = res.msg;
    const type = msg.type as string;

    switch (type) {
      case 'register':
        this.onRegister(ws, msg);
        break;
      case 'request-pair':
        this.onRequestPair(ws, msg);
        break;
      case 'signal':
      case 'invite':
      case 'pair-accept':
        this.onRouted(ws, msg, type);
        break;
      case 'presence': {
        ws.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
            type: 'presence',
            to: (msg.from as string) ?? null,
            nonce: `srv-${this.now()}`,
            exp: this.now() + 60_000,
            payload: { online: this.onlineIds() },
          }),
        );
        break;
      }
      case 'ping':
        ws.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
            type: 'pong',
            to: (msg.from as string) ?? null,
            nonce: msg.nonce,
            exp: this.now() + 60_000,
          }),
        );
        break;
      default:
        ws.send(serverEnvelope(msg.from, 'unknown-type', type, this.now()));
    }
  }

  private onRegister(ws: AnyWs, msg: WireMessage): void {
    const payload = (msg.payload ?? {}) as { deviceId?: unknown; pubKey?: unknown; name?: unknown };
    const deviceId = typeof payload.deviceId === 'string' ? payload.deviceId : '';
    const pubKey = typeof payload.pubKey === 'string' ? payload.pubKey : '';
    if (!deviceId || !pubKey) {
      ws.send(serverEnvelope(msg.from, 'bad-register', 'payload.deviceId+pubKey required', this.now()));
      return;
    }
    if (typeof msg.from === 'string' && msg.from !== '' && msg.from !== deviceId) {
      ws.send(serverEnvelope(msg.from, 'bad-register', 'from != payload.deviceId', this.now()));
      return;
    }
    // Replaces old connections of the same deviceId.
    const prev = this.byDevice.get(deviceId);
    if (prev && prev !== ws) {
      try {
        prev.close();
      } catch {
        /* noop */
      }
      this.deviceByWs.delete(prev);
    }
    this.byDevice.set(deviceId, ws);
    this.deviceByWs.set(ws, deviceId);
    console.log(`[relay] register device=${devicePrefix(deviceId)} ip=${ws.data.ip} auth=${ws.data.authKind ?? 'open'}`);
    try {
      this.opts.store.upsert(deviceId, pubKey, typeof payload.name === 'string' ? payload.name : undefined);
    } catch (e) {
      // Best-effort like persistSession/pruneIdleDevices: the in-memory
      // registry is in charge and the client still receives `registered`; the failure
      // stays observable (bounded payload-free log + /stats counter).
      this.storeWriteErrors++;
      console.error(`[relay] store upsert failed device=${devicePrefix(deviceId)} ip=${ws.data.ip} ${errLogInfo(e)}`);
    }

    ws.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'registered',
        to: deviceId,
        nonce: `srv-${this.now()}`,
        exp: this.now() + 60_000,
        payload: { deviceId, online: true },
      }),
    );
    this.broadcastPresence(deviceId, true);
  }

  private onRequestPair(ws: AnyWs, msg: WireMessage): void {
    const payload = (msg.payload ?? {}) as { code?: unknown };
    const code = typeof payload.code === 'string' ? payload.code : '';
    const entry = code ? this.opts.pairing.consume(code) : null;
    if (!entry) {
      ws.send(serverEnvelope(msg.from, 'invalid-code', undefined, this.now()));
      return;
    }
    ws.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'paired',
        to: (msg.from as string) ?? null,
        nonce: `srv-${this.now()}`,
        exp: this.now() + 60_000,
        payload: { paired: true },
      }),
    );
  }

  /** invite / pair-accept / signal: opaque forwarding to `to`. No queue: offline => error. */
  private onRouted(ws: AnyWs, msg: WireMessage, type: string): void {
    const to = typeof msg.to === 'string' ? msg.to : '';
    if (!to) {
      ws.send(serverEnvelope(msg.from, 'missing-to', undefined, this.now()));
      return;
    }
    if (type === 'signal' && typeof msg.payloadEncrypted !== 'string') {
      ws.send(serverEnvelope(msg.from, 'missing-payload', 'signal needs payloadEncrypted', this.now()));
      return;
    }
    const target = this.byDevice.get(to);
    if (!target) {
      ws.send(serverEnvelope(msg.from, 'offline', to, this.now()));
      return;
    }
    // Byte-opaque forwarding: the same validated object is re-serialised, encryption uninspected.
    target.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type,
        from: msg.from ?? null,
        to,
        nonce: msg.nonce,
        exp: msg.exp,
        ...(msg.payload !== undefined ? { payload: msg.payload } : {}),
        ...(msg.payloadEncrypted !== undefined ? { payloadEncrypted: msg.payloadEncrypted } : {}),
      }),
    );
  }

  private handleSocketClose(ws: AnyWs): void {
    const openedAt = ws.data.openedAt;
    if (typeof openedAt === 'number') {
      const lifetimeMs = this.now() - openedAt;
      if (lifetimeMs < 2000) {
        console.log(
          `[relay] ws quick-close ip=${ws.data.ip} auth=${ws.data.authKind ?? 'open'} ` +
          `device=${devicePrefix(this.deviceByWs.get(ws) ?? ws.data.boundDeviceId)} lifetimeMs=${lifetimeMs}`,
        );
      }
    }
    const deviceId = this.deviceByWs.get(ws);
    if (deviceId) {
      this.deviceByWs.delete(ws);
      if (this.byDevice.get(deviceId) === ws) {
        this.byDevice.delete(deviceId);
        this.broadcastPresence(deviceId, false);
      }
    }
    if (ws.data.authKind === 'device' && ws.data.boundDeviceId) {
      const set = this.deviceSockets.get(ws.data.boundDeviceId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) this.deviceSockets.delete(ws.data.boundDeviceId);
      }
    }
    // Tunnel: when the socket drops, its publications and sessions are deleted.
    this.tunnel.removeSocket(ws);
  }

  private broadcastPresence(deviceId: string, online: boolean): void {
    const body = JSON.stringify({
      v: PROTOCOL_VERSION,
      type: 'presence',
      nonce: `srv-${this.now()}`,
      exp: this.now() + 60_000,
      payload: { deviceId, online },
    });
    for (const ws of this.byDevice.values()) {
      try {
        ws.send(body);
      } catch {
        /* noop */
      }
    }
  }
}
