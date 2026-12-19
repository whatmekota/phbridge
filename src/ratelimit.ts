/**
 * Requests a second per address: a bucket that refills steadily and holds a
 * small burst, so a script stuck in a loop can't flood playhound. No ctx.
 */

export interface RateLimiter {
  /** Count one request from `key`: ok, or how many seconds until the next would be. */
  take: (key: string) => { ok: true } | { ok: false, retryAfterS: number }
}

export function createRateLimiter(o: { perSecond?: number, burst?: number, now?: () => number, maxKeys?: number } = {}): RateLimiter {
  const rate = o.perSecond ?? 20
  const burst = o.burst ?? 40
  const now = o.now ?? (() => Date.now())
  const maxKeys = o.maxKeys ?? 500
  const buckets = new Map<string, { tokens: number, at: number }>()
  return {
    take(key) {
      const t = now()
      let b = buckets.get(key)
      if (!b) {
        // Forget the quietest when there are too many addresses.
        if (buckets.size >= maxKeys) {
          const oldest = [...buckets].sort((x, y) => x[1].at - y[1].at)[0]
          if (oldest)
            buckets.delete(oldest[0])
        }
        b = { tokens: burst, at: t }
        buckets.set(key, b)
      }
      b.tokens = Math.min(burst, b.tokens + ((t - b.at) / 1000) * rate)
      b.at = t
      if (b.tokens >= 1) {
        b.tokens -= 1
        return { ok: true }
      }
      return { ok: false, retryAfterS: Math.max(1, Math.ceil((1 - b.tokens) / rate)) }
    },
  }
}
