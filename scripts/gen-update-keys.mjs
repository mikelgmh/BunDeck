#!/usr/bin/env node
/**
 * gen-update-keys.mjs — generates the ed25519 key pair for signing bundles.
 *
 * Usage: node scripts/gen-update-keys.mjs
 *   - Writes the public key to launcher/UPDATE_PUBKEY (committed).
 *   - Prints the private seed ONCE: save it as the CI secret
 *     `BUNDECK_UPDATE_PRIVKEY` (64 hex chars; the legacy
 *     `LIBREDECK_UPDATE_PRIVKEY` is still accepted for 1 release). Do not commit it.
 */
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const privJwk = privateKey.export({ format: 'jwk' });
const pubJwk = publicKey.export({ format: 'jwk' });
const seedHex = Buffer.from(privJwk.d, 'base64url').toString('hex');
const pubHex = Buffer.from(pubJwk.x, 'base64url').toString('hex');

writeFileSync(new URL('../launcher/UPDATE_PUBKEY', import.meta.url), pubHex + '\n');
console.log('Pública (commiteada en launcher/UPDATE_PUBKEY):');
console.log(pubHex);
console.log('');
console.log('PRIVADA — guarda como secret BUNDECK_UPDATE_PRIVKEY (no commitear):');
console.log(seedHex);
