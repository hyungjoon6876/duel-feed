import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleMatchEvaluation,
  type HandlerDeps,
  type HandlerResult,
  type MatchSnapshot,
  type MatchStateAdapter,
  type DistributedLock,
  type OperationProgressReporter
} from './match-evaluation-handler.ts';
import { MockAiProvider } from '../ai/ai-provider-adapter.ts';
import type { MatchEvaluationJob } from '@duel-feed/types';

// --- Test helpers ---

function makeJob(overrides: Partial<MatchEvaluationJob> = {}): MatchEvaluationJob {
  return {
    jobVersion: 1,
    matchId: 'match-001',
    requestedBy: 'user-001',
    requestedAt: new Date().toISOString(),
    source: 'create_match',
    idempotencyKey: 'match:match-001:eval:v1',
    traceId: 'trace-001',
    operationId: 'op-001',
    priority: 'normal',
    ...overrides
  };
}

function makeMatch(overrides: Partial<MatchSnapshot> = {}): MatchSnapshot {
  return {
    id: 'match-001',
    status: 'evaluating',
    evaluationAttempts: 0,
    leftCharacter: { id: 'char-l', name: 'Hero', coreStats: { power: 80, speed: 70, range: 50, durability: 90 }, traits: {} },
    rightCharacter: { id: 'char-r', name: 'Villain', coreStats: { power: 75, speed: 85, range: 60, durability: 70 }, traits: {} },
    title: 'Epic Battle',
    description: null,
    ...overrides
  };
}

function createMockMatchState(match: MatchSnapshot | null = makeMatch()): MatchStateAdapter & { updates: Array<{ method: string; args: unknown[] }> } {
  const updates: Array<{ method: string; args: unknown[] }> = [];
  return {
    updates,
    async getMatchForEvaluation(matchId: string) {
      return match?.id === matchId ? match : null;
    },
    async completeSuccess(matchId, aiResult) {
      updates.push({ method: 'completeSuccess', args: [matchId, aiResult] });
      return { ok: true as const };
    },
    async completeFailure(matchId, errorCode, finalFailure, providerAttempted) {
      updates.push({ method: 'completeFailure', args: [matchId, errorCode, finalFailure, providerAttempted] });
      return { ok: true as const };
    }
  };
}

function createMockLock(succeeds = true): DistributedLock & { acquiredKeys: string[]; releasedKeys: string[] } {
  const acquiredKeys: string[] = [];
  const releasedKeys: string[] = [];
  return {
    acquiredKeys,
    releasedKeys,
    async acquire(key, _ttlMs) {
      acquiredKeys.push(key);
      return succeeds;
    },
    async release(key) {
      releasedKeys.push(key);
    }
  };
}

function createMockOps(): OperationProgressReporter & { reports: Array<{ operationId: string; update: unknown }> } {
  const reports: Array<{ operationId: string; update: unknown }> = [];
  return {
    reports,
    async report(operationId, update) {
      reports.push({ operationId, update });
    }
  };
}

function makeDeps(overrides: Partial<HandlerDeps> = {}): HandlerDeps & {
  ai: MockAiProvider;
  matchState: ReturnType<typeof createMockMatchState>;
  lock: ReturnType<typeof createMockLock>;
  operations: ReturnType<typeof createMockOps>;
} {
  const ai = new MockAiProvider();
  const matchState = createMockMatchState();
  const lock = createMockLock();
  const operations = createMockOps();
  return { ai, matchState, lock, operations, ...overrides } as ReturnType<typeof makeDeps>;
}

// --- Tests ---

test('success: AI evaluation completes and match transitions to evaluated', async () => {
  const deps = makeDeps();
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'success');
  assert.equal(result.matchId, 'match-001');

  // Verify match state was updated
  assert.equal(deps.matchState.updates.length, 1);
  assert.equal(deps.matchState.updates[0].method, 'completeSuccess');
  assert.equal(deps.matchState.updates[0].args[0], 'match-001');

  // Verify lock lifecycle
  assert.deepEqual(deps.lock.acquiredKeys, ['lock:match:match-001']);
  assert.deepEqual(deps.lock.releasedKeys, ['lock:match:match-001']);

  // Verify operation progress reports
  const opStatuses = deps.operations.reports.map(r => (r.update as Record<string, unknown>).status);
  assert.ok(opStatuses.includes('running'));
  assert.ok(opStatuses.includes('succeeded'));

  // Verify AI was called
  assert.equal(deps.ai.getCallCount(), 1);
});

test('noop: match not found returns noop with match_not_found reason', async () => {
  const deps = makeDeps();
  deps.matchState = createMockMatchState(null);
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'match_not_found');
  }

  // Operation should be marked as failed
  const lastOp = deps.operations.reports.at(-1);
  assert.equal((lastOp?.update as Record<string, unknown>).status, 'failed');

  // AI should NOT be called
  assert.equal(deps.ai.getCallCount(), 0);
});

test('noop: match status is archived → no-op success (PLAN 9.3.1 rule 3)', async () => {
  const deps = makeDeps();
  deps.matchState = createMockMatchState(makeMatch({ status: 'archived' }));
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'match_archived');
  }

  // Operation should be marked succeeded (not DLQ'd)
  const lastOp = deps.operations.reports.at(-1);
  assert.equal((lastOp?.update as Record<string, unknown>).status, 'succeeded');
  assert.equal(deps.ai.getCallCount(), 0);
});

test('noop: match status is limited → no-op success (PLAN 9.3.1 rule 3)', async () => {
  const deps = makeDeps();
  deps.matchState = createMockMatchState(makeMatch({ status: 'limited' }));
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'match_limited');
  }
  assert.equal(deps.ai.getCallCount(), 0);
});

test('noop: match status is evaluated → no-op (PLAN 9.4 rule 2)', async () => {
  const deps = makeDeps();
  deps.matchState = createMockMatchState(makeMatch({ status: 'evaluated' }));
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'not_evaluating');
  }
  assert.equal(deps.ai.getCallCount(), 0);
});

test('lock_failed: cannot acquire lock returns lock_failed', async () => {
  const deps = makeDeps();
  deps.lock = createMockLock(false);
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'lock_failed');
  assert.equal(result.matchId, 'match-001');
  assert.equal(deps.ai.getCallCount(), 0);
});

test('lock_failed with high attempts → final_failure (lock_contention)', async () => {
  const deps = makeDeps();
  deps.matchState = createMockMatchState(makeMatch({ evaluationAttempts: 3 }));
  deps.lock = createMockLock(false);
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'final_failure');
  if (result.outcome === 'final_failure') {
    assert.equal(result.failureCode, 'lock_not_acquired');
  }

  // Match state should be marked as final failure
  assert.equal(deps.matchState.updates.length, 1);
  assert.equal(deps.matchState.updates[0].method, 'completeFailure');
  assert.deepEqual(deps.matchState.updates[0].args, ['match-001', 'lock_contention', true, false]);
});

test('retry: provider_timeout on first attempt returns retry with backoff', async () => {
  const deps = makeDeps();
  deps.ai.setScenario('provider_timeout');
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'retry');
  if (result.outcome === 'retry') {
    assert.equal(result.failureCode, 'provider_timeout');
    assert.ok(result.backoffMs > 0);
  }

  // Match state should record attempt but NOT final failure
  assert.equal(deps.matchState.updates.length, 1);
  assert.equal(deps.matchState.updates[0].method, 'completeFailure');
  const [_id, _code, finalFailure, providerAttempted] = deps.matchState.updates[0].args as [string, string, boolean, boolean];
  assert.equal(finalFailure, false);
  assert.equal(providerAttempted, true);

  // Lock should still be released
  assert.deepEqual(deps.lock.releasedKeys, ['lock:match:match-001']);
});

test('final_failure: non-retryable error (invalid_prompt) → immediate final failure', async () => {
  const deps = makeDeps();
  deps.ai.setScenario('invalid_prompt');
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'final_failure');
  if (result.outcome === 'final_failure') {
    assert.equal(result.failureCode, 'invalid_prompt');
  }

  // Match should be marked evaluation_failed with mapped error code
  assert.equal(deps.matchState.updates[0].method, 'completeFailure');
  const [, errorCode, final, attempted] = deps.matchState.updates[0].args as [string, string, boolean, boolean];
  assert.equal(errorCode, 'invalid_prompt');
  assert.equal(final, true);
  assert.equal(attempted, true);

  // Operation should report failed
  const lastOp = deps.operations.reports.at(-1);
  assert.equal((lastOp?.update as Record<string, unknown>).status, 'failed');
  assert.equal((lastOp?.update as Record<string, unknown>).errorCode, 'invalid_prompt');
});

test('final_failure: provider_4xx_non_retryable maps to provider_non_retryable', async () => {
  const deps = makeDeps();
  deps.ai.setScenario('provider_4xx_non_retryable');
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'final_failure');
  const [, errorCode] = deps.matchState.updates[0].args as [string, string];
  assert.equal(errorCode, 'provider_non_retryable');
});

test('final_failure: invalid_output maps to ai_output_invalid (PLAN 9.6)', async () => {
  const deps = makeDeps();
  // invalid_output fails after 2 consecutive attempts
  deps.matchState = createMockMatchState(makeMatch({ evaluationAttempts: 1 }));
  deps.ai.setScenario('invalid_output');
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'final_failure');
  const [, errorCode] = deps.matchState.updates[0].args as [string, string];
  assert.equal(errorCode, 'ai_output_invalid');
});

test('retry: provider_rate_limited includes extra jitter (PLAN 9.6 rule 2)', async () => {
  const deps = makeDeps();
  deps.ai.setScenario('provider_rate_limited');
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'retry');
  if (result.outcome === 'retry') {
    // Base backoff for attempt 1 = 3000, plus 0-2000 jitter for rate_limited
    assert.ok(result.backoffMs >= 3000, `Expected backoffMs >= 3000, got ${result.backoffMs}`);
    assert.ok(result.backoffMs <= 5000, `Expected backoffMs <= 5000, got ${result.backoffMs}`);
  }
});

test('final_failure: exhausted retries (attempts=5) for retryable error', async () => {
  const deps = makeDeps();
  deps.matchState = createMockMatchState(makeMatch({ evaluationAttempts: 4 }));
  deps.ai.setScenario('network_error');
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'final_failure');
  if (result.outcome === 'final_failure') {
    assert.equal(result.failureCode, 'network_error');
  }
});

test('lock is always released even when AI throws', async () => {
  const lock = createMockLock(true);
  const operations = createMockOps();
  const matchState = createMockMatchState();

  const throwingAi: MockAiProvider = new MockAiProvider();
  throwingAi.evaluate = async () => { throw new Error('AI exploded'); };

  const deps: HandlerDeps = { ai: throwingAi, matchState, lock, operations };
  const job = makeJob();

  await assert.rejects(
    () => handleMatchEvaluation(job, deps),
    { message: 'AI exploded' }
  );

  // Lock must still be released (finally block)
  assert.deepEqual(lock.releasedKeys, ['lock:match:match-001']);
});

test('operation progress is reported at each stage', async () => {
  const deps = makeDeps();
  const job = makeJob();

  await handleMatchEvaluation(job, deps);

  // Should have at least 3 reports: running(10), running(40), succeeded(100)
  assert.ok(deps.operations.reports.length >= 3, `Expected >=3 reports, got ${deps.operations.reports.length}`);

  const progressValues = deps.operations.reports.map(r => (r.update as Record<string, unknown>).progress);
  assert.equal(progressValues[0], 10);
  assert.equal(progressValues[1], 40);
  assert.equal(progressValues.at(-1), 100);
});

test('completeSuccess race condition returns noop', async () => {
  const deps = makeDeps();
  // Override completeSuccess to simulate race condition
  deps.matchState.completeSuccess = async () => ({ ok: false as const, code: 'INVALID_STATE_TRANSITION' });
  const job = makeJob();

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'state_changed_during_eval');
  }
});

test('re_evaluate source processes same as create_match', async () => {
  const deps = makeDeps();
  const job = makeJob({ source: 're_evaluate', priority: 'high' });

  const result = await handleMatchEvaluation(job, deps);

  assert.equal(result.outcome, 'success');
  assert.equal(deps.ai.getCallCount(), 1);
});
