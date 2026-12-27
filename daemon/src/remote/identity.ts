/**
 * Machine identity for the E2E relay.
 *
 * - `remote.device.id`: persisted uuid (stable across restarts).
 * - `remote.device.pub`: public X25519 (shared with the relay and the
 *   peers to encrypt towards us).
 * - `remote.device.priv`: private X25519 in b64.
 *
 * SECURITY: the private key NEVER leaves the machine. No endpoint
 * returns it, it is not sent to the relay, not logged. `rotateKeys()` generates
 * a new pair and resets the peer replay counters to zero
 * (their old `seq` values no longer work: they must re-pair if needed).
 */
import { v4 as uuidv4 } from 'uuid';
import nacl from 'tweetnacl';
import { DatabaseService } from '../db';
import { generateKeyPair, fingerprint, resetLocalSeq } from './crypto';

const K_ID = 'remote.device.id';
const K_PUB = 'remote.device.pub';
const K_PRIV = 'remote.device.priv';

/**
 * ed25519 signing keys DEDICATED to relay auth (do NOT reuse the
 * E2E X25519 ones: `crypto.ts`/`nacl.box` cannot sign).
 *
 * - `remote.relay.signPub`: public ed25519 (raw 32B b64). Sent as
 *   `pubKeyB64` in `device-claim` and used by the relay to verify the
 *   signed `tunnel-register`.
 * - `remote.relay.signPriv`: private ed25519 (raw 64B b64). NEVER leaves the
 *   machine (same as `remote.device.priv`).
 * - Stable across `rotateKeys()`: the link with the relay is by
 *   `deviceId`+`signPub`, independent of the E2E identity.
 */
const K_SIGN_PUB = 'remote.relay.signPub';
const K_SIGN_PRIV = 'remote.relay.signPriv';

export interface DeviceIdentity {
  deviceId: string;
  publicKeyB64: string;
  /** Daemon memory only: never serialize into responses. */
  secretKeyB64: string;
  fingerprint: string;
}

export function getIdentity(db?: DatabaseService): DeviceIdentity {
  const d = db ?? new DatabaseService();
  let id = d.getSetting(K_ID);
  let pub = d.getSetting(K_PUB);
  let priv = d.getSetting(K_PRIV);
  if (!id || !pub || !priv) {
    const kp = generateKeyPair();
    id = id || uuidv4();
    pub = pub || kp.publicKeyB64;
    priv = priv || kp.secretKeyB64;
    // If something was missing, regenerate the full pair so halves are not mixed.
    if (!d.getSetting(K_PUB) || !d.getSetting(K_PRIV)) {
      const fresh = generateKeyPair();
      pub = fresh.publicKeyB64;
      priv = fresh.secretKeyB64;
    }
    d.setSetting(K_ID, id);
    d.setSetting(K_PUB, pub);
    d.setSetting(K_PRIV, priv);
  }
  return { deviceId: id, publicKeyB64: pub, secretKeyB64: priv, fingerprint: fingerprint(pub) };
}

/** Rotates the key pair. Invalidates remote sessions opened with the old key. */
export function rotateKeys(db?: DatabaseService): DeviceIdentity {
  const d = db ?? new DatabaseService();
  const id = d.getSetting(K_ID) ?? uuidv4();
  const kp = generateKeyPair();
  d.setSetting(K_ID, id);
  d.setSetting(K_PUB, kp.publicKeyB64);
  d.setSetting(K_PRIV, kp.secretKeyB64);
  // Sending seq values start from zero with the new identity.
  resetLocalSeq();
  // Persisted receive counters: purged so an attacker cannot
  // reuse high `seq` values from the previous era.
  try {
    for (const [k] of Object.entries(d.getAllSettings())) {
      if (k.startsWith('remote.seq.')) d.deleteSetting(k);
    }
  } catch { /* best-effort */ }
  return { deviceId: id, publicKeyB64: kp.publicKeyB64, secretKeyB64: kp.secretKeyB64, fingerprint: fingerprint(kp.publicKeyB64) };
}

/** Public view (no private key) for REST/WS. */
export function publicIdentity(db?: DatabaseService): { deviceId: string; publicKey: string; fingerprint: string } {
  const i = getIdentity(db);
  return { deviceId: i.deviceId, publicKey: i.publicKeyB64, fingerprint: i.fingerprint };
}

export interface RelaySigningKeys {
  /** ed25519 public key in b64 (raw 32B). Sent as `pubKeyB64` in device-claim. */
  publicKeyB64: string;
  /** ed25519 private key in b64 (raw 64B). Daemon memory ONLY: never serialize. */
  secretKeyB64: string;
}

function b64ByteLength(b64: string): number {
  try {
    return Buffer.from(String(b64 ?? ''), 'base64').length;
  } catch {
    return -1;
  }
}

/**
 * Relay signing pair (ed25519 `nacl.sign`). Generated ONCE and persists;
 * does NOT rotate with `rotateKeys()` (the relay binding is deviceId+signPub).
 */
export function getRelaySigningKeys(db?: DatabaseService): RelaySigningKeys {
  const d = db ?? new DatabaseService();
  const pub = d.getSetting(K_SIGN_PUB);
  const priv = d.getSetting(K_SIGN_PRIV);
  if (pub && priv && b64ByteLength(pub) === 32 && b64ByteLength(priv) === 64) {
    return { publicKeyB64: pub, secretKeyB64: priv };
  }
  // Generate the full pair if anything is missing (do not mix halves).
  const kp = nacl.sign.keyPair();
  const out: RelaySigningKeys = {
    publicKeyB64: Buffer.from(kp.publicKey).toString('base64'),
    secretKeyB64: Buffer.from(kp.secretKey).toString('base64'),
  };
  try { d.setSetting(K_SIGN_PUB, out.publicKeyB64); } catch { /* noop */ }
  try { d.setSetting(K_SIGN_PRIV, out.secretKeyB64); } catch { /* noop */ }
  return out;
}

/**
 * Signs `UTF-8(`${deviceId}|${ts}`)` with detached ed25519.
 * Returns `{ts, sig}` with `sig` in lowercase hex (raw 64B) for the
 * `tunnel-register` on sockets bound to a device-token.
 */
export function signTunnelRegister(db: DatabaseService | undefined, deviceId: string, ts: number): { ts: number; sig: string } {
  const keys = getRelaySigningKeys(db);
  const msg = Buffer.from(`${deviceId}|${ts}`, 'utf8');
  const sig = nacl.sign.detached(new Uint8Array(msg), new Uint8Array(Buffer.from(keys.secretKeyB64, 'base64')));
  return { ts, sig: Buffer.from(sig).toString('hex') };
}
