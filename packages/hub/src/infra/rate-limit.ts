// --------------------------------------------------------
// Fixed-window per-key rate limiter (single-node premise).
// --------------------------------------------------------
export class RateLimiter {
  private buckets = new Map<string, { windowStart: number; count: number }>();
  constructor(private readonly windowMs = 60_000) {}

  allow(key: string, limit: number, now = Date.now()): { ok: boolean; retryAfterSec: number } {
    const bucket = this.buckets.get(key);
    if (!bucket || now - bucket.windowStart >= this.windowMs) {
      this.buckets.set(key, { windowStart: now, count: 1 });
      return { ok: true, retryAfterSec: 0 };
    }
    if (bucket.count >= limit) {
      return {
        ok: false,
        retryAfterSec: Math.max(1, Math.ceil((bucket.windowStart + this.windowMs - now) / 1000)),
      };
    }
    bucket.count += 1;
    return { ok: true, retryAfterSec: 0 };
  }
}
