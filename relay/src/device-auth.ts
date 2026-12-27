import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import nacl from 'tweetnacl';

/**
 * Per-device auth (self-provisioned tokens).
 *
 * - The daemon asks for a token with POST /api/device-claim (auth with
 *   RELAY_PROVISION_TOKEN) sending {deviceId, pubKey} where pubKey is the
 *   ed25519 SIGNING PUBLIC KEY (dedicated, via tweetnacl sign — NOT the
 *   X25519 box identity; that one cannot sign) as base64 of 32 raw bytes.
 * - The token is 32 random bytes in hex (64 chars). On disk only
 *   sha256(token) -> {deviceId, pubKeyB64, createdAt, lastSeen,
 *   revoked, replacedAt?} is stored. The plain token is NEVER persisted or logged.
 * - Several tokens per deviceId allowed (each claim issues a fresh one).
 * - Rotation: the old one stays valid for `rotateGraceMs` and then dies.
 * - Signed `tunnel-register`: the socket bound to a device token must
 *   send {deviceId, ts, sig} with sig = lowercase hex of
 *   nacl.sign.detached(UTF-8 `${deviceId}|${ts}`, secretKey), verified
 *   with nacl.sign.detached.verify and |now-ts| <= 5 min.
 */

export interface DeviceTokenEntry {
  deviceId: string;
  pubKeyB64: string;
  createdAt: number;
  lastSeen: number;
  revoked: boolean;
  replacedAt?: number;
  /**
   * Only `rotate()` grants grace: the old token stays valid for
   * `rotateGraceMs`. A revocation (`revokeToken`/`revokeDevice`) kills it
   * immediately even if the entry keeps `replacedAt` as a record.
   */
  grace?: boolean;
}

export const DEVICE_TOKEN_BYTES = 32;
export const DEVICE_TOKEN_RE = /^[0-9a-fA-F]{64}$/;
export const DEVICE_REGISTER_SKEW_MS = 5 * 60_000;
/** `verify()` only rewrites the JSON if this interval has elapsed (lastSeen is informational). */
export const DEVICE_TOKENS_SAVE_THROTTLE_MS = 60_000;
const SIG_HEX_RE = /^[0-9a-fA-F]{128}$/;

/** Hex sha256 of a token (map key; the plain token is never stored). */
export function hashDeviceToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Timing-safe comparison of hex hashes. */
export function sameTokenHash(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    return ba.length === bb.length && timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export function isValidDeviceTokenFormat(t: unknown): t is string {
  return typeof t === 'string' && DEVICE_TOKEN_RE.test(t);
}

/**
 * Verifies the `tunnel-register` signature with ed25519 (tweetnacl sign).
 * - `sigHex`: hex (lowercase or uppercase) of the raw 64 B signature over
 *   UTF-8 `${deviceId}|${ts}`.
 * - `pubKeyB64`: base64 of the raw 32 B verify key (the one stored at claim time).
 * - `ts` must be within ±5 min of `now`.
 */
export function verifyDeviceRegisterSignature(args: {
  deviceId: string;
  ts: unknown;
  sigHex: unknown;
  pubKeyB64: string;
  now?: number;
}): boolean {
  const { deviceId, ts, sigHex, pubKeyB64 } = args;
  const now = args.now ?? Date.now();
  if (typeof deviceId !== 'string' || deviceId === '') return false;
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return false;
  if (Math.abs(now - ts) > DEVICE_REGISTER_SKEW_MS) return false;
  if (typeof sigHex !== 'string' || !SIG_HEX_RE.test(sigHex)) return false;
  let pub: Uint8Array;
  try {
    pub = new Uint8Array(Buffer.from(pubKeyB64, 'base64'));
  } catch {
    return false;
  }
  if (pub.length !== 32) return false;
  let sig: Uint8Array;
  try {
    sig = new Uint8Array(Buffer.from(sigHex, 'hex'));
  } catch {
    return false;
  }
  if (sig.length !== 64) return false;
  const msg = new Uint8Array(Buffer.from(`${deviceId}|${ts}`, 'utf8'));
  try {
    return nacl.sign.detached.verify(msg, sig, pub);
  } catch {
    return false;
  }
}

export interface DeviceAuthStoreOptions {
  now?: () => number;
  rotateGraceMs?: number;
}

export class DeviceAuthStore {
  private entries = new Map<string, DeviceTokenEntry>();
  private readonly now: () => number;
  readonly rotateGraceMs: number;
  private readonly file: string | null;
  /** Last full write to disk (verify throttle). */
  private lastSaveAt = 0;

  constructor(dataDir: string | null | undefined, opts: DeviceAuthStoreOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.rotateGraceMs = opts.rotateGraceMs ?? 5 * 60_000;
    this.file = typeof dataDir === 'string' && dataDir !== '' ? join(dataDir, 'device-tokens.json') : null;
    if (this.file) {
      this.cleanupTmpOrphans();
      this.load();
    }
  }

  /** Deletes orphan `device-tokens.json.tmp.*` files left by crashes mid-save(). Best-effort. */
  private cleanupTmpOrphans(): void {
    if (!this.file) return;
    try {
      const dir = join(this.file, '..');
      const base = this.file.split(/[\\/]/).pop() ?? '';
      for (const name of readdirSync(dir)) {
        if (name.startsWith(`${base}.tmp.`)) {
          try { unlinkSync(join(dir, name)); } catch { /* noop */ }
        }
      }
    } catch {
      /* no readable dir: load() carries on regardless */
    }
  }

  private load(): void {
    if (!this.file) return;
    try {
      mkdirSync(join(this.file, '..'), { recursive: true });
    } catch {
      /* best-effort */
    }
    try {
      const raw = readFileSync(this.file, 'utf8');
      const doc = JSON.parse(raw) as { tokens?: Record<string, DeviceTokenEntry> };
      if (doc && typeof doc.tokens === 'object') {
        for (const [h, e] of Object.entries(doc.tokens)) {
          if (typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h)) continue;
          if (!e || typeof e.deviceId !== 'string' || typeof e.pubKeyB64 !== 'string') continue;
          this.entries.set(h, {
            deviceId: e.deviceId,
            pubKeyB64: e.pubKeyB64,
            createdAt: typeof e.createdAt === 'number' ? e.createdAt : this.now(),
            lastSeen: typeof e.lastSeen === 'number' ? e.lastSeen : this.now(),
            revoked: e.revoked === true,
            ...(typeof e.replacedAt === 'number' ? { replacedAt: e.replacedAt } : {}),
            ...(e.grace === true ? { grace: true as const } : {}),
          });
        }
      }
    } catch {
      /* no file or corrupt: starts empty (does not take the relay down) */
    }
  }

  /** Is the revoked entry still within its rotation grace? */
  private inGrace(e: DeviceTokenEntry, now: number): boolean {
    return (
      e.revoked === true &&
      e.grace === true &&
      typeof e.replacedAt === 'number' &&
      now - e.replacedAt <= this.rotateGraceMs
    );
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(join(this.file, '..'), { recursive: true });
      const doc = { version: 1, tokens: Object.fromEntries(this.entries) };
      const tmp = `${this.file}.tmp.${process.pid}`;
      writeFileSync(tmp, JSON.stringify(doc), 'utf8');
      renameSync(tmp, this.file);
      this.lastSaveAt = this.now();
    } catch {
      /* best-effort persistence: memory stays in charge */
    }
  }

  /** Throttled persistence for hot paths (verify on every WS upgrade). */
  private saveThrottled(): void {
    if (this.file && this.now() - this.lastSaveAt < DEVICE_TOKENS_SAVE_THROTTLE_MS) return;
    this.save();
  }

  /** Issues a fresh token for {deviceId, pubKeyB64}. Returns the plain token (only once). */
  issue(deviceId: string, pubKeyB64: string): string {
    const token = randomBytes(DEVICE_TOKEN_BYTES).toString('hex');
    const now = this.now();
    this.entries.set(hashDeviceToken(token.toLowerCase()), {
      deviceId,
      pubKeyB64,
      createdAt: now,
      lastSeen: now,
      revoked: false,
    });
    this.save();
    return token;
  }

  /**
   * Validates a token (including rotation grace) and refreshes lastSeen.
   * Returns {deviceId, pubKeyB64, hash} or null. Never exposes the token.
   */
  verify(token: string): { deviceId: string; pubKeyB64: string; hash: string } | null {
    if (!isValidDeviceTokenFormat(token)) return null;
    const hash = hashDeviceToken(token.toLowerCase());
    const e = this.entries.get(hash);
    if (!e) return null;
    const now = this.now();
    if (e.revoked) {
      if (this.inGrace(e, now)) {
        e.lastSeen = now;
        this.saveThrottled();
        return { deviceId: e.deviceId, pubKeyB64: e.pubKeyB64, hash };
      }
      return null;
    }
    e.lastSeen = now;
    this.saveThrottled();
    return { deviceId: e.deviceId, pubKeyB64: e.pubKeyB64, hash };
  }

  /** Entry by hash (to sign tunnel-register without refreshing lastSeen). Null if dead. */
  getByHash(hash: string): DeviceTokenEntry | null {
    const e = this.entries.get(hash);
    if (!e) return null;
    if (e.revoked && !this.inGrace(e, this.now())) return null;
    return e;
  }

  /**
   * Revokes a token immediately (no grace: grace belongs to `rotate` only).
   * If the entry was within rotation grace, the grace is cancelled.
   */
  revokeToken(token: string): boolean {
    if (!isValidDeviceTokenFormat(token)) return false;
    const e = this.entries.get(hashDeviceToken(token.toLowerCase()));
    if (!e) return false;
    e.revoked = true;
    e.grace = false;
    e.replacedAt = this.now();
    this.save();
    return true;
  }

  /** Revokes ALL tokens of a deviceId, immediately and with no grace. Returns the affected count. */
  revokeDevice(deviceId: string): number {
    let n = 0;
    const now = this.now();
    for (const e of this.entries.values()) {
      if (e.deviceId === deviceId && (!e.revoked || this.inGrace(e, now))) {
        e.revoked = true;
        e.grace = false;
        e.replacedAt = now;
        n++;
      }
    }
    if (n > 0) this.save();
    return n;
  }

  /**
   * Rotates a valid token: revokes the old one (with `rotateGraceMs` grace) and issues
   * a fresh one for the same {deviceId, pubKey}. Rotating a token already in grace
   * does not extend its grace (keeps the original `replacedAt`).
   */
  rotate(oldToken: string): string | null {
    if (!isValidDeviceTokenFormat(oldToken)) return null;
    const hash = hashDeviceToken(oldToken.toLowerCase());
    const e = this.entries.get(hash);
    if (!e) return null;
    const now = this.now();
    if (e.revoked) {
      if (!this.inGrace(e, now)) return null;
    } else {
      e.revoked = true;
      e.replacedAt = now;
    }
    e.grace = true;
    const token = randomBytes(DEVICE_TOKEN_BYTES).toString('hex');
    this.entries.set(hashDeviceToken(token.toLowerCase()), {
      deviceId: e.deviceId,
      pubKeyB64: e.pubKeyB64,
      createdAt: now,
      lastSeen: now,
      revoked: false,
    });
    this.save();
    return token;
  }

  /** Cleanup: deletes revoked tokens out of grace (bounds the file size). */
  prune(now = this.now()): number {
    let n = 0;
    for (const [h, e] of [...this.entries]) {
      if (e.revoked && !this.inGrace(e, now)) {
        this.entries.delete(h);
        n++;
      }
    }
    if (n > 0) this.save();
    return n;
  }

  size(): number {
    return this.entries.size;
  }
}
