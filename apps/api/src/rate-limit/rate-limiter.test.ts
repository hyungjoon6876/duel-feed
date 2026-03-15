import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from './rate-limiter.js';

test('allows requests under the limit and blocks over limit', () => {
  const limiter = new RateLimiter();
  const bucket = { name: 'vote_write', limit: 2, windowSec: 60 };
  const now = Date.now();

  const first = limiter.hit(bucket, 'user-1:match-1', now);
  const second = limiter.hit(bucket, 'user-1:match-1', now + 10);
  const third = limiter.hit(bucket, 'user-1:match-1', now + 20);

  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.equal(second.remaining, 0);
  assert.equal(third.allowed, false);
  assert.equal(third.retryAfterSec > 0, true);
});

test('resets counter after window expires', () => {
  const limiter = new RateLimiter();
  const bucket = { name: 'auth', limit: 1, windowSec: 1 };
  const now = Date.now();

  const first = limiter.hit(bucket, 'ip:session', now);
  const blocked = limiter.hit(bucket, 'ip:session', now + 100);
  const reset = limiter.hit(bucket, 'ip:session', now + 1200);

  assert.equal(first.allowed, true);
  assert.equal(blocked.allowed, false);
  assert.equal(reset.allowed, true);
  assert.equal(reset.remaining, 0);
});
