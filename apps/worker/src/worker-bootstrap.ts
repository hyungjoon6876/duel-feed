import { Worker, type Job, type ConnectionOptions } from 'bullmq';
import type { MatchEvaluationJob, ReportTriageJob, NotificationDeliveryJob } from '@duel-feed/types';
import { validateQueuePayload } from './queue-validation.ts';
import { buildQueueOptions, type QueueOptionSet } from './queue-options.ts';
import { handleMatchEvaluation, type HandlerDeps as MatchEvalDeps } from './handlers/match-evaluation-handler.ts';
import { handleReportTriage, type TriageHandlerDeps } from './handlers/report-triage-handler.ts';
import { handleNotificationDelivery, type NotificationHandlerDeps } from './handlers/notification-delivery-handler.ts';

// --- Structured logging ---

type LogEntry = {
  level: 'info' | 'warn' | 'error';
  service: 'worker';
  queue: string;
  msg: string;
  jobId?: string;
  matchId?: string;
  reportId?: string;
  eventId?: string;
  outcome?: string;
  durationMs?: number;
  error?: string;
  [key: string]: unknown;
};

function log(entry: LogEntry) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
  if (entry.level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

// --- Queue processor factories ---

export function createMatchEvalProcessor(deps: MatchEvalDeps) {
  return async (job: Job) => {
    const start = Date.now();
    const raw = job.data as Record<string, unknown>;
    const parsed = validateQueuePayload('match-evaluation', raw);
    if (!parsed.ok) {
      log({
        level: 'error',
        service: 'worker',
        queue: 'match-evaluation',
        msg: parsed.failureCode === 'invalid_payload_version' ? 'unsupported job version' : 'payload schema error',
        jobId: job.id ?? undefined,
        error: parsed.reason
      });
      throw new Error(parsed.failureCode);
    }

    const payload: MatchEvaluationJob = parsed.payload;
    const result = await handleMatchEvaluation(payload, deps);

    log({
      level: result.outcome === 'final_failure' ? 'error' : 'info',
      service: 'worker',
      queue: 'match-evaluation',
      msg: `match-evaluation ${result.outcome}`,
      jobId: job.id ?? undefined,
      matchId: payload.matchId,
      outcome: result.outcome,
      durationMs: Date.now() - start
    });

    if (result.outcome === 'retry') {
      throw new Error(`retryable:${result.failureCode}`);
    }
    if (result.outcome === 'lock_failed') {
      throw new Error('retryable:lock_not_acquired');
    }

    return result;
  };
}

export function createTriageProcessor(deps: TriageHandlerDeps) {
  return async (job: Job) => {
    const start = Date.now();
    const raw = job.data as Record<string, unknown>;
    const parsed = validateQueuePayload('report-triage', raw);
    if (!parsed.ok) {
      log({
        level: 'error',
        service: 'worker',
        queue: 'report-triage',
        msg: parsed.failureCode === 'invalid_payload_version' ? 'unsupported job version' : 'payload schema error',
        jobId: job.id ?? undefined,
        error: parsed.reason
      });
      throw new Error(parsed.failureCode);
    }

    const payload: ReportTriageJob = parsed.payload;
    const result = await handleReportTriage(payload, deps);

    log({
      level: result.outcome === 'failed' ? 'error' : 'info',
      service: 'worker',
      queue: 'report-triage',
      msg: `report-triage ${result.outcome}`,
      jobId: job.id ?? undefined,
      reportId: payload.reportId,
      outcome: result.outcome,
      durationMs: Date.now() - start,
      ...(result.outcome === 'assigned' ? { latencyMs: result.latencyMs } : {})
    });

    if (result.outcome === 'retry') {
      throw new Error(`retryable:${result.failureCode}`);
    }

    return result;
  };
}

export function createNotificationProcessor(deps: NotificationHandlerDeps) {
  return async (job: Job) => {
    const start = Date.now();
    const raw = job.data as Record<string, unknown>;
    const parsed = validateQueuePayload('notification-delivery', raw);
    if (!parsed.ok) {
      log({
        level: 'error',
        service: 'worker',
        queue: 'notification-delivery',
        msg: parsed.failureCode === 'invalid_payload_version' ? 'unsupported job version' : 'payload schema error',
        jobId: job.id ?? undefined,
        error: parsed.reason
      });
      throw new Error(parsed.failureCode);
    }

    const payload: NotificationDeliveryJob = parsed.payload;
    const result = await handleNotificationDelivery(payload, deps);

    log({
      level: result.outcome === 'final_failure' ? 'error' : 'info',
      service: 'worker',
      queue: 'notification-delivery',
      msg: `notification-delivery ${result.outcome}`,
      jobId: job.id ?? undefined,
      eventId: payload.eventId,
      outcome: result.outcome,
      durationMs: Date.now() - start
    });

    if (result.outcome === 'retry') {
      throw new Error(`retryable:${result.failureCode}`);
    }

    return result;
  };
}

// --- Worker factory ---

function queueOptsToWorkerOpts(opts: QueueOptionSet) {
  return {
    concurrency: opts.concurrency
  };
}

export async function closeWorkers(workers: Array<{ close: () => Promise<unknown> }>) {
  const results = await Promise.allSettled(workers.map(worker => worker.close()));
  const firstRejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (firstRejected) {
    const reason = firstRejected.reason instanceof Error ? firstRejected.reason.message : String(firstRejected.reason);
    throw new Error(`worker_shutdown_failed:${reason}`);
  }
}

export type WorkerSet = {
  matchEvaluation: Worker;
  reportTriage: Worker;
  notificationDelivery: Worker;
  shutdown: () => Promise<void>;
};

export type BootstrapInput = {
  connection: ConnectionOptions;
  prefix: string;
  queueEnv: ReturnType<typeof buildQueueOptions>;
  matchEvalDeps: MatchEvalDeps;
  triageDeps: TriageHandlerDeps;
  notificationDeps: NotificationHandlerDeps;
};

export function createWorkers(input: BootstrapInput): WorkerSet {
  const { connection, prefix, queueEnv, matchEvalDeps, triageDeps, notificationDeps } = input;

  const matchEvaluation = new Worker(
    'match-evaluation',
    createMatchEvalProcessor(matchEvalDeps),
    {
      connection,
      prefix,
      ...queueOptsToWorkerOpts(queueEnv.matchEvaluation)
    }
  );

  const reportTriage = new Worker(
    'report-triage',
    createTriageProcessor(triageDeps),
    {
      connection,
      prefix,
      ...queueOptsToWorkerOpts(queueEnv.reportTriage)
    }
  );

  const notificationDelivery = new Worker(
    'notification-delivery',
    createNotificationProcessor(notificationDeps),
    {
      connection,
      prefix,
      ...queueOptsToWorkerOpts(queueEnv.notificationDelivery)
    }
  );

  // Error handlers
  for (const [name, worker] of Object.entries({ matchEvaluation, reportTriage, notificationDelivery })) {
    worker.on('error', (err) => {
      log({ level: 'error', service: 'worker', queue: name, msg: 'worker error', error: err.message });
    });
  }

  const shutdown = async () => {
    log({ level: 'info', service: 'worker', queue: '*', msg: 'graceful shutdown initiated' });
    try {
      await closeWorkers([matchEvaluation, reportTriage, notificationDelivery]);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log({ level: 'error', service: 'worker', queue: '*', msg: 'worker shutdown failed', error: reason });
      throw error;
    }
    log({ level: 'info', service: 'worker', queue: '*', msg: 'all workers closed' });
  };

  return { matchEvaluation, reportTriage, notificationDelivery, shutdown };
}
