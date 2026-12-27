/**
 * relay-auth.ts — Relay link state + claim orchestration.
 *
 * Shared by `relay-client.ts` (E2E signalling) and `tunnel.ts` (UI
 * tunnel): both open their own WS against the same relay and follow the same
 * rules (see the contract in `device-claim.ts`):
 *
 * - Startup: if the relay advertises `deviceAuth` (caps) and there is no stored deviceToken
 *   → ONE claim before the first connect. With no provision or with
 *   claim disabled → `auth-required` parked (no hot loop).
 *   EXCEPTION: `claim-disabled` (503: open/dev relay with no provision
 *   configured) is NOT an error → proceed BARE with no token (the usual
 *   open-relay behaviour); the state resolves on connect (`ok`) or
 *   on handshake failure (`unreachable`).
 * - Consecutive failed handshakes (`onclose` with no prior `onopen`): after 3
 *   with a stored token → ONE re-claim (fresh: if the claim returns the same
 *   value it is rotated); if it keeps failing → `invalid-token` + slow backoff.
 *   On top of that there is a slow recovery timer (5 min, see
 *   `scheduleAuthRecovery` in `relay-client.ts`/`tunnel.ts`): each tick makes
 *   ONE attempt (re-claim or re-bootstrap) and re-arms, with no hot loop. Without this
 *   timer, a wipe of the relay database with the claim failed in the window
 *   left the daemon parked forever (manual re-linking).
 *   With no token at all (bare) → `unreachable` (no hot loop).
 * - Claim 429 → `rate-limited` + ONE retry after `retryAfterMs`.
 *
 * The state is exposed as-is in `GET /api/v1/remote/status` (`relay.auth`
 * + `relay.deviceLinked`): it is derived from what was observed, never invented.
 */

import {
  claimDeviceToken,
  rotateDeviceToken,
  fetchRelayCaps,
  secretsEqual,
  type ClaimArgs,
  type ClaimResult,
} from './device-claim';

export type RelayAuthState =
  | 'ok'
  | 'auth-required'
  | 'invalid-token'
  | 'rate-limited'
  | 'unreachable'
  | 'unsupported';

export interface RelayAuthDeps {
  getDeviceToken: () => string;
  setDeviceToken: (token: string) => void;
  getProvision: () => string;
  getDeviceId: () => string;
  /** ed25519 public key (raw 32B b64) from `getRelaySigningKeys`. */
  getPubKeyB64: () => string;
  /** Legacy master (`RELAY_TOKEN`): the relay accepts it as a trusted
   *  socket even if it advertises deviceAuth; used as a fallback if the claim
   *  fails (never for signing: the signed register requires a device-token). */
  getMasterToken: () => string;
  fetchCaps: (relayWsUrl: string) => Promise<import('./device-claim').CapsResult>;
  claim: (args: ClaimArgs) => Promise<ClaimResult>;
  rotate: (args: { relayUrl: string; deviceToken: string }) => Promise<ClaimResult>;
}

export function defaultAuthDeps(overrides?: Partial<RelayAuthDeps>): RelayAuthDeps {
  return {
    getDeviceToken: () => '',
    setDeviceToken: () => {},
    getProvision: () => '',
    getDeviceId: () => '',
    getPubKeyB64: () => '',
    getMasterToken: () => '',
    fetchCaps: (url) => fetchRelayCaps(url),
    claim: (args) => claimDeviceToken(args),
    rotate: (args) => rotateDeviceToken(args),
    ...overrides,
  };
}

type AuthListener = (state: RelayAuthState) => void;

/**
 * Handshake counter + state. Pure logic (no network or timers):
 * testable in isolation.
 */
export class RelayAuthTracker {
  state: RelayAuthState = 'ok';
  consecutiveHandshakeFailures = 0;
  /** Initial claim already attempted (before the first connect). */
  initialClaimDone = false;
  /** Re-claim after a failure streak already attempted (one per episode). */
  reclaimedThisEpisode = false;
  /** Retry after a 429 already scheduled/consumed. */
  rateRetryUsed = false;
  private listeners = new Set<AuthListener>();

  onChange(cb: AuthListener): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  set(s: RelayAuthState): void {
    if (this.state === s) return;
    this.state = s;
    for (const cb of [...this.listeners]) {
      try { cb(s); } catch { /* noop */ }
    }
  }

  /** An `open` breaks the failure streak (the reclaim episode closes). */
  noteConnected(): void {
    this.consecutiveHandshakeFailures = 0;
    this.reclaimedThisEpisode = false;
  }

  /** A `close` after an `open` also breaks the handshake streak. */
  noteClosedAfterOpen(): void {
    this.consecutiveHandshakeFailures = 0;
  }

  /**
   * A `close` WITHOUT a prior `open`: counts the streak.
   * - 3rd in a row with a stored token and no prior reclaim → `'reclaim'`.
   * - Beyond that (or with no token) → `'invalid'` (surfaced) / `'none'`.
   */
  noteHandshakeFailure(hasStoredToken: boolean): 'reclaim' | 'invalid' | 'none' {
    this.consecutiveHandshakeFailures += 1;
    if (!hasStoredToken) return 'none';
    if (this.consecutiveHandshakeFailures === 3 && !this.reclaimedThisEpisode) return 'reclaim';
    if (this.consecutiveHandshakeFailures > 3 || this.reclaimedThisEpisode) {
      return this.consecutiveHandshakeFailures > 3 ? 'invalid' : 'none';
    }
    return 'none';
  }

  resetFailures(): void {
    this.consecutiveHandshakeFailures = 0;
  }
}

export interface EnsureResult {
  /** Proceed to the WS `connect()`? (`false` = parked, no hot loop.) */
  proceed: boolean;
  /** Token to use (may be '' if the relay does not require auth). */
  token: string;
  rateLimited: boolean;
  retryAfterMs?: number;
  /** Does the relay require device-auth? (`null` = unreadable caps.) */
  deviceAuth: boolean | null;
}

/**
 * Startup gate: caps → single claim if needed. No retry inside;
 * the caller decides (park / schedule ONE 429 retry / connect).
 */
export async function ensureDeviceClaim(
  deps: RelayAuthDeps,
  relayWsUrl: string,
  tracker: RelayAuthTracker,
  opts?: { isRetry?: boolean },
): Promise<EnsureResult> {
  const none: EnsureResult = { proceed: false, token: '', rateLimited: false, deviceAuth: null };
  const caps = await deps.fetchCaps(relayWsUrl);
  if (!caps.ok) {
    // Missing/unreadable caps on a non-disabled relay → old relay.
    tracker.set('unsupported');
    return { proceed: true, token: deps.getDeviceToken() || '', rateLimited: false, deviceAuth: null };
  }
  if (!caps.deviceAuth) {
    tracker.set('ok');
    return { proceed: true, token: deps.getDeviceToken() || '', rateLimited: false, deviceAuth: false };
  }
  const stored = deps.getDeviceToken();
  if (stored) {
    tracker.set('ok');
    return { proceed: true, token: stored, rateLimited: false, deviceAuth: true };
  }
  if (tracker.initialClaimDone && !opts?.isRetry) return { ...none, deviceAuth: true };
  tracker.initialClaimDone = true;
  const res = await deps.claim({
    relayUrl: relayWsUrl,
    provision: deps.getProvision(),
    deviceId: deps.getDeviceId(),
    pubKeyB64: deps.getPubKeyB64(),
  });
  if (res.ok) {
    try { deps.setDeviceToken(res.deviceToken); } catch { /* noop */ }
    tracker.set('ok');
    return { proceed: true, token: res.deviceToken, rateLimited: false, deviceAuth: true };
  }
  // The relay accepts legacy master sockets even if it advertises deviceAuth: if a
  // master is configured, connect with it (the subsequent open sets `ok`).
  const master = (() => { try { return deps.getMasterToken(); } catch { return ''; } })();
  const masterFallback = { proceed: true, token: '', rateLimited: false, deviceAuth: true as const };
  if (res.error === 'claim-disabled') {
    // Open/dev relay with no provision: does NOT need device-tokens. Proceed
    // BARE (no token); provisional `ok` — connect confirms it or the
    // failed handshake moves it to `unreachable`.
    tracker.set('ok');
    return { proceed: true, token: '', rateLimited: false, deviceAuth: true };
  }
  if (res.error === 'rate-limited') {
    tracker.set('rate-limited');
    if (master) return masterFallback;
    return { proceed: false, token: '', rateLimited: true, retryAfterMs: res.retryAfterMs, deviceAuth: true };
  }
  if (res.error === 'unreachable') {
    tracker.set('unreachable');
    if (master) return masterFallback;
    return { ...none, deviceAuth: true };
  }
  tracker.set('auth-required');
  if (master) return masterFallback;
  return { ...none, deviceAuth: true };
}

export interface RefreshResult {
  refreshed: boolean;
  token: string;
  rateLimited: boolean;
  retryAfterMs?: number;
}

/**
 * Re-claim after 3 failed handshakes: mint a fresh one (if the claim returns the
 * SAME value —constant-time comparison— rotate to force a
 * new one). Marks states `ok` / `rate-limited` / `invalid-token`.
 */
export async function refreshDeviceClaim(
  deps: RelayAuthDeps,
  relayWsUrl: string,
  tracker: RelayAuthTracker,
): Promise<RefreshResult> {
  tracker.reclaimedThisEpisode = true;
  const fail: RefreshResult = { refreshed: false, token: '', rateLimited: false };
  const res = await deps.claim({
    relayUrl: relayWsUrl,
    provision: deps.getProvision(),
    deviceId: deps.getDeviceId(),
    pubKeyB64: deps.getPubKeyB64(),
  });
  if (res.ok) {
    if (!secretsEqual(res.deviceToken, deps.getDeviceToken())) {
      try { deps.setDeviceToken(res.deviceToken); } catch { /* noop */ }
      tracker.resetFailures();
      tracker.set('ok');
      return { refreshed: true, token: res.deviceToken, rateLimited: false };
    }
    // Same value: force a fresh mint via rotate (5 min grace for the old one).
    const rot = await deps.rotate({ relayUrl: relayWsUrl, deviceToken: res.deviceToken });
    if (rot.ok) {
      try { deps.setDeviceToken(rot.deviceToken); } catch { /* noop */ }
      tracker.resetFailures();
      tracker.set('ok');
      return { refreshed: true, token: rot.deviceToken, rateLimited: false };
    }
    if (rot.error === 'rate-limited') {
      tracker.set('rate-limited');
      return { refreshed: false, token: '', rateLimited: true, retryAfterMs: rot.retryAfterMs };
    }
    tracker.set('invalid-token');
    return fail;
  }
  if (res.error === 'rate-limited') {
    tracker.set('rate-limited');
    return { refreshed: false, token: '', rateLimited: true, retryAfterMs: res.retryAfterMs };
  }
  tracker.set('invalid-token');
  return fail;
}
