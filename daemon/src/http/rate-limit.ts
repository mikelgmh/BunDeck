/**
 * Sliding-window RateLimiter (in memory, per key).
 *
 * Mirror of the relay's `RateLimiter` (`relay/src/ratelimit.ts`): same
 * semantics so both sides limit the same way (default 60/min). Here it is
 * used for LAN invitation redeem (`POST /remote/lan-redeem`) and
 * access attempts with no invitation: prevents scans/brute-force of the code.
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

  /** For tests: forgets all keys. */
  clear(): void {
    this.hits.clear();
  }
}
