/**
 * E2E relay WS client (presence + signalling).
 *
 * It speaks the relay protocol (`relay/src/relay.ts`):
 *
 *   → `{v:1, type:'register', from, nonce, exp, payload:{deviceId, pubKey}}`
 *   ← `{v:1, type:'registered', to, ...}`
 *   → `{v:1, type:'ping', ...}` every 25 s · ← `{v:1, type:'pong', ...}`
 *   ↔ `{v:1, type:'signal', from, to, nonce, exp, payloadEncrypted}` opaque.
 *   ← `{v:1, type:'presence', payload:{deviceId, online}}`
 *
 * The relay ONLY forwards opaque envelopes (`payloadEncrypted` E2E from
 * `crypto.ts`) and presence; it never sees plaintext (TLS != E2E).
 *
 * Config: `RELAY_URL`/`RELAY_TOKEN` from env, or `remote.relay.url` /
 * `remote.relay.token` in settings. By default it uses the public relay
 * (`public-relay.ts`); setting `remote.relay.url` to 'off'/'none'/'disabled'
 * → `disabled` (the rest of the remote module —local pairing by QR, policy— keeps
 * working). Exponential reconnect 1s→30s with jitter.
 * Only Bun's global `WebSocket`.
 */
import { DatabaseService } from '../db';
import { resolveRelayUrl, resolveRelayToken, withRelayToken, resolveDeviceToken, DEVICE_TOKEN_KEY, resolveProvisionToken } from './public-relay';
import { getRelaySigningKeys } from './identity';
import {
  RelayAuthTracker,
  ensureDeviceClaim,
  refreshDeviceClaim,
  defaultAuthDeps,
  type RelayAuthDeps,
  type RelayAuthState,
} from './relay-auth';

export type { RelayAuthState };

export type RelayStatus = 'disabled' | 'disconnected' | 'connecting' | 'connected';

/** E2E envelope decryptable by the receiver (contents of `payloadEncrypted`). */
export interface RelayEnvelopeMsg {
  type: 'envelope';
  to: string;
  from: string;
  nonce: string;
  ciphertext: string;
  ts: number;
  seq: number;
  v: 1;
}

type EnvelopeHandler = (env: RelayEnvelopeMsg) => void;
type StatusHandler = (status: RelayStatus) => void;

const HEARTBEAT_MS = 25_000;
const MAX_BACKOFF_MS = 30_000;
/**
 * Slow auth recovery retry (default 5 min, injectable for
 * tests). When the client is parked (`invalid-token`,
 * `auth-required`, `unreachable`) or the episode's only re-claim fails,
 * this timer retries ONE claim/connection per tick. No hot loop: at most
 * one attempt every `AUTH_RECOVERY_MS` per client (2 clients ⇒ 24/h, well below
 * the relay claim quota). Without this, a wipe of the relay database with a
 * claim failed in the window (e.g. relay still starting)
 * left the daemon parked forever and forced manual re-linking.
 */
const AUTH_RECOVERY_MS = 5 * 60_000;
const PROTOCOL_V = 1;
const ENVELOPE_TTL_MS = 60_000;

function randomNonce(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

type WireExtra = Record<string, unknown>;

export class RelayClient {
  private ws: WebSocket | null = null;
  private status: RelayStatus = 'disconnected';
  private backoffMs = 1000;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private rateRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private registered = false;
  private openedThisAttempt = false;
  private onEnvelopeCb: EnvelopeHandler | null = null;
  private onStatusCb: StatusHandler | null = null;
  private readonly auth = new RelayAuthTracker();
  private readonly authDeps: RelayAuthDeps;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  /** Minimum socket lifetime to consider the connection stable and reset the backoff. */
  private readonly stableSocketMs: number;
  /** Epoch ms of the last `onopen` (0 = not opened in this attempt). */
  private openedAtMs = 0;
  /** Auth recovery period (tests: short value). */
  private readonly authRecoveryMs: number;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Re-claim in flight (avoids overlapping the `onclose` one with the timer one). */
  private reclaimInFlight = false;

  constructor(
    private db: DatabaseService,
    private opts: { deviceId: string; publicKeyB64: string },
    authDeps?: Partial<RelayAuthDeps> & { backoffBaseMs?: number; backoffMaxMs?: number; authRecoveryMs?: number; stableSocketMs?: number },
  ) {
    const { backoffBaseMs, backoffMaxMs, authRecoveryMs, stableSocketMs, ...deps } = authDeps ?? {};
    this.backoffBaseMs = backoffBaseMs ?? 1000;
    this.backoffMaxMs = backoffMaxMs ?? MAX_BACKOFF_MS;
    this.stableSocketMs = stableSocketMs ?? 10_000;
    this.authRecoveryMs = authRecoveryMs ?? AUTH_RECOVERY_MS;
    const d = db;
    this.authDeps = defaultAuthDeps({
      getDeviceToken: () => resolveDeviceToken(d),
      setDeviceToken: (t) => {
        try {
          if (t) d.setSetting(DEVICE_TOKEN_KEY, t);
          else d.deleteSetting(DEVICE_TOKEN_KEY);
        } catch { /* noop */ }
      },
      getProvision: () => resolveProvisionToken(),
      getDeviceId: () => this.opts.deviceId,
      getPubKeyB64: () => {
        try { return getRelaySigningKeys(d).publicKeyB64; } catch { return ''; }
      },
      getMasterToken: () => {
        try { return this.relayToken(); } catch { return ''; }
      },
      ...deps,
    });
  }

  getState(): RelayStatus { return this.status; }

  /** Device-token link state (for `GET /status`). */
  getAuthState(): RelayAuthState { return this.auth.state; }

  onAuthState(cb: (s: RelayAuthState) => void): () => void { return this.auth.onChange(cb); }

  /** Is a device-token stored (linked)? Never exposes the value. */
  isDeviceLinked(): boolean {
    try { return !!this.authDeps.getDeviceToken(); } catch { return false; }
  }

  onEnvelope(cb: EnvelopeHandler): void { this.onEnvelopeCb = cb; }
  onStatus(cb: StatusHandler): void { this.onStatusCb = cb; }

  relayUrl(): string {
    return resolveRelayUrl(this.db);
  }
  relayToken(): string {
    return resolveRelayToken(this.db);
  }

  private setStatus(s: RelayStatus): void {
    this.status = s;
    try { this.onStatusCb?.(s); } catch { /* noop */ }
  }

  start(): void {
    this.closed = false;
    this.backoffMs = this.backoffBaseMs;
    if (!this.relayUrl()) {
      this.setStatus('disabled');
      return;
    }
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
    this.reconnectTimer = null;
    this.rateRetryTimer = null;
    this.recoveryTimer = null;
    this.reclaimInFlight = false;
    try { this.ws?.close(); } catch { /* noop */ }
    this.ws = null;
    this.registered = false;
    this.setStatus(this.relayUrl() ? 'disconnected' : 'disabled');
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
    if (r.rateLimited) {
      this.auth.set('rate-limited');
      this.setStatus('disconnected');
      this.scheduleRateRetry(r.retryAfterMs);
      return;
    }
    if (!r.proceed) {
      // auth-required / unreachable: parked, no hot loop. The recovery timer
      // will retry later (see scheduleAuthRecovery).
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
   * Deferred auth recovery: arms ONE tick at `authRecoveryMs` when the
   * state is parked (`invalid-token`, `auth-required`, `unreachable`).
   * Idempotent (if a timer already exists it does not re-arm) and self-cancelling on connect.
   * Each tick makes ONE single attempt (re-claim or re-bootstrap) and re-arms:
   * the slow cadence replaces "one re-claim per episode and park".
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
        // The relay may have come back: go through caps/claim again instead of spinning blindly.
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
        // With nothing to claim with: do not spin against 401s. Only the legacy
        // master fallback justifies a connect (the relay accepts it); if not even that
        // exists, re-arm and wait (provision only changes on restart).
        let master = '';
        try { master = this.authDeps.getMasterToken(); } catch { master = ''; }
        if (master) this.connect();
        this.scheduleAuthRecovery();
        return;
      }
      void this.reclaimAndReconnect().finally(() => this.scheduleAuthRecovery());
    }, this.authRecoveryMs);
  }

  private wire(type: string, payload?: unknown, extra?: WireExtra): Record<string, unknown> {
    return {
      v: PROTOCOL_V,
      type,
      from: this.opts.deviceId,
      nonce: randomNonce(),
      exp: Date.now() + ENVELOPE_TTL_MS,
      ...(payload !== undefined ? { payload } : {}),
      ...(extra ?? {}),
    };
  }

  private connect(): void {
    if (this.closed) return;
    const base = this.relayUrl();
    if (!base) { this.setStatus('disabled'); return; }
    // Device-token first; legacy master (`RELAY_TOKEN`) as fallback.
    let token = '';
    try { token = this.authDeps.getDeviceToken() || this.relayToken(); } catch { token = this.relayToken(); }
    const url = withRelayToken(base, token);
    if (!url) { this.setStatus('disabled'); return; }
    this.setStatus('connecting');
    this.registered = false;
    this.openedThisAttempt = false;
    this.openedAtMs = 0;
    try {
      this.ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws.onopen = () => {
      // Do NOT reset the backoff on open: a relay that accepts the upgrade and
      // dies instantly must not restart the countdown. The reset comes
      // with `registered` or after a stable socket (see scheduleReconnect).
      this.openedAtMs = Date.now();
      this.openedThisAttempt = true;
      this.auth.noteConnected();
      if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
      this.reclaimInFlight = false;
      // An open with a token is proof of life: the link is valid.
      if (this.auth.state !== 'ok' && this.auth.state !== 'unsupported') this.auth.set('ok');
      this.send(this.wire('register', { deviceId: this.opts.deviceId, pubKey: this.opts.publicKeyB64 }));
      this.startHeartbeat();
    };
    this.ws.onmessage = (ev: MessageEvent) => {
      try {
        this.handleServerMessage(JSON.parse(String(ev.data)));
      } catch { /* non-JSON message: ignore */ }
    };
    this.ws.onclose = () => {
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.ws = null;
      this.registered = false;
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
      try { this.ws?.close(); } catch { /* noop */ }
    };
  }

  /**
   * After 3 failed handshakes: ONE fresh re-claim and reconnect. With an
   * anti-overlap guard (the recovery timer may fire at the same time) and
   * re-arming of recovery if the claim does not cure it (the tick will retry it).
   */
  private async reclaimAndReconnect(): Promise<void> {
    if (this.closed || this.reclaimInFlight) return;
    this.reclaimInFlight = true;
    try {
      const url = this.relayUrl();
      if (!url) { this.setStatus('disabled'); return; }
      let r: Awaited<ReturnType<typeof refreshDeviceClaim>>;
      try {
        r = await refreshDeviceClaim(this.authDeps, url, this.auth);
      } catch {
        if (!this.closed) this.reconnectAfterFailedReclaim();
        return;
      }
      if (this.closed) return;
      if (r.rateLimited) {
        this.setStatus('disconnected');
        this.scheduleRateRetry(r.retryAfterMs);
        return;
      }
      if (r.refreshed) {
        // Fresh token: reconnect.
        this.connect();
        return;
      }
      // Unsuccessful claim: reconnect only if a stored token remains (it may have
      // been revalidated on the relay, e.g. restart with a persistent volume);
      // with no token there is nothing to retry over WS and it would spin against 401s:
      // the recovery timer will pick it up again at a slow cadence.
      if (!this.closed) this.reconnectAfterFailedReclaim();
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

  private handleServerMessage(msg: any): void {
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'registered':
        this.registered = true;
        this.backoffMs = this.backoffBaseMs;
        this.setStatus('connected');
        break;
      case 'signal': {
        // Opaque relay forwarding: payloadEncrypted is the E2E envelope.
        if (typeof msg.payloadEncrypted !== 'string') return;
        let env: any = null;
        try { env = JSON.parse(msg.payloadEncrypted); } catch { return; }
        if (!env || typeof env.nonce !== 'string' || typeof env.ciphertext !== 'string') return;
        try {
          this.onEnvelopeCb?.({
            type: 'envelope',
            to: typeof env.to === 'string' ? env.to : this.opts.deviceId,
            from: typeof env.from === 'string' ? env.from : String(msg.from ?? ''),
            nonce: env.nonce,
            ciphertext: env.ciphertext,
            ts: typeof env.ts === 'number' ? env.ts : 0,
            seq: typeof env.seq === 'number' ? env.seq : 0,
            v: 1,
          });
        } catch { /* the receiver validates and discards */ }
        break;
      }
      case 'presence':
        // Presence: exposed for panels that read it.
        (globalThis as any).__bundeckRelayPresence = msg;
        break;
      case 'pong':
      case 'paired':
        break; // heartbeat / confirmations with no local effect
      default:
        break; // server errors and future types: ignore without breaking
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      this.send(this.wire('ping'));
    }, HEARTBEAT_MS);
  }

  private scheduleReconnect(slow = false): void {
    if (this.closed) return;
    // Stable socket with no explicit registration: also resets. A close after
    // opening without reaching stable/registered counts as a failure (it scales).
    if (this.openedAtMs > 0 && Date.now() - this.openedAtMs >= this.stableSocketMs) this.backoffMs = this.backoffBaseMs;
    this.openedAtMs = 0;
    const jitter = Math.random() * 500;
    let wait = Math.min(this.backoffMs + jitter, this.backoffMaxMs);
    // Invalid token: fixed slow backoff (never spin against 401s).
    if (slow || this.auth.state === 'invalid-token') wait = this.backoffMaxMs;
    this.backoffMs = Math.min(this.backoffMs * 2, this.backoffMaxMs);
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

  sendEnvelope(to: string, envelope: Omit<RelayEnvelopeMsg, 'type' | 'to'> & { to?: string }): boolean {
    return this.send(this.wire('signal', undefined, {
      to,
      payloadEncrypted: JSON.stringify({
        to: envelope.to ?? to,
        from: this.opts.deviceId,
        nonce: envelope.nonce,
        ciphertext: envelope.ciphertext,
        ts: envelope.ts,
        seq: envelope.seq,
        v: 1,
      }),
    }));
  }

  /** Updates identity after `rotateKeys()` without recreating the client. */
  updateIdentity(deviceId: string, publicKeyB64: string): void {
    this.opts = { deviceId, publicKeyB64 };
    if (this.status === 'connected' || this.registered) {
      this.send(this.wire('register', { deviceId, pubKey: publicKeyB64 }));
    }
  }
}
