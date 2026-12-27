/**
 * Relay E2E crypto (NaCl `box`: X25519 + XSalsa20-Poly1305 via `tweetnacl`).
 *
 * Why `tweetnacl` and not `@noble/curves`:
 * - Stable, audited API, no dependencies, synchronous and with no native
 *   builders (works the same in `bun build --compile`, Electrobun and tests).
 * - `@noble/*` is more modern and modular, but its API has had churn
 *   (v1 vs v2) and ECIES would have to be assembled by hand; `nacl.box` already is
 *   the complete E2E (authenticated + encrypted) in one call.
 *
 * SECURITY — read this before touching this file:
 * - TLS != E2E: the relay sees the metadata (who talks to whom, when,
 *   size) but NEVER the content: the plaintext only exists at the two
 *   endpoints. The relay holds no private key at all.
 * - The private key (`remote.device.priv`) NEVER leaves the machine: it is not
 *   sent to the relay, not exposed over REST or WS, not put in logs.
 * - Triple replay protection: (1) seen 24B nonce → reject,
 *   (2) `exp` 5 min over `ts`, (3) monotonic `seq` counter per peer
 *   (in memory + persisted in settings to survive restarts).
 */
import nacl from 'tweetnacl';

const NONCE_BYTES = 24;
const ENVELOPE_TTL_MS = 5 * 60 * 1000;

export interface E2EEnvelope {
  /** Sending deviceId (for seq/replay per peer). */
  from: string;
  /** destination deviceId. */
  to: string;
  /** b64: ephemeral public key... no — we use static identity keys. */
  nonce: string; // b64 24B
  ciphertext: string; // b64
  /** ms epoch of encryption. */
  ts: number;
  /** Sender's monotonic counter (anti-replay + anti-reordering). */
  seq: number;
  /** Format version. */
  v: 1;
}

export interface PlainCommand {
  type: string;
  params?: Record<string, any>;
  ts?: number;
}

// --- key utils ---

export function generateKeyPair(): { publicKeyB64: string; secretKeyB64: string } {
  const kp = nacl.box.keyPair();
  return {
    publicKeyB64: Buffer.from(kp.publicKey).toString('base64'),
    secretKeyB64: Buffer.from(kp.secretKey).toString('base64'),
  };
}

export function fingerprint(pubKeyB64: string): string {
  const raw = Buffer.from(pubKeyB64, 'base64');
  // SHA-256 hex trimmed into readable groups: `ab12:34cd:…` (8 groups).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createHash } = require('node:crypto');
  const hex = createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return (hex.match(/.{1,4}/g) ?? []).join(':');
}

function b64ToU8(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}
function u8ToB64(u8: Uint8Array): string {
  return Buffer.from(u8).toString('base64');
}

// --- replay store (injectable for tests; in-memory by default) ---

export interface ReplayStore {
  getSeq(peerId: string): number;
  setSeq(peerId: string, seq: number): void;
  hasNonce(nonceB64: string): boolean;
  addNonce(nonceB64: string): void;
}

const memSeq = new Map<string, number>();
const memNonces = new Set<string>();
let store: ReplayStore = {
  getSeq: (p) => memSeq.get(p) ?? -1,
  setSeq: (p, s) => { memSeq.set(p, s); },
  hasNonce: (n) => memNonces.has(n),
  addNonce: (n) => { memNonces.add(n); },
};

/** The daemon injects persistence in settings here (`remote.seq.<peer>`). */
export function configureReplayStore(s: ReplayStore): void {
  store = s;
}

/** Tests only: clears in-memory nonces/seq. */
export function resetReplay(): void {
  memSeq.clear();
  memNonces.clear();
}

// --- local seq (sender) ---

let localSeq = -1;
export function resetLocalSeq(): void {
  localSeq = -1;
}
function nextSeq(persist?: (seq: number) => void): number {
  localSeq += 1;
  persist?.(localSeq);
  return localSeq;
}

// --- box ---

export function encryptTo(
  recipientPubKeyB64: string,
  senderSecretB64: string,
  senderDeviceId: string,
  recipientDeviceId: string,
  cmd: PlainCommand,
  opts?: { seq?: number; onSeq?: (seq: number) => void; ts?: number },
): E2EEnvelope {
  const nonce = nacl.randomBytes(NONCE_BYTES);
  const msg = Buffer.from(JSON.stringify({ ...cmd, ts: cmd.ts ?? opts?.ts ?? Date.now() }));
  const box = nacl.box(msg, nonce, b64ToU8(recipientPubKeyB64), b64ToU8(senderSecretB64));
  if (!box) throw new Error('E2E encrypt failed');
  const seq = opts?.seq ?? nextSeq(opts?.onSeq);
  return {
    from: senderDeviceId,
    to: recipientDeviceId,
    nonce: u8ToB64(nonce),
    ciphertext: u8ToB64(box),
    ts: cmd.ts ?? opts?.ts ?? Date.now(),
    seq,
    v: 1,
  };
}

export function decryptFrom(
  senderPubKeyB64: string,
  recipientSecretB64: string,
  env: E2EEnvelope,
  opts?: { now?: number },
): PlainCommand {
  const now = opts?.now ?? Date.now();
  if (!env || env.v !== 1 || !env.nonce || !env.ciphertext || !env.from) {
    throw new Error('E2E envelope malformado');
  }
  // 1) expiration (5 min of allowed drift)
  if (!Number.isFinite(env.ts) || Math.abs(now - env.ts) > ENVELOPE_TTL_MS) {
    throw new Error('E2E envelope expirado (exp 5min)');
  }
  // 2) seen nonce → replay
  if (store.hasNonce(env.nonce)) throw new Error('E2E replay: nonce ya visto');
  // 3) per-peer monotonic counter
  const last = store.getSeq(env.from);
  if (!Number.isFinite(env.seq) || env.seq <= last) {
    throw new Error(`E2E replay: seq ${env.seq} <= último ${last} de ${env.from}`);
  }
  const open = nacl.box.open(b64ToU8(env.ciphertext), b64ToU8(env.nonce), b64ToU8(senderPubKeyB64), b64ToU8(recipientSecretB64));
  if (!open) throw new Error('E2E open failed (clave o contenido inválido)');
  let cmd: PlainCommand;
  try {
    cmd = JSON.parse(Buffer.from(open).toString('utf8'));
  } catch {
    throw new Error('E2E plaintext no es JSON');
  }
  // Mark as consumed ONLY if everything opened successfully.
  store.addNonce(env.nonce);
  store.setSeq(env.from, env.seq);
  return cmd;
}
