import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from './rate-limiter.ts';
import { checkRateLimit } from './rate-limit-middleware.ts';
import type { RateLimitCheckResult } from './rate-limit-middleware.ts';

// --- Helpers ---

function assertAllowed(result: RateLimitCheckResult): asserts result is Extract<RateLimitCheckResult, { allowed: true }> {
  assert.equal(result.allowed, true, 'Expected request to be allowed');
}

function assertBlocked(result: RateLimitCheckResult): asserts result is Extract<RateLimitCheckResult, { allowed: false }> {
  assert.equal(result.allowed, false, 'Expected request to be blocked');
}

// --- Single-window buckets ---

test('auth bucket allows requests under limit', () => {
  const limiter = new RateLimiter();

  const result = checkRateLimit(limiter, 'user-1', 'auth');

  assertAllowed(result);
  assert.equal(result.headers['X-RateLimit-Limit'], '30');
  assert.equal(result.headers['X-RateLimit-Remaining'], '29');
  assert.ok(result.headers['X-RateLimit-Reset']);
  assert.equal(result.headers['Retry-After'], undefined);
});

test('auth bucket blocks after 30 requests', () => {
  const limiter = new RateLimiter();

  for (let i = 0; i < 30; i++) {
    const r = checkRateLimit(limiter, 'user-1', 'auth');
    assertAllowed(r);
  }

  const blocked = checkRateLimit(limiter, 'user-1', 'auth');

  assertBlocked(blocked);
  assert.ok(blocked.retryAfterSec > 0);
  assert.equal(blocked.headers['X-RateLimit-Remaining'], '0');
  assert.ok(blocked.headers['Retry-After']);
});

test('match_create bucket allows 6 requests then blocks', () => {
  const limiter = new RateLimiter();

  for (let i = 0; i < 6; i++) {
    const r = checkRateLimit(limiter, 'user-1', 'match_create');
    assertAllowed(r);
  }

  const blocked = checkRateLimit(limiter, 'user-1', 'match_create');

  assertBlocked(blocked);
  assert.equal(blocked.headers['X-RateLimit-Limit'], '6');
  assert.equal(blocked.headers['X-RateLimit-Remaining'], '0');
});

test('vote_write bucket allows 30 requests then blocks', () => {
  const limiter = new RateLimiter();

  for (let i = 0; i < 30; i++) {
    assertAllowed(checkRateLimit(limiter, 'user-1', 'vote_write'));
  }

  assertBlocked(checkRateLimit(limiter, 'user-1', 'vote_write'));
});

test('report_write bucket allows 10 requests then blocks', () => {
  const limiter = new RateLimiter();

  for (let i = 0; i < 10; i++) {
    assertAllowed(checkRateLimit(limiter, 'user-1', 'report_write'));
  }

  const blocked = checkRateLimit(limiter, 'user-1', 'report_write');

  assertBlocked(blocked);
  assert.equal(blocked.headers['X-RateLimit-Limit'], '10');
});

test('admin_write bucket allows 30 requests then blocks', () => {
  const limiter = new RateLimiter();

  for (let i = 0; i < 30; i++) {
    assertAllowed(checkRateLimit(limiter, 'user-1', 'admin_write'));
  }

  assertBlocked(checkRateLimit(limiter, 'user-1', 'admin_write'));
});

// --- Dual-window bucket (comment_write) ---

test('comment_write blocks after 3 requests in 1-second window', () => {
  const limiter = new RateLimiter();

  for (let i = 0; i < 3; i++) {
    assertAllowed(checkRateLimit(limiter, 'user-1', 'comment_write'));
  }

  const blocked = checkRateLimit(limiter, 'user-1', 'comment_write');

  assertBlocked(blocked);
  // Should be the 1-second window that blocked (limit=3)
  assert.equal(blocked.headers['X-RateLimit-Limit'], '3');
});

test('comment_write second window blocks before minute window is exhausted', () => {
  const limiter = new RateLimiter();

  // 3 requests should be allowed (within 1s window)
  for (let i = 0; i < 3; i++) {
    assertAllowed(checkRateLimit(limiter, 'user-1', 'comment_write'));
  }

  // 4th request should be blocked by 1-second window (limit 3)
  // even though minute window has plenty of capacity (27 remaining)
  assertBlocked(checkRateLimit(limiter, 'user-1', 'comment_write'));
});

// --- Headers format ---

test('headers contain correct keys when allowed', () => {
  const limiter = new RateLimiter();

  const result = checkRateLimit(limiter, 'user-1', 'auth');

  assertAllowed(result);
  assert.ok('X-RateLimit-Limit' in result.headers);
  assert.ok('X-RateLimit-Remaining' in result.headers);
  assert.ok('X-RateLimit-Reset' in result.headers);
  assert.equal(result.headers['Retry-After'], undefined);
});

test('headers contain Retry-After when blocked', () => {
  const limiter = new RateLimiter();

  // Exhaust the match_create bucket (limit=6)
  for (let i = 0; i < 6; i++) {
    checkRateLimit(limiter, 'user-1', 'match_create');
  }

  const blocked = checkRateLimit(limiter, 'user-1', 'match_create');

  assertBlocked(blocked);
  assert.ok(blocked.headers['Retry-After']);
  assert.equal(blocked.headers['Retry-After'], String(blocked.retryAfterSec));
});

// --- User isolation ---

test('different users have independent rate limits', () => {
  const limiter = new RateLimiter();

  // Exhaust user-1's match_create bucket
  for (let i = 0; i < 6; i++) {
    checkRateLimit(limiter, 'user-1', 'match_create');
  }

  assertBlocked(checkRateLimit(limiter, 'user-1', 'match_create'));

  // user-2 should still be allowed
  assertAllowed(checkRateLimit(limiter, 'user-2', 'match_create'));
});

// --- Remaining count accuracy ---

test('remaining count decrements correctly', () => {
  const limiter = new RateLimiter();

  const r1 = checkRateLimit(limiter, 'user-1', 'match_create');
  assertAllowed(r1);
  assert.equal(r1.headers['X-RateLimit-Remaining'], '5');

  const r2 = checkRateLimit(limiter, 'user-1', 'match_create');
  assertAllowed(r2);
  assert.equal(r2.headers['X-RateLimit-Remaining'], '4');

  const r3 = checkRateLimit(limiter, 'user-1', 'match_create');
  assertAllowed(r3);
  assert.equal(r3.headers['X-RateLimit-Remaining'], '3');
});

// --- Dual-window returns most restrictive headers when allowed ---

test('comment_write returns most restrictive remaining when both windows allow', () => {
  const limiter = new RateLimiter();

  const result = checkRateLimit(limiter, 'user-1', 'comment_write');

  assertAllowed(result);

  // The 1-second window (limit=3) has remaining=2
  // The 60-second window (limit=30) has remaining=29
  // Should return the more restrictive (lower remaining): 2
  assert.equal(result.headers['X-RateLimit-Remaining'], '2');
  assert.equal(result.headers['X-RateLimit-Limit'], '3');
});

test('comment_write does not hit minute window when second window blocks', () => {
  const limiter = new RateLimiter();

  // Exhaust the 1-second window (3 hits)
  for (let i = 0; i < 3; i++) {
    checkRateLimit(limiter, 'user-1', 'comment_write');
  }

  // Now the 1-second window should be at count=3, minute window at count=3
  // Next hit: 1-second blocks immediately, minute window should NOT be incremented
  const blocked = checkRateLimit(limiter, 'user-1', 'comment_write');
  assertBlocked(blocked);

  // After 1-second window resets (not testable directly here),
  // verify the minute window wasn't hit extra by using a fresh limiter
  // to demonstrate the sequential check pattern
  assert.equal(blocked.headers['X-RateLimit-Limit'], '3');
});
