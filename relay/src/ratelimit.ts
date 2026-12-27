/**
 * Per-IP rate limiting with a sliding window (in memory).
 * Default: 60 messages/min (see relay.ts). The client validates nonce/counter;
 * the relay only requires nonce+exp to be present and rejects expired ones.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private limit: number = 60,
    private windowMs: number = 60_000,
    private now: () => number = Date.now,
  ) {}

  allow(key: string): boolean {
    const t = this.now();
    const arr = (this.hits.get(key) ?? []).filter((ts) => t - ts < this.windowMs);
    if (arr.length >= this.limit) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(t);
    this.hits.set(key, arr);
    return true;
  }

  /** For tests: forgets a key. */
  reset(key: string): void {
    this.hits.delete(key);
  }
}
