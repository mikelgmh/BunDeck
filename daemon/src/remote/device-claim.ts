/**
 * device-claim.ts — Provisioning of the relay device-token.
 *
 * Relay contract (code against IT):
 * - `GET /api/caps` → `{deviceAuth:true, version}` (missing → old relay).
 * - `POST /api/device-claim` auth `Bearer <provision>` (or `?token=`),
 *   body `{deviceId, pubKeyB64}` (raw 32B b64 ed25519, see `identity.ts`
 *   `getRelaySigningKeys`) → `200 {deviceToken}`.
 *   Errors: 401 provision-required/bad-provision, 429 rate-limited
 *   (+retryAfterMs), 503 claim-disabled, 400 bad-device/bad-pubkey.
 * - `POST /api/device-revoke` (self-revoke with device-token; master +
 *   `{deviceId}` revokes a device).
 * - `POST /api/device-rotate` (device-token → new token, the old one with
 *   5 min of grace).
 *
 * RULES: a single attempt per call (no retry inside), 10s timeout,
 * never log tokens (neither provision nor deviceToken).
 */

import { relayHttpOrigin } from './public-relay';

export const DEVICE_CLAIM_TIMEOUT_MS = 10_000;

export type ClaimError =
  | 'provision-required'
  | 'bad-provision'
  | 'rate-limited'
  | 'claim-disabled'
  | 'bad-request'
  | 'unreachable';

export type ClaimResult =
  | { ok: true; deviceToken: string }
  | { ok: false; error: ClaimError; retryAfterMs?: number };

export type CapsResult =
  | { ok: true; deviceAuth: boolean; version?: string }
  | { ok: false; error: 'unreachable' | 'unparseable' };

export interface ClaimArgs {
  /** Relay ws(s) URL (the http(s) origin is derived from it). */
  relayUrl: string;
  /** Provisioning secret (env/baked in). May be '' (the relay will say 401). */
  provision: string;
  deviceId: string;
  /** ed25519 public key (raw 32B b64) from `getRelaySigningKeys`. */
  pubKeyB64: string;
}

export interface DeviceTokenArgs {
  relayUrl: string;
  deviceToken: string;
  deviceId?: string;
}

/** Constant-time comparison for secrets (avoids a timing oracle). */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { timingSafeEqual } = require('node:crypto') as typeof import('node:crypto');

export function secretsEqual(a: string, b: string): boolean {
  try {
    const ab = Buffer.from(String(a ?? ''), 'utf8');
    const bb = Buffer.from(String(b ?? ''), 'utf8');
    if (ab.length !== bb.length) return false;
    return timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
}

function redact(s: string): string {
  const v = String(s ?? '');
  if (v.length <= 8) return '***';
  return `${v.slice(0, 4)}…${v.slice(-4)}`;
}

async function readJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function retryAfterMsFrom(res: Response, body: any): number | undefined {
  const fromBody = Number(body?.retryAfterMs);
  if (Number.isFinite(fromBody) && fromBody > 0) return Math.floor(fromBody);
  const header = res.headers.get('retry-after');
  if (header != null) {
    const secs = Number(String(header).trim());
    if (Number.isFinite(secs) && secs > 0) return Math.floor(secs * 1000);
  }
  return undefined;
}

/** `GET {origin}/api/caps`. 200+JSON with boolean `deviceAuth` → ok. */
export async function fetchRelayCaps(
  relayUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<CapsResult> {
  const origin = relayHttpOrigin(relayUrl);
  if (!origin) return { ok: false, error: 'unparseable' };
  let res: Response;
  try {
    res = await fetchFn(`${origin}/api/caps`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(DEVICE_CLAIM_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: 'unreachable' };
  }
  if (!res.ok) return { ok: false, error: 'unparseable' };
  const body = await readJson(res);
  if (!body || typeof body.deviceAuth !== 'boolean') return { ok: false, error: 'unparseable' };
  return {
    ok: true,
    deviceAuth: body.deviceAuth,
    ...(typeof body.version === 'string' ? { version: body.version } : {}),
  };
}

/**
 * A single `POST /api/device-claim` attempt (no retry inside).
 * `pubKeyB64` must be the ed25519 from `getRelaySigningKeys`.
 */
export async function claimDeviceToken(
  args: ClaimArgs,
  fetchFn: typeof fetch = fetch,
): Promise<ClaimResult> {
  const origin = relayHttpOrigin(args.relayUrl);
  if (!origin) return { ok: false, error: 'bad-request' };
  if (!args.deviceId || !args.pubKeyB64) return { ok: false, error: 'bad-request' };
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  };
  if (args.provision) headers.authorization = `Bearer ${args.provision}`;
  let res: Response;
  try {
    res = await fetchFn(`${origin}/api/device-claim`, {
      method: 'POST',
      headers,
      // Compat: the daemon contract says `pubKeyB64`, but the
      // parallel relay implementation reads `pubKey`. Both are sent
      // with the same value (raw 32B ed25519 b64) until the contract is unified.
      body: JSON.stringify({ deviceId: args.deviceId, pubKey: args.pubKeyB64, pubKeyB64: args.pubKeyB64 }),
      signal: AbortSignal.timeout(DEVICE_CLAIM_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: 'unreachable' };
  }
  const body = await readJson(res);
  if (res.status === 200) {
    const token = typeof body?.deviceToken === 'string' ? body.deviceToken : '';
    if (!token) return { ok: false, error: 'bad-request' };
    return { ok: true, deviceToken: token };
  }
  if (res.status === 429) {
    return { ok: false, error: 'rate-limited', retryAfterMs: retryAfterMsFrom(res, body) };
  }
  if (res.status === 503) return { ok: false, error: 'claim-disabled' };
  if (res.status === 400) return { ok: false, error: 'bad-request' };
  if (res.status === 401) {
    const code = typeof body?.error === 'string' ? body.error.toLowerCase() : '';
    if (code.includes('provision-required') || code.includes('missing')) {
      return { ok: false, error: 'provision-required' };
    }
    // With no provision sent, the 401 is almost surely missing provisioning.
    if (!args.provision) return { ok: false, error: 'provision-required' };
    return { ok: false, error: 'bad-provision' };
  }
  return { ok: false, error: 'unreachable' };
}

/** Best-effort self-revoke (`Bearer deviceToken`). Never throws. */
export async function revokeDeviceToken(
  args: DeviceTokenArgs,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; error?: string }> {
  const origin = relayHttpOrigin(args.relayUrl);
  if (!origin || !args.deviceToken) return { ok: false, error: 'bad-request' };
  try {
    const res = await fetchFn(`${origin}/api/device-revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${args.deviceToken}`,
      },
      body: JSON.stringify(args.deviceId ? { deviceId: args.deviceId } : {}),
      signal: AbortSignal.timeout(DEVICE_CLAIM_TIMEOUT_MS),
    });
    if (res.ok) return { ok: true };
    return { ok: false, error: `revoke-${res.status}` };
  } catch {
    return { ok: false, error: 'unreachable' };
  }
}

/** Rotates the device-token (old `Bearer` → new `{deviceToken}`). */
export async function rotateDeviceToken(
  args: DeviceTokenArgs,
  fetchFn: typeof fetch = fetch,
): Promise<ClaimResult> {
  const origin = relayHttpOrigin(args.relayUrl);
  if (!origin || !args.deviceToken) return { ok: false, error: 'bad-request' };
  let res: Response;
  try {
    res = await fetchFn(`${origin}/api/device-rotate`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${args.deviceToken}`,
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(DEVICE_CLAIM_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: 'unreachable' };
  }
  const body = await readJson(res);
  if (res.status === 200) {
    const token = typeof body?.deviceToken === 'string' ? body.deviceToken : '';
    if (!token) return { ok: false, error: 'bad-request' };
    return { ok: true, deviceToken: token };
  }
  if (res.status === 401) return { ok: false, error: 'bad-provision' };
  if (res.status === 429) {
    return { ok: false, error: 'rate-limited', retryAfterMs: retryAfterMsFrom(res, body) };
  }
  if (res.status === 400) return { ok: false, error: 'bad-request' };
  return { ok: false, error: 'unreachable' };
}

/** For internal diagnostics only: never the full token. */
export function describeTokenForLog(token: string): string {
  return redact(token);
}
