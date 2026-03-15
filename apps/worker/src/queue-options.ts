export type QueueOptionSet = {
  attempts: number;
  timeoutMs: number;
  concurrency: number;
  backoff: {
    type: 'exponential';
    delayMs: number;
    maxDelayMs: number;
  };
};

export type WorkerQueueRuntimeEnv = {
  QUEUE_MATCH_EVAL_ATTEMPTS: number;
  QUEUE_JOB_TIMEOUT_MS: number;
  QUEUE_CONCURRENCY: number;
  QUEUE_TRIAGE_ATTEMPTS: number;
  QUEUE_TRIAGE_CONCURRENCY: number;
  NOTIFICATION_MAX_ATTEMPTS: number;
  NOTIFICATION_QUEUE_CONCURRENCY: number;
};

export function buildQueueOptions(env: WorkerQueueRuntimeEnv) {
  const matchEvaluation: QueueOptionSet = {
    attempts: env.QUEUE_MATCH_EVAL_ATTEMPTS,
    timeoutMs: env.QUEUE_JOB_TIMEOUT_MS,
    concurrency: env.QUEUE_CONCURRENCY,
    backoff: { type: 'exponential', delayMs: 3000, maxDelayMs: 60_000 }
  };

  const reportTriage: QueueOptionSet = {
    attempts: env.QUEUE_TRIAGE_ATTEMPTS,
    timeoutMs: 15_000,
    concurrency: env.QUEUE_TRIAGE_CONCURRENCY,
    backoff: { type: 'exponential', delayMs: 2000, maxDelayMs: 120_000 }
  };

  const notificationDelivery: QueueOptionSet = {
    attempts: env.NOTIFICATION_MAX_ATTEMPTS,
    timeoutMs: 20_000,
    concurrency: env.NOTIFICATION_QUEUE_CONCURRENCY,
    backoff: { type: 'exponential', delayMs: 5000, maxDelayMs: 300_000 }
  };

  return {
    matchEvaluation,
    reportTriage,
    notificationDelivery
  };
}
