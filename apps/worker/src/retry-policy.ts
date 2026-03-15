export type MatchEvaluationFailureCode =
  | 'provider_timeout'
  | 'provider_rate_limited'
  | 'network_error'
  | 'invalid_output'
  | 'invalid_prompt'
  | 'provider_4xx_non_retryable'
  | 'lock_not_acquired'
  | 'invalid_payload_version';

const MAX_ATTEMPTS = 5;
const MAX_BACKOFF_MS = 60_000;
const BASE_BACKOFF_MS = 3_000;

function exponentialBackoffMs(attemptsMade: number) {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, attemptsMade - 1), MAX_BACKOFF_MS);
}

export function shouldRetryMatchEvaluation(failureCode: MatchEvaluationFailureCode, attemptsMade: number): boolean {
  if (attemptsMade >= MAX_ATTEMPTS) return false;

  switch (failureCode) {
    case 'invalid_output':
      // invalid_output은 최초 1회만 재시도(총 2회 실패 시 종료)
      return attemptsMade < 2;
    case 'lock_not_acquired':
      // lock_not_acquired는 최대 3회까지만 재시도
      return attemptsMade < 3;
    case 'invalid_prompt':
    case 'provider_4xx_non_retryable':
    case 'invalid_payload_version':
      return false;
    default:
      return true;
  }
}

export function nextBackoffMs(
  failureCode: MatchEvaluationFailureCode,
  attemptsMade: number,
  rng: () => number = Math.random
): number | null {
  if (!shouldRetryMatchEvaluation(failureCode, attemptsMade)) return null;

  const base = exponentialBackoffMs(attemptsMade);

  if (failureCode === 'provider_rate_limited') {
    // provider_rate_limited는 +0~2초 지터를 추가
    const jitterMs = Math.floor(Math.min(Math.max(rng(), 0), 1) * 2_000);
    return base + jitterMs;
  }

  return base;
}
