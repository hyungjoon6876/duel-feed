import test from 'node:test';
import assert from 'node:assert/strict';
import { decideEvaluationAttempt } from './match-evaluation-state.ts';

test('success path returns evaluated decision', () => {
  const decision = decideEvaluationAttempt({ failureCode: null, attemptsMade: 1 });
  assert.deepEqual(decision, {
    type: 'success',
    nextStatus: 'evaluated',
    final: true,
    backoffMs: null
  });
});

test('retryable failure schedules retry with backoff', () => {
  const decision = decideEvaluationAttempt({
    failureCode: 'provider_rate_limited',
    attemptsMade: 2,
    rng: () => 0.5
  });

  assert.equal(decision.type, 'retry');
  if (decision.type === 'retry') {
    assert.equal(decision.nextStatus, 'evaluating');
    assert.equal(decision.final, false);
    assert.equal(decision.backoffMs, 7000);
  }
});

test('non-retryable or exhausted attempts become final failure', () => {
  const invalidPrompt = decideEvaluationAttempt({ failureCode: 'invalid_prompt', attemptsMade: 1 });
  assert.deepEqual(invalidPrompt, {
    type: 'final_failure',
    nextStatus: 'evaluation_failed',
    final: true,
    backoffMs: null
  });

  const exhausted = decideEvaluationAttempt({ failureCode: 'network_error', attemptsMade: 5 });
  assert.deepEqual(exhausted, {
    type: 'final_failure',
    nextStatus: 'evaluation_failed',
    final: true,
    backoffMs: null
  });
});
