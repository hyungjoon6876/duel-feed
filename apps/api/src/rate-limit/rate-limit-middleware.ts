import type { RateLimiter, RateLimitResult } from './rate-limiter.ts';
import { RATE_LIMIT_BUCKETS } from './rate-limiter.ts';

// --- Types ---

type BucketConfig = {
  name: string;
  limit: number;
  windowSec: number;
};

export type RateLimitCheckResult =
  | {
      allowed: true;
      headers: Record<string, string>;
    }
  | {
      allowed: false;
      retryAfterSec: number;
      headers: Record<string, string>;
    };

// --- Bucket name -> config(s) mapping ---

export type BucketName =
  | 'auth'
  | 'match_create'
  | 'vote_write'
  | 'comment_write'
  | 'report_write'
  | 'admin_write';

const BUCKET_CONFIGS: Record<BucketName, BucketConfig[]> = {
  auth: [RATE_LIMIT_BUCKETS.auth],
  match_create: [RATE_LIMIT_BUCKETS.matchCreate],
  vote_write: [RATE_LIMIT_BUCKETS.voteWrite],
  comment_write: [
    RATE_LIMIT_BUCKETS.commentWriteSecond,
    RATE_LIMIT_BUCKETS.commentWriteMinute,
  ],
  report_write: [RATE_LIMIT_BUCKETS.reportWrite],
  admin_write: [RATE_LIMIT_BUCKETS.adminWrite],
};

// --- Helpers ---

function buildHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(result.resetSec),
  };

  if (!result.allowed) {
    headers['Retry-After'] = String(result.retryAfterSec);
  }

  return headers;
}

// --- Main function ---

/**
 * Check rate limit for a user/key against a named bucket.
 *
 * For dual-window buckets (e.g. comment_write with 3/1s AND 30/60s),
 * windows are checked sequentially. If an earlier window rejects,
 * later windows are NOT hit (no wasted quota).
 *
 * When all windows allow, the headers reflect the most restrictive
 * window (lowest remaining count).
 */
export function checkRateLimit(
  limiter: RateLimiter,
  userId: string,
  bucket: BucketName,
): RateLimitCheckResult {
  const configs = BUCKET_CONFIGS[bucket];
  const results: RateLimitResult[] = [];

  for (const config of configs) {
    const result = limiter.hit(config, userId);

    if (!result.allowed) {
      return {
        allowed: false,
        retryAfterSec: result.retryAfterSec,
        headers: buildHeaders(result),
      };
    }

    results.push(result);
  }

  // All windows allowed -- return the most restrictive result (lowest remaining)
  const mostRestrictive = results.reduce((a, b) =>
    a.remaining <= b.remaining ? a : b,
  );

  return {
    allowed: true,
    headers: buildHeaders(mostRestrictive),
  };
}
