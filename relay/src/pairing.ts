import { randomInt } from 'node:crypto';

export const PAIRING_TTL_MS = 5 * 60 * 1000; // 5 min
export const PAIRING_CODE_DIGITS = 6;

export interface PairingCode {
  code: string;
  createdAt: number;
  expiresAt: number;
}

/**
 * Single-use pairing codes, 5 min TTL, in memory only.
 * The server NEVER stores private keys: only the ephemeral code.
 * (Optional SQLite persistence: not needed for the MVP; codes
 *  die with the process by design.)
 */
export class PairingStore {
  private codes = new Map<string, PairingCode>();

  constructor(
    private ttlMs: number = PAIRING_TTL_MS,
    private now: () => number = Date.now,
  ) {}

  /** Generates a 6-digit, single-use code (crypto-secure). */
  create(): PairingCode {
    let code: string;
    do {
      code = String(randomInt(0, 1_000_000)).padStart(PAIRING_CODE_DIGITS, '0');
    } while (this.codes.has(code));
    const t = this.now();
    const entry: PairingCode = { code, createdAt: t, expiresAt: t + this.ttlMs };
    this.codes.set(code, entry);
    return entry;
  }

  /**
   * Consumes a code: ALWAYS deletes it (single use) and returns the
   * entry only if it exists and has not expired. Null otherwise.
   */
  consume(code: string): PairingCode | null {
    const entry = this.codes.get(String(code).trim());
    this.codes.delete(String(code).trim());
    if (!entry) return null;
    if (this.now() > entry.expiresAt) return null;
    return entry;
  }

  /** Periodic cleanup of expired codes (best-effort). */
  prune(): number {
    const t = this.now();
    let n = 0;
    for (const [code, e] of this.codes) {
      if (t > e.expiresAt) {
        this.codes.delete(code);
        n++;
      }
    }
    return n;
  }

  size(): number {
    return this.codes.size;
  }
}
