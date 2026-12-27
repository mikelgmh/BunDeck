/**
 * Pairing by 6-digit code + public key fingerprint.
 *
 * Flow:
 *  1. Machine A (the receiver): `POST /remote/pair-code` → shows
 *     `{code, fingerprint}` (the panel renders it as QR/content).
 *  2. Machine B (the one joining): the user types the code in their panel;
 *     B calls its own `POST /remote/pair-accept {code,…}` with the
 *     `code` + A's identity (deviceId/pubKey obtained over whichever channel
 *     the user uses: QR, relay `invite`, etc.).
 *  3. When the relay forwards the `invite`, the receiver validates the
 *     pending code and registers the peer as trusted.
 *
 * Store: `settings` with `remote.trusted.<deviceId> = JSON` and
 * `remote.pending.<code> = JSON`. No new tables (the settings
 * migrations already exist and tests mock DatabaseService).
 */
import { randomInt } from 'node:crypto';
import { DatabaseService } from '../db';
import { DEFAULT_POLICY, type RemotePolicy } from './remote-actions';

export interface TrustedDevice {
  deviceId: string;
  pubKey: string; // b64 X25519
  name: string;
  allowedActions: string[];
  createdAt: number;
  revoked: boolean;
}

export interface PendingCode {
  code: string;
  fingerprint: string;
  pubKey: string;
  deviceId: string;
  name?: string;
  allowedActions: string[];
  createdAt: number;
  expiresAt: number;
}

const PENDING_TTL_MS = 10 * 60 * 1000;
const TRUSTED_PREFIX = 'remote.trusted.';
const PENDING_PREFIX = 'remote.pending.';
// Tombstones of already consumed/expired codes: `pair-accept` accepts
// unknown codes (flow between two machines: B accepts the code it sees
// on A's screen with no local pending), but a code generated
// locally is SINGLE USE: once consumed it is marked here until it
// would have expired, so reusing it returns 400 instead of
// silently re-registering.
const CONSUMED_PREFIX = 'remote.consumed.';

function trustedKey(id: string): string { return `${TRUSTED_PREFIX}${id}`; }
function pendingKey(code: string): string { return `${PENDING_PREFIX}${code}`; }
function consumedKey(code: string): string { return `${CONSUMED_PREFIX}${code}`; }

function markConsumed(db: DatabaseService, code: string): void {
  try { db.setSetting(consumedKey(code), String(Date.now() + PENDING_TTL_MS)); } catch { /* noop */ }
}

function checkConsumed(db: DatabaseService, code: string): void {
  let raw: string | null = null;
  try { raw = db.getSetting(consumedKey(code)); } catch { return; }
  if (!raw) return;
  const until = Number(raw);
  if (Number.isFinite(until) && until > Date.now()) {
    throw new Error('Código ya utilizado: genera uno nuevo');
  }
  try { db.deleteSetting(consumedKey(code)); } catch { /* noop */ }
}

function randomCode(): string {
  // 6 digits with CSPRNG (Math.random is unsuitable for pairing codes).
  return String(randomInt(100000, 1000000));
}

export function generatePairCode(
  db: DatabaseService,
  opts?: { name?: string; allowedActions?: string[]; deviceId?: string; pubKey?: string; fingerprint?: string },
): PendingCode {
  // Opportunistic cleanup of expired codes.
  prunePending(db);
  let code = randomCode();
  for (let i = 0; i < 10 && db.getSetting(pendingKey(code)); i++) code = randomCode();
  const now = Date.now();
  const pending: PendingCode = {
    code,
    fingerprint: opts?.fingerprint ?? '',
    pubKey: opts?.pubKey ?? '',
    deviceId: opts?.deviceId ?? '',
    name: opts?.name,
    allowedActions: opts?.allowedActions ?? [...DEFAULT_POLICY],
    createdAt: now,
    expiresAt: now + PENDING_TTL_MS,
  };
  db.setSetting(pendingKey(code), JSON.stringify(pending));
  return pending;
}

export function listPending(db: DatabaseService): PendingCode[] {
  prunePending(db);
  const out: PendingCode[] = [];
  try {
    for (const [k, v] of Object.entries(db.getAllSettings())) {
      if (!k.startsWith(PENDING_PREFIX)) continue;
      try { out.push(JSON.parse(v)); } catch { /* corrupt: ignore */ }
    }
  } catch { /* mock without getAllSettings */ }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Accepts an invitation: validates the pending code (if it exists locally)
 * and registers the peer as trusted. If the code does NOT exist locally it
 * is assumed the user typed it from the other machine (verified
 * out-of-band by the user themselves when reading it off the QR) and it is registered anyway,
 * as long as the format is valid. Returns the trusted record created.
 */
export function acceptInvite(
  db: DatabaseService,
  input: { code: string; remoteDeviceId: string; remotePubKey: string; name?: string; allowedActions?: string[] },
): TrustedDevice {
  const code = String(input.code ?? '').trim();
  if (!/^\d{6}$/.test(code)) throw new Error('Código inválido (6 dígitos)');
  if (!input.remoteDeviceId || !input.remotePubKey) throw new Error('Falta identidad remota (deviceId/pubKey)');
  checkConsumed(db, code);
  const raw = db.getSetting(pendingKey(code));
  let policy: string[] = input.allowedActions ?? [...DEFAULT_POLICY];
  if (raw) {
    try {
      const p = JSON.parse(raw) as PendingCode;
      if (p.expiresAt < Date.now()) {
        db.deleteSetting(pendingKey(code));
        markConsumed(db, code);
        throw new Error('Código caducado: genera uno nuevo');
      }
      if (Array.isArray(p.allowedActions) && p.allowedActions.length) policy = p.allowedActions;
    } catch (e) {
      if (e instanceof Error && /caducado/.test(e.message)) throw e;
      // corrupt pending: consumed anyway
    }
    db.deleteSetting(pendingKey(code));
    markConsumed(db, code);
  }
  const trusted: TrustedDevice = {
    deviceId: input.remoteDeviceId,
    pubKey: input.remotePubKey,
    name: input.name ?? input.remoteDeviceId.slice(0, 8),
    allowedActions: policy,
    createdAt: Date.now(),
    revoked: false,
  };
  db.setSetting(trustedKey(trusted.deviceId), JSON.stringify(trusted));
  return trusted;
}

export function listDevices(db: DatabaseService): TrustedDevice[] {
  const out: TrustedDevice[] = [];
  try {
    for (const [k, v] of Object.entries(db.getAllSettings())) {
      if (!k.startsWith(TRUSTED_PREFIX)) continue;
      try { out.push(JSON.parse(v)); } catch { /* ignore */ }
    }
  } catch { /* mock without getAllSettings */ }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

export function getTrusted(db: DatabaseService, deviceId: string): TrustedDevice | null {
  const raw = db.getSetting(trustedKey(deviceId));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Revokes a machine: deletes its public key (it can no longer decrypt anything
 * new addressed to it, nor we from it) and marks `revoked: true` for
 * audit. Closes the session: the relay-client stops accepting its envelopes
 * and `isTrusted` becomes false.
 */
export function revokeDevice(db: DatabaseService, deviceId: string): boolean {
  const t = getTrusted(db, deviceId);
  if (!t) return false;
  const redacted: TrustedDevice = { ...t, pubKey: '', revoked: true };
  db.setSetting(trustedKey(deviceId), JSON.stringify(redacted));
  try { db.deleteSetting(`remote.seq.${deviceId}`); } catch { /* noop */ }
  return true;
}

export function updatePolicy(db: DatabaseService, deviceId: string, policy: RemotePolicy): TrustedDevice {
  const t = getTrusted(db, deviceId);
  if (!t) throw new Error('Dispositivo desconocido');
  if (t.revoked) throw new Error('Dispositivo revocado');
  const next: TrustedDevice = { ...t, allowedActions: [...policy] };
  db.setSetting(trustedKey(deviceId), JSON.stringify(next));
  return next;
}

function prunePending(db: DatabaseService): void {
  try {
    const now = Date.now();
    for (const [k, v] of Object.entries(db.getAllSettings())) {
      if (k.startsWith(CONSUMED_PREFIX)) {
        const until = Number(v);
        if (!Number.isFinite(until) || until < now) db.deleteSetting(k);
        continue;
      }
      if (!k.startsWith(PENDING_PREFIX)) continue;
      try {
        const p = JSON.parse(v) as PendingCode;
        if (p.expiresAt < now) db.deleteSetting(k);
      } catch {
        db.deleteSetting(k);
      }
    }
  } catch { /* noop */ }
}
