import type { MatchEvaluationJob } from '@duel-feed/types';
import type { MatchEvaluationFailureCode } from '../retry-policy.ts';
import { decideEvaluationAttempt } from '../match-evaluation-state.ts';
import type { AiProviderAdapter, AiEvaluationInput } from '../ai/ai-provider-adapter.ts';

// --- Dependency contracts (injected for testability) ---

export type MatchStatus = 'draft' | 'evaluating' | 'evaluated' | 'evaluation_failed' | 'limited' | 'archived';

export type MatchSnapshot = {
  id: string;
  status: MatchStatus;
  evaluationAttempts: number;
  leftCharacter: AiEvaluationInput['leftCharacter'];
  rightCharacter: AiEvaluationInput['rightCharacter'];
  title: string;
  description: string | null;
};

export interface MatchStateAdapter {
  getMatchForEvaluation(matchId: string): Promise<MatchSnapshot | null>;
  completeSuccess(matchId: string, aiResult: Record<string, unknown>): Promise<{ ok: true } | { ok: false; code: string }>;
  completeFailure(matchId: string, errorCode: string, finalFailure: boolean, providerAttempted: boolean): Promise<{ ok: true } | { ok: false; code: string }>;
}

export interface DistributedLock {
  acquire(key: string, ttlMs: number): Promise<boolean>;
  release(key: string): Promise<void>;
}

export interface OperationProgressReporter {
  report(operationId: string, update: {
    status: 'running' | 'succeeded' | 'failed';
    progress: number;
    result?: Record<string, unknown>;
    errorCode?: string;
    errorMessage?: string;
  }): Promise<void>;
}

// --- Handler result ---

export type HandlerResult =
  | { outcome: 'success'; matchId: string }
  | { outcome: 'noop'; matchId: string; reason: string }
  | { outcome: 'retry'; matchId: string; failureCode: MatchEvaluationFailureCode; backoffMs: number }
  | { outcome: 'final_failure'; matchId: string; failureCode: MatchEvaluationFailureCode }
  | { outcome: 'lock_failed'; matchId: string };

export type HandlerDeps = {
  ai: AiProviderAdapter;
  matchState: MatchStateAdapter;
  lock: DistributedLock;
  operations: OperationProgressReporter;
};

const LOCK_TTL_MS = 60_000;

/**
 * Core match evaluation job handler.
 *
 * Orchestrates: payload → lock → AI call → state transition → operation callback.
 * Follows PLAN sections 9.1–9.6 exactly.
 */
export async function handleMatchEvaluation(
  job: MatchEvaluationJob,
  deps: HandlerDeps
): Promise<HandlerResult> {
  const { matchId, operationId } = job;
  const lockKey = `lock:match:${matchId}`;

  // 1. Report operation as running
  await deps.operations.report(operationId, { status: 'running', progress: 10 });

  // 2. Fetch match snapshot (status + characters)
  const match = await deps.matchState.getMatchForEvaluation(matchId);
  if (!match) {
    await deps.operations.report(operationId, {
      status: 'failed',
      progress: 100,
      errorCode: 'resource_not_found',
      errorMessage: `Match ${matchId} not found`
    });
    return { outcome: 'noop', matchId, reason: 'match_not_found' };
  }

  // 3. PLAN 9.3.1 rule 3: archived|limited → no-op success (don't DLQ)
  if (match.status === 'archived' || match.status === 'limited') {
    await deps.operations.report(operationId, {
      status: 'succeeded',
      progress: 100,
      result: { skipped: true, reason: `match_${match.status}` }
    });
    return { outcome: 'noop', matchId, reason: `match_${match.status}` };
  }

  // 4. PLAN 9.4 rule 2: not 'evaluating' → no-op success
  if (match.status !== 'evaluating') {
    await deps.operations.report(operationId, {
      status: 'succeeded',
      progress: 100,
      result: { skipped: true, reason: 'not_evaluating' }
    });
    return { outcome: 'noop', matchId, reason: 'not_evaluating' };
  }

  // 5. Acquire distributed lock (PLAN 9.4 rule 3)
  const acquired = await deps.lock.acquire(lockKey, LOCK_TTL_MS);
  if (!acquired) {
    const decision = decideEvaluationAttempt({
      failureCode: 'lock_not_acquired',
      attemptsMade: match.evaluationAttempts
    });

    if (decision.type === 'final_failure') {
      await deps.matchState.completeFailure(matchId, 'lock_contention', true, false);
      await deps.operations.report(operationId, {
        status: 'failed',
        progress: 100,
        errorCode: 'lock_contention',
        errorMessage: 'Failed to acquire evaluation lock after max retries'
      });
      return { outcome: 'final_failure', matchId, failureCode: 'lock_not_acquired' };
    }

    return { outcome: 'lock_failed', matchId };
  }

  try {
    // 6. Call AI provider
    await deps.operations.report(operationId, { status: 'running', progress: 40 });

    const aiResult = await deps.ai.evaluate({
      matchId,
      leftCharacter: match.leftCharacter,
      rightCharacter: match.rightCharacter,
      title: match.title,
      description: match.description
    });

    // 7. Decide outcome
    const decision = decideEvaluationAttempt({
      failureCode: aiResult.ok ? null : aiResult.failureCode,
      attemptsMade: match.evaluationAttempts + 1
    });

    // 8. Apply state transition
    if (decision.type === 'success' && aiResult.ok) {
      const updateResult = await deps.matchState.completeSuccess(matchId, aiResult.result);

      if (!updateResult.ok) {
        // Race condition: match status changed between read and write
        return { outcome: 'noop', matchId, reason: 'state_changed_during_eval' };
      }

      await deps.operations.report(operationId, {
        status: 'succeeded',
        progress: 100,
        result: aiResult.result
      });

      return { outcome: 'success', matchId };
    }

    if (decision.type === 'final_failure' && !aiResult.ok) {
      const errorCodeMapping: Record<MatchEvaluationFailureCode, string> = {
        provider_timeout: 'provider_timeout',
        provider_rate_limited: 'provider_rate_limited',
        network_error: 'network_error',
        invalid_output: 'ai_output_invalid',
        invalid_prompt: 'invalid_prompt',
        provider_4xx_non_retryable: 'provider_non_retryable',
        lock_not_acquired: 'lock_contention',
        invalid_payload_version: 'invalid_payload_version'
      };

      const mappedErrorCode = errorCodeMapping[aiResult.failureCode];
      await deps.matchState.completeFailure(matchId, mappedErrorCode, true, true);

      await deps.operations.report(operationId, {
        status: 'failed',
        progress: 100,
        errorCode: mappedErrorCode,
        errorMessage: aiResult.message
      });

      return { outcome: 'final_failure', matchId, failureCode: aiResult.failureCode };
    }

    if (decision.type === 'retry' && !aiResult.ok) {
      // Increment attempts but keep status as evaluating
      await deps.matchState.completeFailure(matchId, aiResult.failureCode, false, true);

      await deps.operations.report(operationId, {
        status: 'running',
        progress: 30
      });

      return { outcome: 'retry', matchId, failureCode: aiResult.failureCode, backoffMs: decision.backoffMs };
    }

    // Defensive: should not reach here
    return { outcome: 'noop', matchId, reason: 'unexpected_decision_state' };
  } finally {
    await deps.lock.release(lockKey);
  }
}
