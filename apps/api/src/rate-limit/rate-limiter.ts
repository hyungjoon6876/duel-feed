type BucketConfig = {
  name: string;
  limit: number;
  windowSec: number;
};

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSec: number;
  retryAfterSec: number;
};

export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();

  hit(bucket: BucketConfig, key: string, now = Date.now()): RateLimitResult {
    const storageKey = `${bucket.name}:${key}`;
    const current = this.buckets.get(storageKey);

    if (!current || now >= current.resetAtMs) {
      const resetAtMs = now + bucket.windowSec * 1000;
      const created = { count: 1, resetAtMs };
      this.buckets.set(storageKey, created);

      return {
        allowed: true,
        limit: bucket.limit,
        remaining: Math.max(bucket.limit - created.count, 0),
        resetSec: Math.ceil((resetAtMs - now) / 1000),
        retryAfterSec: 0
      };
    }

    if (current.count >= bucket.limit) {
      const retryAfterSec = Math.max(Math.ceil((current.resetAtMs - now) / 1000), 1);
      return {
        allowed: false,
        limit: bucket.limit,
        remaining: 0,
        resetSec: retryAfterSec,
        retryAfterSec
      };
    }

    current.count += 1;

    return {
      allowed: true,
      limit: bucket.limit,
      remaining: Math.max(bucket.limit - current.count, 0),
      resetSec: Math.max(Math.ceil((current.resetAtMs - now) / 1000), 1),
      retryAfterSec: 0
    };
  }
}

export const RATE_LIMIT_BUCKETS = {
  auth: { name: 'auth', limit: 30, windowSec: 60 },
  matchCreate: { name: 'match_create', limit: 6, windowSec: 60 },
  voteWrite: { name: 'vote_write', limit: 30, windowSec: 60 },
  commentWriteSecond: { name: 'comment_write_sec', limit: 3, windowSec: 1 },
  commentWriteMinute: { name: 'comment_write_min', limit: 30, windowSec: 60 },
  reportWrite: { name: 'report_write', limit: 10, windowSec: 60 },
  adminWrite: { name: 'admin_write', limit: 30, windowSec: 60 }
} as const;
