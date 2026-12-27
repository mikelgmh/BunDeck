/**
 * TUNNEL CLIENT: exposes the local web/API through the relay.
 *
 * Protocol (implemented by the relay in parallel; program against IT):
 * - On connect: `{v:1, kind:'tunnel-register', deviceId}` (and on every reconnect).
 * - Relay → daemon: `{kind:'ui-request', reqId, urlCode, ua, ip}` →
 *   queue of pending requests (max 20, TTL 120s) + local broadcast
 *   `ui-approval-requested` (topic `remote`) + log. It never decides on its own.
 * - Relay → daemon: `{kind:'http-req', id, method, path, headers, bodyB64}` →
 *   served against the LOCAL HTTP handler (the same function used by
 *   the daemon's `Bun.serve`: `http/handler.ts`) and answered with
 *   `{kind:'http-res', id, status, headers, bodyB64}`.
 * - Relay → daemon: `{kind:'ws-open', id}` / `{kind:'ws-msg', id, dataB64,
 *   isBinary}` / `{kind:'ws-close', id}` → bridge against the local WS MANAGER
 *   like one more local client (see `ws.ts`: `createTunnelClient`,
 *   `handleTunnelMessage`, `removeTunnelClient`).
 * - Daemon → relay: `{kind:'ui-publish', urlCode, exp, lan?}`,
 *   `{kind:'ui-unpublish', urlCode}`, `{kind:'ui-decision', reqId, allow}`,
 *   `{kind:'ui-bind', urlCode, sessionToken, exp}`,
 *   `{kind:'ui-unbind', sessionToken}`.
 *   `lan?` of `ui-publish` (LAN fast-path, backward-compatible: the old
 *   relay ignores it): ONLY reachability hints
 *   `{ips, port, apiPort, fp, dev}` WITHOUT `code`. The `code` (128-bit LAN invite)
 *   is generated on APPROVAL and travels in `ui-bind` (`lan?` with
 *   `{code, ips, port, apiPort, fp}`), which the relay delivers once in
 *   `status.approved.lan`. No `lan` at source if the host has no LAN IPs.
 *
 * If the tunnel is down or the remote UI is disabled
 * (`remote.ui.enabled`, default false): decisions are deny and
 * http-req are answered 503.
 *
 * Exponential reconnect 1s→30s with jitter: re-registers the tunnel + republishes
 * current codes.
 */

import { resolveRelayUrl, resolveRelayToken, withRelayToken, DEVICE_TOKEN_KEY, resolveProvisionToken } from './public-relay';
import { getRelaySigningKeys, signTunnelRegister } from './identity';
import {
  RelayAuthTracker,
  ensureDeviceClaim,
  refreshDeviceClaim,
  defaultAuthDeps,
  type RelayAuthDeps,
  type RelayAuthState,
} from './relay-auth';
import { RtcManager, buildTurnCreds } from './rtc';
import { UI_CODE_KEY, UI_SESSION_PREFIX, UI_UNBIND_PENDING_PREFIX } from './ui-policy';
import type { UiFastPathLan } from './ui-policy';
import { buildUiFastPathLan, readUiFastPathLan } from './ui-policy';

/** `lan` object of the extended `ui-publish` (re-export of the contract). */
export type UiPublishLan = UiFastPathLan;

/**
 * `lan` object as it travels on the `ui-publish` wire: ONLY reachability
 * hints (without `code`). The LAN invite (128 bits) NO longer travels
 * pre-approval (security fix: it was visible in the public waiting HTML
 * and allowed entering over LAN without approval). The `code` is generated
 * on APPROVAL and travels in `ui-bind` (only once, like the sessionToken).
 */
export type UiPublishLanWire = Omit<UiFastPathLan, 'code'>;

/** Removes `code` from the internal `lan` before sending it to the relay. */
export function toPublishLan(lan: UiFastPathLan): UiPublishLanWire {
  const { code: _code, ...hints } = lan;
  void _code;
  return hints;
}

export type TunnelStatus = 'disabled' | 'disconnected' | 'connecting' | 'connected';

export interface UiPendingRequest {
  reqId: string;
  urlCode: string;
  ua: string;
  ip: string;
  receivedAt: number;
  expiresAt: number;
}

export interface UiBinding {
  sessionToken: string;
  urlCode: string;
  exp: number;
  /** New split-token flow: public sid + secret (HttpOnly cookie). */
  sid?: string;
  secret?: string;
}

export type HttpHandler = (req: Request) => Promise<Response>;

/** Minimal interface of the WS manager the tunnel needs. */
export interface TunnelWsHost {
  broadcast: (event: string, payload: any, topic?: string) => void;
  createTunnelClient?: (tunnelId: string, send: (text: string) => void) => string;
  removeTunnelClient?: (tunnelId: string) => void;
  handleTunnelMessage?: (tunnelId: string, text: string) => void;
}

interface DbLike {
  getSetting: (key: string) => string | null;
  /** Optional: if present, the tunnel re-announces persisted sessions/codes on reconnect. */
  getAllSettings?: () => Record<string, string>;
  setSetting?: (key: string, value: string) => void;
  deleteSetting?: (key: string) => void;
  addLog?: (entry: { level: string; message: string; meta?: any; ts: number }) => void;
}

export const TUNNEL_PENDING_TTL_MS = 120_000;
export const TUNNEL_MAX_PENDING = 20;
export const TUNNEL_MAX_BODY_BYTES = 5 * 1024 * 1024;
export const TUNNEL_MAX_BACKOFF_MS = 30_000;
/**
 * WS keepalive daemon↔relay (~25 s): the intermediate LB/proxy cuts
 * idle sockets and every micro-cut triggered a heavy `resyncUiState` +
 * storm of hellos. The ping leaves from the daemon; the relay answers `pong`.
 * The `pong` (or an incoming `ping`) refreshes `lastPongAt`: proof of life
 * that prevents the periodic sweep from considering the registration dead.
 */
export const TUNNEL_KEEPALIVE_MS = 25_000;
/**
 * Slow auth recovery retry (default 5 min, injectable for
 * tests). Same policy as `relay-client.ts` (`AUTH_RECOVERY_MS`): when
 * the tunnel is parked (`invalid-token`, `auth-required`, `unreachable`)
 * each tick makes ONE single attempt and re-arms, with no hot loop. Without this, a
 * wipe of the relay database with the claim failed in the window left the
 * tunnel parked forever (the `/t/` and `/s/` did not revive on their own).
 */
export const TUNNEL_AUTH_RECOVERY_MS = 5 * 60_000;

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** Hop-by-hop headers: never forwarded to the local server or the relay. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function b64encodeBytes(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function b64encodeText(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

function b64decodeBytes(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function sanitizeRequestHeaders(input: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    const lk = k.toLowerCase();
    if (HOP_BY_HOP.has(lk)) continue;
    if (lk === 'content-length' || lk === 'host') continue;
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function sanitizeResponseHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((v, k) => {
    const lk = k.toLowerCase();
    if (HOP_BY_HOP.has(lk)) return;
    if (lk === 'transfer-encoding') return;
    out[k] = v;
  });
  return out;
}

/** Is the path servable by the tunnel? Only what the local server already serves. */
export function isAllowedTunnelPath(path: string): boolean {
  if (typeof path !== 'string' || !path.startsWith('/')) return false;
  if (path.includes('..') || path.includes('\0')) return false;
  // LAN webhooks: NEVER over relay/tunnel (they live only on the local network; the
  // api/webhooks.ts handler also rejects them with 403 if they arrive via
  // here: double veto, documented in that module).
  if (path === '/api/v1/webhooks' || path.startsWith('/api/v1/webhooks/')) return false;
  // Decodes %2e to catch `/%2e%2e/` and variants.
  try {
    const decoded = decodeURIComponent(path);
    if (decoded.includes('..') || decoded.includes('\0')) return false;
  } catch {
    return false; // path with invalid %: deny
  }
  // Fragment / control: deny.
  if (/[\r\n]/.test(path)) return false;
  return (
    path.startsWith('/api/') ||
    path === '/api' ||
    path.startsWith('/assets/') ||
    path === '/config' ||
    path === '/health' ||
    path === '/' ||
    path.startsWith('/_app/') || // frontend (vite/sveltekit) if it exists
    path.match(/^\/[^/]*\.(html|js|css|json|png|jpg|jpeg|svg|ico|woff2?|ttf|map|webp|mp3|wav|ogg)$/) !== null ||
    // Any other frontend route (SPA): let it pass through to the local handler,
    // which falls back to index.html just like locally.
    !path.startsWith('/api/') && !path.startsWith('/assets/')
  );
}

function randomSessionToken(): string {
  // 32 hex bytes with crypto (node:crypto, available in Bun).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { randomBytes } = require('node:crypto');
  return randomBytes(32).toString('hex');
}

function randomSid(): string {
  // 16 hex bytes (128 bits): public in the URL, it is not the secret.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { randomBytes } = require('node:crypto');
  return randomBytes(16).toString('hex');
}

export interface TunnelClientOpts {
  deviceId: string;
  /** URL override (tests). Otherwise, `RELAY_URL` env, `remote.relay.url` or the default public relay. */
  relayUrl?: string;
  now?: () => number;
  /**
   * Daemon→relay keepalive period (default 25 s). `0` disables it.
   * Injectable for tests (short interval + `send` stub = no real network).
   */
  keepaliveMs?: number;
  /** Reconnect backoff (tests): base and maximum in ms. */
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** Minimum socket lifetime to reset the backoff without registration (default 10 s). */
  stableSocketMs?: number;
  /** Auth recovery period (tests): default 5 min. */
  authRecoveryMs?: number;
}

/**
 * `tunnel-register` message:
 * - Sockets with a device-token (relay with `deviceAuth`): `{v, kind, deviceId,
 *   ts, sig}` with `sig` = detached-ed25519 hex over
 *   UTF-8(`${deviceId}|${ts}`) and a fresh `ts` (±5 min window on the relay).
 * - Legacy sockets (master-token or old relay): `{v, kind, deviceId}`.
 */
export function buildTunnelRegister(
  db: { getSetting: (k: string) => string | null; setSetting?: (k: string, v: string) => void },
  deviceId: string,
  opts?: { signed?: boolean; now?: number },
): Record<string, unknown> {
  const base: Record<string, unknown> = { v: 1, kind: 'tunnel-register', deviceId };
  if (!opts?.signed) return base;
  const ts = Math.floor(typeof opts?.now === 'number' ? opts.now : Date.now());
  try {
    const { sig } = signTunnelRegister(db as any, deviceId, ts);
    return { ...base, ts, sig };
  } catch {
    return base;
  }
}

export class TunnelClient {
  private ws: WebSocket | null = null;
  private status: TunnelStatus = 'disconnected';
  private backoffMs = 1000;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private statusCb: ((s: TunnelStatus) => void) | null = null;

  private pending = new Map<string, UiPendingRequest>();
  private published = new Map<string, { exp: number; lan?: UiPublishLan }>(); // urlCode -> {exp, lan?}
  private bindings = new Map<string, UiBinding>(); // sessionToken -> binding
  /** Active WS bridges: relayId -> { localClientId?, fallbackSubs? } */
  private bridges = new Map<string, { subs?: Set<string> }>();
  private patchedBroadcast: (() => void) | null = null;

  private httpHandler: HttpHandler | null = null;
  private now: () => number;
  private rtc: RtcManager | null = null;
  /** Keepalive period (injectable for tests). */
  private readonly keepaliveMs: number;
  /** Last ping sent / last pong (or incoming ping) seen. */
  private lastPingAt = 0;
  private lastPongAt = 0;
  /** Device-token auth (same rules as `relay-client.ts`). */
  private readonly auth = new RelayAuthTracker();
  private readonly authDeps: RelayAuthDeps;
  /** Does the relay require device-auth? (`null` = unreadable caps → legacy.) */
  private deviceAuthRequired: boolean | null = null;
  private openedThisAttempt = false;
  private rateRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly stableSocketMs: number;
  /** Epoch ms of the last `onopen` (0 = not opened in this attempt). */
  private openedAtMs = 0;
  /** Auth recovery period (tests: short value). */
  private readonly authRecoveryMs: number;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Re-claim in flight (avoids overlapping the `onclose` one with the timer one). */
  private reclaimInFlight = false;

  constructor(
    private db: DbLike,
    private wsManager: TunnelWsHost | null,
    private opts: TunnelClientOpts,
    authDeps?: Partial<RelayAuthDeps>,
  ) {
    this.now = opts.now ?? Date.now;
    this.keepaliveMs = opts.keepaliveMs ?? TUNNEL_KEEPALIVE_MS;
    this.reconnectBaseMs = opts.reconnectBaseMs ?? 1000;
    this.reconnectMaxMs = opts.reconnectMaxMs ?? TUNNEL_MAX_BACKOFF_MS;
    this.stableSocketMs = opts.stableSocketMs ?? 10_000;
    this.authRecoveryMs = opts.authRecoveryMs ?? TUNNEL_AUTH_RECOVERY_MS;
    const d = db;
    this.authDeps = defaultAuthDeps({
      getDeviceToken: () => {
        try { return (d.getSetting(DEVICE_TOKEN_KEY) ?? '') as string; } catch { return ''; }
      },
      setDeviceToken: (t) => {
        try {
          if (t) d.setSetting?.(DEVICE_TOKEN_KEY, t);
          else d.deleteSetting?.(DEVICE_TOKEN_KEY);
        } catch { /* noop */ }
      },
      getProvision: () => resolveProvisionToken(),
      getDeviceId: () => this.opts.deviceId,
      getPubKeyB64: () => {
        try { return getRelaySigningKeys(d as any).publicKeyB64; } catch { return ''; }
      },
      getMasterToken: () => {
        try { return resolveRelayToken(d as any); } catch { return ''; }
      },
      ...authDeps,
    });
  }

  // ---- state / config ----

  getState(): TunnelStatus {
    return this.status;
  }

  onStatus(cb: (s: TunnelStatus) => void): void {
    this.statusCb = cb;
  }

  setWsManager(m: TunnelWsHost | null): void {
    this.wsManager = m;
  }

  setHttpHandler(h: HttpHandler | null): void {
    this.httpHandler = h;
  }

  relayUrl(): string {
    if (this.opts.relayUrl) return this.opts.relayUrl;
    return resolveRelayUrl(this.db);
  }

  relayToken(): string {
    return resolveRelayToken(this.db);
  }

  /** Device-token link state (for `GET /status`). */
  getAuthState(): RelayAuthState { return this.auth.state; }

  onAuthState(cb: (s: RelayAuthState) => void): () => void { return this.auth.onChange(cb); }

  /** Is a device-token stored (linked)? Never exposes the value. */
  isDeviceLinked(): boolean {
    try { return !!this.authDeps.getDeviceToken(); } catch { return false; }
  }

  /** Remote UI enabled (`remote.ui.enabled`, default false). */
  isUiEnabled(): boolean {
    const v = (this.db.getSetting('remote.ui.enabled') ?? '').trim().toLowerCase();
    return v === '1' || v === 'true' || v === 'on' || v === 'yes';
  }

  isConnected(): boolean {
    return this.status === 'connected';
  }

  /** Can it serve requests? Tunnel connected + UI enabled. */
  isAvailable(): boolean {
    return this.isConnected() && this.isUiEnabled();
  }

  private setStatus(s: TunnelStatus): void {
    this.status = s;
    try {
      this.statusCb?.(s);
    } catch { /* noop */ }
  }

  // ---- lifecycle ----

  start(): void {
    this.closed = false;
    if (!this.relayUrl()) {
      this.setStatus('disabled');
      return;
    }
    this.startSweep();
    // A manual stop/start (e.g. URL change) reopens the episode:
    // the single claim is attempted again.
    this.auth.initialClaimDone = false;
    this.auth.rateRetryUsed = false;
    this.auth.resetFailures();
    void this.bootstrap();
  }

  stop(): void {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.rateRetryTimer) clearTimeout(this.rateRetryTimer);
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.reconnectTimer = null;
    this.rateRetryTimer = null;
    this.recoveryTimer = null;
    this.reclaimInFlight = false;
    this.heartbeatTimer = null;
    this.sweepTimer = null;
    try {
      this.rtc?.closeAll();
    } catch {
      /* noop */
    }
    // Clears virtual WS bridges.
    for (const id of [...this.bridges.keys()]) this.closeBridge(id);
    try {
      this.ws?.close();
    } catch { /* noop */ }
    this.ws = null;
    this.setStatus(this.relayUrl() ? 'disconnected' : 'disabled');
  }

  private startSweep(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = setInterval(() => this.purgeExpired(), 15_000);
  }

  /**
   * Startup gate: caps → single claim if the relay requires device-auth.
   * With no provision / claim disabled → parked (`auth-required`, no
   * hot loop). 429 → ONE retry after `retryAfterMs`.
   */
  private async bootstrap(isRetry = false): Promise<void> {
    if (this.closed) return;
    const url = this.relayUrl();
    if (!url) { this.setStatus('disabled'); return; }
    let r: Awaited<ReturnType<typeof ensureDeviceClaim>>;
    try {
      r = await ensureDeviceClaim(this.authDeps, url, this.auth, { isRetry });
    } catch {
      if (!this.closed) { this.setStatus('disconnected'); this.scheduleReconnect(); }
      return;
    }
    if (this.closed) return;
    this.deviceAuthRequired = r.deviceAuth;
    if (r.rateLimited) {
      this.auth.set('rate-limited');
      this.setStatus('disconnected');
      this.scheduleRateRetry(r.retryAfterMs);
      return;
    }
    if (!r.proceed) {
      this.setStatus('disconnected');
      this.scheduleAuthRecovery();
      return;
    }
    this.connect();
  }

  /** ONE retry of the claim after a 429; then it parks (backoff, no spinning). */
  private scheduleRateRetry(retryAfterMs?: number): void {
    if (this.closed || this.auth.rateRetryUsed) return;
    this.auth.rateRetryUsed = true;
    const wait = Math.min(Math.max(retryAfterMs ?? 60_000, 1000), 5 * 60_000);
    if (this.rateRetryTimer) clearTimeout(this.rateRetryTimer);
    this.rateRetryTimer = setTimeout(() => {
      this.rateRetryTimer = null;
      if (!this.closed) void this.bootstrap(true);
    }, wait);
  }

  /**
   * Deferred auth recovery (same policy as `relay-client.ts`):
   * ONE tick at `authRecoveryMs` when the state is parked
   * (`invalid-token`, `auth-required`, `unreachable`). Idempotent and
   * self-cancelling on connect; each tick makes ONE single attempt and re-arms.
   */
  private scheduleAuthRecovery(): void {
    if (this.closed || this.recoveryTimer) return;
    const s = this.auth.state;
    if (s !== 'invalid-token' && s !== 'auth-required' && s !== 'unreachable') return;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      if (this.closed) return;
      const st = this.auth.state;
      if (st === 'unreachable') {
        void this.bootstrap(true);
        this.scheduleAuthRecovery();
        return;
      }
      if (st !== 'invalid-token' && st !== 'auth-required') return;
      if (this.reclaimInFlight) { this.scheduleAuthRecovery(); return; }
      let stored = '';
      try { stored = this.authDeps.getDeviceToken(); } catch { stored = ''; }
      let provision = '';
      try { provision = this.authDeps.getProvision(); } catch { provision = ''; }
      if (!stored && !provision) {
        let master = '';
        try { master = this.authDeps.getMasterToken(); } catch { master = ''; }
        if (master) this.connect();
        this.scheduleAuthRecovery();
        return;
      }
      void this.reclaimAndReconnect().finally(() => this.scheduleAuthRecovery());
    }, this.authRecoveryMs);
  }

  private connect(): void {
    if (this.closed) return;
    const base = this.relayUrl();
    if (!base) {
      this.setStatus('disabled');
      return;
    }
    // Device-token first; legacy master (`RELAY_TOKEN`) as fallback.
    let token = '';
    try { token = this.authDeps.getDeviceToken() || this.relayToken(); } catch { token = this.relayToken(); }
    const url = withRelayToken(base, token);
    this.setStatus('connecting');
    this.openedThisAttempt = false;
    this.openedAtMs = 0;
    try {
      this.ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws.onopen = () => {
      // No reset on open (same as relay-client): the reset comes with
      // `tunnel-registered` or after a stable socket.
      this.openedAtMs = this.now();
      this.openedThisAttempt = true;
      this.auth.noteConnected();
      if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
      this.reclaimInFlight = false;
      if (this.auth.state !== 'ok' && this.auth.state !== 'unsupported') this.auth.set('ok');
      this.setStatus('connected');
      // Signed ONLY with a device-token on a relay with deviceAuth; on
      // master/open sockets the legacy form is sent (the relay ignores it on master).
      let hasDeviceToken = false;
      try { hasDeviceToken = !!this.authDeps.getDeviceToken(); } catch { hasDeviceToken = false; }
      this.send(buildTunnelRegister(this.db as any, this.opts.deviceId, {
        signed: this.deviceAuthRequired === true && hasDeviceToken,
        now: this.now(),
      }));
      // Keepalive: without periodic traffic the LB/proxy cuts the
      // idle socket (micro-cut → heavy resync + storm of hellos).
      this.startHeartbeat();
      // Republish current codes after every (re)connection: ONLY reachability
      // hints (WITHOUT `code`: the LAN invite no longer travels
      // pre-approval; it is generated on approval and goes in `ui-bind`).
      const now = this.now();
      for (const [urlCode, entry] of [...this.published.entries()]) {
        if (entry.exp <= now) {
          this.published.delete(urlCode);
          continue;
        }
        this.send({
          v: 1,
          kind: 'ui-publish',
          urlCode,
          exp: entry.exp,
          ...(entry.lan ? { lan: toPublishLan(entry.lan) } : {}),
        });
      }
      // Re-announce the persisted UI state (codes + sessions from settings):
      // without this, restarting the daemon invalidated all `/t/<token>/`
      // even though the session still had hours left (the relay deletes them when the
      // socket drops). With re-`bind`, the old link remains valid.
      try {
        this.resyncUiState();
      } catch { /* best-effort: the new one is approved the same way */ }
    };
    this.ws.onmessage = (ev: MessageEvent) => {
      try {
        const msg = JSON.parse(String(ev.data));
        void this.handleRelayMessage(msg);
      } catch { /* non-JSON message: ignore */ }
    };
    this.ws.onclose = () => {
      this.ws = null;
      this.stopHeartbeat();
      const opened = this.openedThisAttempt;
      this.openedThisAttempt = false;
      if (this.closed) return;
      if (opened) {
        this.auth.noteClosedAfterOpen();
        this.setStatus('disconnected');
        this.scheduleReconnect();
        return;
      }
      // Failed handshake (401 auth-required/invalid-token, network down…).
      let stored = '';
      try { stored = this.authDeps.getDeviceToken(); } catch { stored = ''; }
      const decision = this.auth.noteHandshakeFailure(!!stored);
      if (decision === 'reclaim') {
        this.setStatus('disconnected');
        void this.reclaimAndReconnect();
        return;
      }
      if (decision === 'invalid') this.auth.set('invalid-token');
      else if (decision === 'none' && !stored) {
        // Bare (no device or master): the failure resolves to `unreachable`.
        let master = '';
        try { master = this.authDeps.getMasterToken(); } catch { master = ''; }
        if (!master) this.auth.set('unreachable');
      }
      this.setStatus('disconnected');
      this.scheduleReconnect(decision === 'invalid');
      if (decision === 'invalid') this.scheduleAuthRecovery();
    };
    this.ws.onerror = () => {
      try {
        this.ws?.close();
      } catch { /* noop */ }
    };
  }

  /**
   * After 3 failed handshakes: ONE fresh re-claim and reconnect. With an
   * anti-overlap guard and re-arming of recovery if the claim does not cure it.
   */
  private async reclaimAndReconnect(): Promise<void> {
    if (this.closed || this.reclaimInFlight) return;
    this.reclaimInFlight = true;
    try {
      const url = this.relayUrl();
      if (!url) { this.setStatus('disabled'); return; }
      try {
        const r = await refreshDeviceClaim(this.authDeps, url, this.auth);
        if (this.closed) return;
        if (r.rateLimited) {
          this.setStatus('disconnected');
          this.scheduleRateRetry(r.retryAfterMs);
          return;
        }
        if (r.refreshed) {
          if (!this.closed) this.connect();
          return;
        }
        // Unsuccessful claim: reconnect only if a stored token remains (it may have
        // been revalidated on the relay); with no token the recovery tick picks it up.
        if (!this.closed) this.reconnectAfterFailedReclaim();
      } catch {
        if (!this.closed) this.reconnectAfterFailedReclaim();
        return;
      }
    } finally {
      this.reclaimInFlight = false;
      this.scheduleAuthRecovery();
    }
  }

  /**
   * After a failed re-claim: slow backoff if a stored token remains (it may
   * be revalidated), nothing if there is no token (the recovery tick handles it).
   */
  private reconnectAfterFailedReclaim(): void {
    this.auth.set('invalid-token');
    this.setStatus('disconnected');
    let stored = '';
    try { stored = this.authDeps.getDeviceToken(); } catch { stored = ''; }
    if (stored) this.scheduleReconnect(true);
  }

  private scheduleReconnect(slow = false): void {
    if (this.closed) return;
    if (this.openedAtMs > 0 && this.now() - this.openedAtMs >= this.stableSocketMs) this.backoffMs = this.reconnectBaseMs;
    this.openedAtMs = 0;
    const jitter = Math.random() * 500;
    let wait = Math.min(this.backoffMs + jitter, this.reconnectMaxMs);
    // Invalid token: fixed slow backoff (never spin against 401s).
    if (slow || this.auth.state === 'invalid-token') wait = this.reconnectMaxMs;
    this.backoffMs = Math.min(this.backoffMs * 2, this.reconnectMaxMs);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), wait);
  }

  send(obj: unknown): boolean {
    try {
      if (this.ws && (this.ws as WebSocket).readyState === WebSocket.OPEN) {
        (this.ws as WebSocket).send(JSON.stringify(obj));
        return true;
      }
    } catch { /* noop */ }
    return false;
  }

  // ---- keepalive daemon↔relay (~25 s) ----

  /** Last `pong` (or incoming `ping`) seen from the relay. */
  lastPongSeenAt(): number {
    return this.lastPongAt;
  }

  /** Last `ping` sent to the relay. */
  lastPingSentAt(): number {
    return this.lastPingAt;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (this.keepaliveMs <= 0) return;
    this.heartbeatTimer = setInterval(() => this.sendPing(), this.keepaliveMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  /** A ping to the relay; the `pong` refreshes the registration (see `lastPongAt`). */
  sendPing(): boolean {
    this.lastPingAt = this.now();
    return this.send({ v: 1, kind: 'tunnel-ping', ts: this.lastPingAt });
  }

  // ---- UI codes ----

  /**
   * Publishes a UI code on the relay (generated by another module).
   * `lan?` = paired LAN fast-path (backward-compatible: the old relay
   * ignores it). The FULL `lan` is kept in memory (with `code`: it is the local
   * DB); on the wire (`ui-publish`) only hints WITHOUT `code` go out (the invite
   * is generated/delivered on approval, in `ui-bind`). It is republished the same way
   * (hints) after every reconnection.
   */
  publishUiCode(urlCode: string, exp: number, lan?: UiPublishLan): void {
    this.published.set(urlCode, lan ? { exp, lan } : { exp });
    this.send({ v: 1, kind: 'ui-publish', urlCode, exp, ...(lan ? { lan: toPublishLan(lan) } : {}) });
  }

  /** Withdraws a UI code from the relay. */
  unpublishUiCode(urlCode: string): void {
    this.published.delete(urlCode);
    this.send({ v: 1, kind: 'ui-unpublish', urlCode });
  }

  /**
   * Marks the code as consumed so it is not republished on reconnect, without
   * sending ui-unpublish: the relay must keep it until it delivers the session
   * token to the browser that is already waiting.
   */
  consumeUiCode(urlCode: string): void {
    this.published.delete(urlCode);
  }

  publishedCodes(): Array<{ urlCode: string; exp: number; lan?: UiPublishLan }> {
    return [...this.published.entries()].map(([urlCode, entry]) => (
      entry.lan ? { urlCode, exp: entry.exp, lan: entry.lan } : { urlCode, exp: entry.exp }
    ));
  }

  /**
   * Re-announces to the relay the UI state persisted in settings after every
   * (re)connection:
   * - Current code (`remote.ui.code`): republish it if it is not already in
   *   memory (e.g. after restarting the daemon). Only hints WITHOUT `code`.
   * - Current sessions (`remote.ui.session.*`): re-emitted as
   *   `ui-rebind` (restores without needing the original code, already consumed).
   *   Revoked ones that have not yet expired are re-emitted as `ui-unbind`
   *   (covers revoking while the relay is down and reconnecting later).
   * Without this, any daemon restart (or micro-cut) left every
   * `/t/<token>/` at `401 invalid-token` until generating a new QR.
   * NOTE accepted degradation: the `lan` with `code` from the approve is one-shot
   * from `ui-bind` and is NOT re-emitted here or in `ui-rebind`; if the relay
   * restarts it is lost and the phone falls back to `/t/` or `/s/`.
   */
  /**
   * Reads only the settings under a prefix (`getSettingsByPrefix` bounded
   * by index; filtered full-dump fallback on old DBs/tests).
   * The previous resync did 2× `getAllSettings()` (full dump of the
   * table on every micro-cut); now there are 2 index-bounded reads.
   */
  private readPrefixedSettings(prefix: string): Record<string, string> {
    try {
      const anyDb = this.db as DbLike & { getSettingsByPrefix?: (p: string) => Record<string, string> };
      if (typeof anyDb.getSettingsByPrefix === 'function') return anyDb.getSettingsByPrefix(prefix);
      const all = typeof this.db.getAllSettings === 'function' ? this.db.getAllSettings() : {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(all)) {
        if (k.startsWith(prefix)) out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }

  resyncUiState(): { republishedCode: boolean; rebound: number; unbound: number } {
    const out = { republishedCode: false, rebound: 0, unbound: 0 };
    const now = this.now();
    // 1) Persisted current code.
    try {
      const raw = this.db.getSetting(UI_CODE_KEY);
      if (raw) {
        const code = JSON.parse(raw) as { urlCode?: unknown; exp?: unknown; expiresAt?: unknown };
        const urlCode = typeof code?.urlCode === 'string' ? code.urlCode : '';
        // `remote.ui.code` stores `expiresAt` (sessions use `exp`).
        const exp = typeof code?.expiresAt === 'number' ? code.expiresAt
          : typeof code?.exp === 'number' ? code.exp : 0;
        if (urlCode && Number.isFinite(exp) && exp > now && !this.published.has(urlCode)) {
          // Paired LAN fast-path (snapshot only: resync must not rotate the
          // LAN QR; if there is no current invite or no IPs, omit `lan`).
          // On the wire only hints WITHOUT `code` go out (the invite is delivered on
          // approval, in the one-shot `ui-bind`). The full
          // `lan` is kept in memory to republish the hints after reconnections.
          let lan: UiPublishLan | undefined;
          try {
            lan = readUiFastPathLan(this.db as any) as UiPublishLan | undefined;
          } catch { lan = undefined; }
          this.published.set(urlCode, lan ? { exp, lan } : { exp });
          this.send({ v: 1, kind: 'ui-publish', urlCode, exp, ...(lan ? { lan: toPublishLan(lan) } : {}) });
          out.republishedCode = true;
        }
      }
    } catch { /* no persisted code: nothing to republish */ }
    // 2) Persisted sessions (read bounded to the prefix, not a full dump).
    const sessions = this.readPrefixedSettings(UI_SESSION_PREFIX);
    for (const [k, v] of Object.entries(sessions)) {
      const token = k.slice(UI_SESSION_PREFIX.length);
      if (!/^[0-9a-fA-F]{16,}$/.test(token)) continue;
      let s: { exp?: unknown; revoked?: unknown; secret?: unknown; sid?: unknown };
      try {
        s = JSON.parse(v) as { exp?: unknown; revoked?: unknown };
      } catch {
        continue;
      }
      const exp = typeof s?.exp === 'number' ? s.exp : 0;
      if (exp !== 0 && (!Number.isFinite(exp) || exp <= now)) continue;
      if (s?.revoked === true) {
        // Revoked locally but the relay may not have heard about it (down when
        // revoking): best-effort retry, the relay ignores unknown things.
        this.bindings.delete(token);
        this.bindings.delete(`sid:${token}`);
        this.send({ v: 1, kind: 'ui-unbind', sessionToken: token });
        this.send({ v: 1, kind: 'ui-unbind', sid: token, sessionToken: token });
        out.unbound += 1;
        continue;
      }
      const secret = typeof s?.secret === 'string' && /^[0-9a-fA-F]{32,}$/.test(s.secret) ? s.secret : null;
      if (secret) {
        // Split-token session: re-announces ONLY sid+secret (no legacy sessionToken).
        // Sending sessionToken=sid would create a /t/<sid>/ with the public sid (a hole).
        this.bindings.set(token, { sessionToken: token, urlCode: '', exp, sid: token, secret });
        this.send({ v: 1, kind: 'ui-rebind', sid: token, secret, exp });
        out.rebound += 1;
        continue;
      }
      this.bindings.set(token, { sessionToken: token, urlCode: '', exp });
      this.send({ v: 1, kind: 'ui-rebind', sessionToken: token, exp });
      out.rebound += 1;
    }
    // 3) Revocation tombstones: re-emits ui-unbind even if the session row
    // no longer exists (revoking while the relay was down). Idempotent.
    // (read bounded to the prefix, not a second full dump).
    const tombstones = this.readPrefixedSettings(UI_UNBIND_PENDING_PREFIX);
    for (const [k, v] of Object.entries(tombstones)) {
      const token = k.slice(UI_UNBIND_PENDING_PREFIX.length);
      if (!/^[0-9a-fA-F]{16,}$/.test(token)) continue;
      const exp = Number(v);
      if (exp === 0) {
        // Perennial tombstone: the revoked session never expired; the unbind
        // is re-emitted on every reconnection (the relay ignores unknown things).
        this.bindings.delete(token);
        this.send({ v: 1, kind: 'ui-unbind', sessionToken: token });
        out.unbound += 1;
        continue;
      }
      if (!Number.isFinite(exp) || exp <= now) {
        try { this.db.deleteSetting?.(k); } catch { /* noop */ }
        continue;
      }
      this.bindings.delete(token);
      this.send({ v: 1, kind: 'ui-unbind', sessionToken: token });
      out.unbound += 1;
    }
    return out;
  }

  // ---- pending ui-request ----

  pendingCount(): number {
    this.purgeExpired();
    return this.pending.size;
  }

  getPending(): UiPendingRequest[] {
    this.purgeExpired();
    return [...this.pending.values()];
  }

  private purgeExpired(): void {
    const now = this.now();
    for (const [k, v] of [...this.pending.entries()]) {
      if (v.expiresAt <= now) this.pending.delete(k);
    }
  }

  private enqueuePending(entry: UiPendingRequest): void {
    this.purgeExpired();
    // FIFO eviction if the maximum is exceeded.
    while (this.pending.size >= TUNNEL_MAX_PENDING) {
      const oldest = this.pending.keys().next().value as string | undefined;
      if (!oldest) break;
      this.pending.delete(oldest);
    }
    this.pending.set(entry.reqId, entry);
  }

  /**
   * Approves/denies a pending request. If the tunnel is down or the remote
   * UI is disabled, the decision is deny even if allow is requested.
   * On approval it generates a legacy sessionToken (32 hex bytes) + sid (16 bytes) +
   * secret (32 bytes) and emits ui-bind with both (compat: old relays use
   * sessionToken, new relays prefer sid+secret and never expose the
   * secret in the URL).
   * It also generates the LAN invite (`buildUiFastPathLan`: reuses the current one
   * with >60 s of life left or creates a fresh one) and includes it in the `ui-bind`
   * (`lan: {code, ips, port, apiPort, fp}`), ONLY ONCE like the
   * sessionToken: it is the only moment when the `code` travels to the relay
   * (pre-approval only hints WITHOUT code go out). No `lan` if the host has
   * no LAN IPs or the public identity fails.
   * Includes ephemeral TURN credentials if TURN_SECRET is configured
   * (for WebRTC P2P; the relay delivers them on the first approved poll).
   */
  decideUiRequest(reqId: string, allow: boolean, exp?: number): { ok: boolean; allowed: boolean; sessionToken?: string; sid?: string; secret?: string; lan?: UiFastPathLan; error?: string } {
    const entry = this.pending.get(reqId);
    if (!entry) return { ok: false, allowed: false, error: 'reqId desconocido o expirado' };
    if (entry.expiresAt <= this.now()) {
      this.pending.delete(reqId);
      return { ok: false, allowed: false, error: 'reqId expirado' };
    }
    this.pending.delete(reqId);
    const effectiveAllow = allow && this.isAvailable();
    this.send({ v: 1, kind: 'ui-decision', reqId, allow: effectiveAllow });
    if (!effectiveAllow) return { ok: true, allowed: false };
    const sessionToken = randomSessionToken();
    const sid = randomSid();
    const secret = randomSessionToken();
    const bindExp = exp ?? this.now() + 24 * 3600 * 1000;
    this.bindings.set(sessionToken, { sessionToken, urlCode: entry.urlCode, exp: bindExp, sid, secret });
    this.bindings.set(`sid:${sid}`, { sessionToken, urlCode: entry.urlCode, exp: bindExp, sid, secret });
    const turn = buildTurnCreds(sessionToken);
    // LAN invite post-approval (best-effort: with no IPs there is no `lan`).
    let lan: UiFastPathLan | undefined;
    try {
      lan = buildUiFastPathLan(this.db as any);
    } catch { lan = undefined; }
    this.send({
      v: 1,
      kind: 'ui-bind',
      urlCode: entry.urlCode,
      sessionToken,
      sid,
      secret,
      exp: bindExp,
      ...(turn ? { turn } : {}),
      ...(lan ? { lan } : {}),
    });
    return { ok: true, allowed: true, sessionToken, sid, secret, ...(lan ? { lan } : {}) };
  }

   /** Revokes a UI session (emits legacy ui-unbind + sid). Accepts a legacy token or sid. */
  revokeUiSession(sessionToken: string): boolean {
    const key = String(sessionToken ?? '');
    let existed = false;
    const byToken = this.bindings.get(key);
    if (byToken) {
      existed = true;
      this.bindings.delete(key);
      if (byToken.sid) this.bindings.delete(`sid:${byToken.sid}`);
      this.send({ v: 1, kind: 'ui-unbind', sessionToken: byToken.sessionToken });
      if (byToken.sid) this.send({ v: 1, kind: 'ui-unbind', sid: byToken.sid, sessionToken: byToken.sid });
    }
    // Lookup by sid (the panel revokes by prefix: it may be sid or legacy).
    for (const [k, b] of [...this.bindings]) {
      if (b.sid === key || b.sessionToken === key) {
        existed = true;
        this.bindings.delete(k);
        if (b.sid) {
          this.bindings.delete(`sid:${b.sid}`);
          this.send({ v: 1, kind: 'ui-unbind', sid: b.sid, sessionToken: b.sid });
        }
        this.send({ v: 1, kind: 'ui-unbind', sessionToken: b.sessionToken });
      }
    }
    // Durable tombstone: if the relay is down the send is lost, but
      // resyncUiState re-emits it on reconnect (see UI_UNBIND_PENDING_PREFIX).
      // Only if the session exists in settings (avoids orphan tombstones from
      // ephemeral test tokens that were never persisted).
    try {
      const anyDb = this.db as unknown as { setSetting?: (k: string, v: string) => void; getSetting?: (k: string) => string | null };
      if (typeof anyDb?.setSetting === 'function') {
        let exp: number | null = null;
        try {
          const raw = anyDb.getSetting?.(`remote.ui.session.${sessionToken}`);
          if (!raw) throw new Error('sin sesión persistida');
          exp = Number((JSON.parse(raw) as { exp?: unknown })?.exp ?? NaN);
        } catch { exp = null; }
        if (exp !== null && Number.isFinite(exp) && (exp === 0 || exp > this.now())) {
          try { anyDb.setSetting(`remote.ui.unbind-pending.${sessionToken}`, String(exp)); } catch { /* noop */ }
        }
      }
    } catch { /* noop */ }
    this.send({ v: 1, kind: 'ui-unbind', sessionToken });
    return existed;
  }

  bindingsCount(): number {
    return this.bindings.size;
  }

  // ---- relay messages ----

  private async handleRelayMessage(msg: any): Promise<void> {
    if (!msg || typeof msg.kind !== 'string') return;
    switch (msg.kind) {
      case 'tunnel-registered':
        // OK protocol registration: the backoff returns to the base.
        this.backoffMs = this.reconnectBaseMs;
        break;
      case 'tunnel-ping':
        // The relay can also ping: any activity proves life
        // and is answered so its sweep does not purge the registration.
        this.lastPongAt = this.now();
        this.send({ v: 1, kind: 'tunnel-pong', ts: this.now() });
        break;
      case 'tunnel-pong':
        // Answer to our keepalive: refreshes the liveness registration.
        this.lastPongAt = this.now();
        break;
      case 'ui-request':
        this.onUiRequest(msg);
        break;
      case 'http-req':
        await this.onHttpReq(msg);
        break;
      case 'ws-open':
        this.onWsOpen(msg);
        break;
      case 'ws-msg':
        this.onWsMsg(msg);
        break;
      case 'ws-close':
        this.onWsClose(msg);
        break;
      case 'error': {
        // The relay discards due to rate-limit with `{kind:'error',
        // error:'rate-limited'}`. Before, it was ignored in `default:break` and the
        // only symptom was a request hanging until the 504. Visible warning:
        // console + log + broadcast for the UI.
        const errCode = String((msg as { error?: unknown }).error ?? '');
        if (errCode === 'rate-limited') {
          const detail = `relay rate-limited: el relay descartó tráfico de este daemon (rate-limit WS)`;
          try {
            console.warn(`[remote-tunnel] ${detail}`);
          } catch { /* noop */ }
          try {
            this.db.addLog?.({ level: 'warn', message: `[remote-tunnel] ${detail}`, meta: { remote: true, tunnel: true }, ts: this.now() });
          } catch { /* noop */ }
          try {
            this.wsManager?.broadcast?.('tunnel-rate-limited', { ts: this.now() }, 'remote');
          } catch { /* noop */ }
        }
        break;
      }
      default:
        break; // other kinds (E2E envelope, presence…): handled by RelayClient
    }
  }

  private onUiRequest(msg: any): void {
    const reqId = String(msg.reqId ?? '');
    const urlCode = String(msg.urlCode ?? '');
    if (!reqId || !urlCode) return;
    const now = this.now();
    this.enqueuePending({
      reqId,
      urlCode,
      ua: String(msg.ua ?? ''),
      ip: String(msg.ip ?? ''),
      receivedAt: now,
      expiresAt: now + TUNNEL_PENDING_TTL_MS,
    });
    try {
      this.db.addLog?.({
        level: 'info',
        message: `[remote-tunnel] ui-request ${reqId} (${urlCode})`,
        meta: { remote: true, tunnel: true, reqId, urlCode, ua: String(msg.ua ?? ''), ip: String(msg.ip ?? '') },
        ts: now,
      });
    } catch { /* noop */ }
    try {
      this.wsManager?.broadcast?.(
        'ui-approval-requested',
        { reqId, urlCode, ua: String(msg.ua ?? ''), ip: String(msg.ip ?? ''), ts: now },
        'remote',
      );
    } catch { /* noop */ }
  }

  private httpUnavailable(id: string, status = 503): void {
    this.send({
      v: 1,
      kind: 'http-res',
      id,
      status,
      headers: { 'content-type': 'application/json' },
      bodyB64: b64encodeText(JSON.stringify({ error: 'tunnel unavailable' })),
    });
  }

  private async onHttpReq(msg: any): Promise<void> {
    const id = String(msg.id ?? '');
    if (!id) return;
    // Tunnel down or UI disabled → 503 (contract).
    if (!this.isAvailable() || !this.httpHandler) {
      this.httpUnavailable(id, 503);
      return;
    }
    const method = String(msg.method ?? 'GET').toUpperCase();
    const path = String(msg.path ?? '/');
    if (!ALLOWED_METHODS.has(method)) {
      this.send({ v: 1, kind: 'http-res', id, status: 405, headers: {}, bodyB64: b64encodeText('method not allowed') });
      return;
    }
    if (!isAllowedTunnelPath(path)) {
      this.send({ v: 1, kind: 'http-res', id, status: 403, headers: {}, bodyB64: b64encodeText('forbidden') });
      return;
    }
    // Body: 413 if it exceeds 5MB.
    let bodyBytes: Uint8Array | null = null;
    if (typeof msg.bodyB64 === 'string' && msg.bodyB64.length > 0) {
      try {
        bodyBytes = b64decodeBytes(msg.bodyB64);
      } catch {
        this.send({ v: 1, kind: 'http-res', id, status: 400, headers: {}, bodyB64: b64encodeText('bad body') });
        return;
      }
      if (bodyBytes.byteLength > TUNNEL_MAX_BODY_BYTES) {
        this.send({ v: 1, kind: 'http-res', id, status: 413, headers: {}, bodyB64: b64encodeText('body too large') });
        return;
      }
    }
    const headers = sanitizeRequestHeaders(msg.headers as Record<string, string> | undefined);
    try {
      const init: RequestInit = { method, headers };
      if (bodyBytes && method !== 'GET' && method !== 'HEAD') {
        init.body = bodyBytes as unknown as BodyInit;
      }
      // Fictitious local host: the handler only looks at path/method/headers/body.
      const localReq = new Request(`http://127.0.0.1${path}`, init);
      const res = await this.httpHandler(localReq);
      const resBuf = new Uint8Array(await res.arrayBuffer());
      this.send({
        v: 1,
        kind: 'http-res',
        id,
        status: res.status,
        headers: sanitizeResponseHeaders(res.headers),
        bodyB64: b64encodeBytes(resBuf),
      });
    } catch (e) {
      this.send({
        v: 1,
        kind: 'http-res',
        id,
        status: 500,
        headers: {},
        bodyB64: b64encodeText(e instanceof Error ? e.message : 'internal error'),
      });
    }
  }

  // ---- WS bridge ----

  private ensureBroadcastPatch(): void {
    const mgr: any = this.wsManager;
    if (!mgr || typeof mgr.broadcast !== 'function') return;
    if (mgr.__tunnelPatched) return;
    const orig = mgr.broadcast.bind(mgr);
    const self = this;
    mgr.broadcast = function (event: string, payload: any, topic?: string) {
      try {
        orig(event, payload, topic);
      } catch { /* noop */ }
      // Forwards to the tunnel bridges subscribed to the topic (or, with no topic: all).
      for (const [id, b] of self.bridges) {
        try {
          if (topic && b.subs && !b.subs.has(topic)) continue;
          const text = JSON.stringify({ type: event, payload });
          if (mgr.createTunnelClient && self.bridges.has(id)) {
            // With the native API the broadcast already arrived via `clients`; avoid duplicating.
            continue;
          }
          self.send({ v: 1, kind: 'ws-msg', id, dataB64: b64encodeText(text), isBinary: false });
        } catch { /* noop */ }
      }
    };
    mgr.__tunnelPatched = true;
    this.patchedBroadcast = () => {
      try {
        if (mgr.__tunnelPatched) {
          mgr.broadcast = orig;
          delete mgr.__tunnelPatched;
        }
      } catch { /* noop */ }
    };
  }

  private onWsOpen(msg: any): void {
    const id = String(msg.id ?? '');
    if (!id) return;
    // With no UI enabled no bridges are opened (but the open/close cycle is answered).
    if (!this.isUiEnabled()) return;
    if (this.bridges.has(id)) this.closeBridge(id);
    const mgr: any = this.wsManager;
    if (mgr && typeof mgr.createTunnelClient === 'function') {
      try {
        mgr.createTunnelClient(id, (text: string) => {
          this.send({ v: 1, kind: 'ws-msg', id, dataB64: b64encodeText(text), isBinary: false });
        });
        this.bridges.set(id, {});
        return;
      } catch { /* falls through to the fallback */ }
    }
    // Fallback (fake managers without the native API): internal subs + broadcast patch.
    this.ensureBroadcastPatch();
    this.bridges.set(id, { subs: new Set() });
  }

  private rtcManager(): RtcManager | null {
    try {
      if ((process.env.RTC_ENABLED ?? '1').trim().toLowerCase() === '0') return null;
    } catch {
      /* noop */
    }
    if (!this.rtc) {
      if (!this.httpHandler) return null;
      this.rtc = new RtcManager({
        handleApi: (req) => this.httpHandler!(req),
        wsManager: this.wsManager,
        db: this.db,
      });
    } else {
      // Refreshes live deps (httpHandler/wsManager may be injected late).
      try {
        (this.rtc as unknown as { deps: unknown }).deps = {
          handleApi: (req: Request) => this.httpHandler!(req),
          wsManager: this.wsManager,
          db: this.db,
        };
      } catch {
        /* noop */
      }
    }
    return this.rtc;
  }

  private onWsMsg(msg: any): void {
    const id = String(msg.id ?? '');
    if (!id || !this.bridges.has(id)) return;
    let text: string;
    try {
      if (typeof msg.dataB64 !== 'string') return;
      const bytes = b64decodeBytes(msg.dataB64);
      text = Buffer.from(bytes).toString('utf8');
    } catch {
      return;
    }
    // WebRTC signalling over the same bridge (does not pass to the wsManager).
    try {
      const probe = JSON.parse(text) as { type?: unknown; payload?: unknown };
      if (probe?.type === 'rtc-offer' || probe?.type === 'rtc-ice') {
        void this.onRtcSignal(id, probe as { type: string; payload?: Record<string, unknown> });
        return;
      }
      if (probe?.type === 'rtc-ping') {
        this.send({ v: 1, kind: 'ws-msg', id, dataB64: b64encodeText(JSON.stringify({ type: 'rtc-pong' })), isBinary: false });
        return;
      }
    } catch {
      /* not JSON: continue to the wsManager */
    }
    const mgr: any = this.wsManager;
    if (mgr && typeof mgr.handleTunnelMessage === 'function') {
      try {
        mgr.handleTunnelMessage(id, text);
      } catch { /* noop */ }
      return;
    }
    // Fallback: handles subscribe/unsubscribe locally; the rest is
    // re-emitted as a local best-effort broadcast.
    try {
      const parsed = JSON.parse(text) as { type?: string; payload?: any };
      const bridge = this.bridges.get(id);
      if (parsed?.type === 'subscribe' && bridge?.subs) {
        const topics = parsed?.payload?.topics;
        if (Array.isArray(topics)) for (const t of topics) if (typeof t === 'string') bridge.subs.add(t);
        this.send({ v: 1, kind: 'ws-msg', id, dataB64: b64encodeText(JSON.stringify({ type: 'subscribed', payload: { topics } })), isBinary: false });
        return;
      }
      if (parsed?.type === 'unsubscribe' && bridge?.subs) {
        const topics = parsed?.payload?.topics;
        if (Array.isArray(topics)) for (const t of topics) bridge.subs.delete(t);
        return;
      }
    } catch { /* noop */ }
  }

  private async onRtcSignal(id: string, parsed: { type: string; payload?: Record<string, unknown> }): Promise<void> {
    const mgr = this.rtcManager();
    if (!mgr) return;
    if (parsed.type === 'rtc-offer') {
      const sdp = typeof parsed.payload?.sdp === 'string' ? (parsed.payload.sdp as string) : '';
      const res = await mgr.handleOffer(id, sdp);
      if ('sdp' in res) {
        this.send({ v: 1, kind: 'ws-msg', id, dataB64: b64encodeText(JSON.stringify({ type: 'rtc-answer', payload: { sdp: res.sdp } })), isBinary: false });
      } else {
        this.send({ v: 1, kind: 'ws-msg', id, dataB64: b64encodeText(JSON.stringify({ type: 'rtc-answer', payload: { error: res.error } })), isBinary: false });
      }
      return;
    }
    if (parsed.type === 'rtc-ice') {
      await mgr.handleIce(id, parsed.payload?.candidate);
      return;
    }
  }

  private onWsClose(msg: any): void {
    const id = String(msg.id ?? '');
    if (!id) return;
    this.closeBridge(id);
  }

  private closeBridge(id: string): void {
    this.bridges.delete(id);
    try {
      this.rtc?.close(id);
    } catch {
      /* noop */
    }
    try {
      (this.wsManager as any)?.removeTunnelClient?.(id);
    } catch { /* noop */ }
  }

  bridgeCount(): number {
    return this.bridges.size;
  }

  /**
   * Closes the RTC peers (direct P2P) of a revoked session. Without this, an
   * already-established DataChannel kept operating after revocation: validation
   * only happened on the initial `hello`, not on later `api-req`/`sub`.
   */
  closeRtcForToken(sessionToken: string): number {
    try {
      return this.rtc?.closeBySessionToken?.(String(sessionToken ?? '')) ?? 0;
    } catch {
      return 0;
    }
  }
}
