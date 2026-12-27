import nacl from 'tweetnacl';

/**
 * Real E2E encryption: NaCl `box` = X25519 (ECDH) + XSalsa20-Poly1305.
 * NOT home-grown crypto: the standard libsodium primitive via tweetnacl.
 *
 * Model: STATIC ECDH between device identities.
 * - Each device generates an X25519 identity (generateIdentity) and
 *   publishes its public key in `register { deviceId, pubKey }`.
 * - The sender encrypts with (its secret + the receiver's public key) and a
 *   random 24 B nonce generated per message.
 * - The receiver decrypts with (its secret + the sender's public key).
 *
 * Wire format (`payloadEncrypted`, opaque base64 string):
 *   base64( JSON({ nonce: b64(24B), box: b64(ciphertext), from: b64(sender pubkey) }) )
 *
 * The relay only forwards that opaque string to `to` (deviceId). It never
 * decrypts it nor needs to: it holds no private key at all.
 */

export interface Envelope {
  /** Random 24-byte nonce, base64. One per message. */
  nonce: string;
  /** XSalsa20-Poly1305 ciphertext (includes the 16 B MAC), base64. */
  box: string;
  /** Sender's X25519 public key (32 B), base64. The receiver uses it for the ECDH. */
  from: string;
}

export interface Identity {
  publicKey: string; // base64, 32 B — published in `register`
  secretKey: string; // base64, 32 B — NEVER leaves the device
}

const b64encode = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const b64decode = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));

export function generateIdentity(): Identity {
  const kp = nacl.box.keyPair();
  return { publicKey: b64encode(kp.publicKey), secretKey: b64encode(kp.secretKey) };
}

export function publicKeyFromSecret(secretKeyB64: string): string {
  const kp = nacl.box.keyPair.fromSecretKey(b64decode(secretKeyB64));
  return b64encode(kp.publicKey);
}

/** Encrypts `plaintext` for `receiverPublicKeyB64` using `senderSecretKeyB64`. */
export function seal(
  plaintext: string | Uint8Array,
  receiverPublicKeyB64: string,
  senderSecretKeyB64: string,
): Envelope {
  const msg = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  const nonce = nacl.randomBytes(nacl.box.nonceLength); // 24 random bytes
  const box = nacl.box(msg, nonce, b64decode(receiverPublicKeyB64), b64decode(senderSecretKeyB64));
  if (!box) throw new Error('seal failed');
  return {
    nonce: b64encode(nonce),
    box: b64encode(box),
    from: publicKeyFromSecret(senderSecretKeyB64),
  };
}

/** Decrypts an envelope. Returns null if the key is wrong or the MAC does not verify. */
export function openEnvelope(
  env: Envelope,
  receiverSecretKeyB64: string,
  senderPublicKeyB64?: string,
): Uint8Array | null {
  const senderPub = senderPublicKeyB64 ?? env.from;
  if (!senderPub) return null;
  return nacl.box.open(
    b64decode(env.box),
    b64decode(env.nonce),
    b64decode(senderPub),
    b64decode(receiverSecretKeyB64),
  );
}

/** Envelope -> opaque string for `payloadEncrypted` (the only thing the relay sees). */
export function encodeOpaque(env: Envelope): string {
  return Buffer.from(JSON.stringify(env), 'utf8').toString('base64');
}

/** Opaque string -> envelope. Throws if the format is invalid. */
export function decodeOpaque(opaque: string): Envelope {
  const env = JSON.parse(Buffer.from(opaque, 'base64').toString('utf8')) as Envelope;
  if (typeof env.nonce !== 'string' || typeof env.box !== 'string' || typeof env.from !== 'string') {
    throw new Error('invalid envelope');
  }
  return env;
}

/** Shortcut: encrypts and directly returns the opaque string ready for `payloadEncrypted`. */
export function sealToOpaque(
  plaintext: string | Uint8Array,
  receiverPublicKeyB64: string,
  senderSecretKeyB64: string,
): string {
  return encodeOpaque(seal(plaintext, receiverPublicKeyB64, senderSecretKeyB64));
}

/** Shortcut: opens an opaque string. Null on failure. */
export function openFromOpaque(
  opaque: string,
  receiverSecretKeyB64: string,
  senderPublicKeyB64?: string,
): Uint8Array | null {
  try {
    return openEnvelope(decodeOpaque(opaque), receiverSecretKeyB64, senderPublicKeyB64);
  } catch {
    return null;
  }
}
