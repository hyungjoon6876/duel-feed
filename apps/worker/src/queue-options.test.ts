import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQueueOptions } from './queue-options.js';

test('buildQueueOptions maps env values to queue options', () => {
  const options = buildQueueOptions({
    QUEUE_MATCH_EVAL_ATTEMPTS: 5,
    QUEUE_JOB_TIMEOUT_MS: 45_000,
    QUEUE_CONCURRENCY: 6,
    QUEUE_TRIAGE_ATTEMPTS: 7,
    QUEUE_TRIAGE_CONCURRENCY: 4,
    NOTIFICATION_MAX_ATTEMPTS: 8,
    NOTIFICATION_QUEUE_CONCURRENCY: 11
  });

  assert.deepEqual(options.matchEvaluation, {
    attempts: 5,
    timeoutMs: 45_000,
    concurrency: 6,
    backoff: { type: 'exponential', delayMs: 3000, maxDelayMs: 60_000 }
  });

  assert.deepEqual(options.reportTriage, {
    attempts: 7,
    timeoutMs: 15_000,
    concurrency: 4,
    backoff: { type: 'exponential', delayMs: 2000, maxDelayMs: 120_000 }
  });

  assert.deepEqual(options.notificationDelivery, {
    attempts: 8,
    timeoutMs: 20_000,
    concurrency: 11,
    backoff: { type: 'exponential', delayMs: 5000, maxDelayMs: 300_000 }
  });
});
