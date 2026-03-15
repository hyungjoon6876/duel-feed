import test from 'node:test';
import assert from 'node:assert/strict';
import { nextBackoffMs, shouldRetryMatchEvaluation } from './retry-policy.js';

test('invalid_output retries only once', () => {
  assert.equal(shouldRetryMatchEvaluation('invalid_output', 1), true);
  assert.equal(shouldRetryMatchEvaluation('invalid_output', 2), false);
  assert.equal(nextBackoffMs('invalid_output', 1), 3000);
  assert.equal(nextBackoffMs('invalid_output', 2), null);
});

test('lock_not_acquired retries up to third attempt only', () => {
  assert.equal(shouldRetryMatchEvaluation('lock_not_acquired', 1), true);
  assert.equal(shouldRetryMatchEvaluation('lock_not_acquired', 2), true);
  assert.equal(shouldRetryMatchEvaluation('lock_not_acquired', 3), false);
  assert.equal(nextBackoffMs('lock_not_acquired', 3), null);
});

test('provider_rate_limited includes +0~2s jitter', () => {
  const minJitter = nextBackoffMs('provider_rate_limited', 2, () => 0);
  const maxJitter = nextBackoffMs('provider_rate_limited', 2, () => 1);

  assert.equal(minJitter, 6000);
  assert.equal(maxJitter, 8000);
});

test('non-retryable codes return null backoff', () => {
  assert.equal(nextBackoffMs('invalid_prompt', 1), null);
  assert.equal(nextBackoffMs('provider_4xx_non_retryable', 1), null);
  assert.equal(nextBackoffMs('invalid_payload_version', 1), null);
});
