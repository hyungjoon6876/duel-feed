import { nextBackoffMs, shouldRetryMatchEvaluation, type MatchEvaluationFailureCode } from './retry-policy.ts';

export type EvaluationAttemptDecision =
  | { type: 'success'; nextStatus: 'evaluated'; final: true; backoffMs: null }
  | { type: 'retry'; nextStatus: 'evaluating'; final: false; backoffMs: number }
  | { type: 'final_failure'; nextStatus: 'evaluation_failed'; final: true; backoffMs: null };

export function decideEvaluationAttempt(params: {
  failureCode: MatchEvaluationFailureCode | null;
  attemptsMade: number;
  rng?: () => number;
}): EvaluationAttemptDecision {
  if (params.failureCode === null) {
    return { type: 'success', nextStatus: 'evaluated', final: true, backoffMs: null };
  }

  if (!shouldRetryMatchEvaluation(params.failureCode, params.attemptsMade)) {
    return { type: 'final_failure', nextStatus: 'evaluation_failed', final: true, backoffMs: null };
  }

  const backoffMs = nextBackoffMs(params.failureCode, params.attemptsMade, params.rng);
  if (backoffMs === null) {
    return { type: 'final_failure', nextStatus: 'evaluation_failed', final: true, backoffMs: null };
  }

  return { type: 'retry', nextStatus: 'evaluating', final: false, backoffMs };
}
