import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Queue, QueueEvents } from 'bullmq';
import { createWorkers } from './worker-bootstrap.ts';
import { buildQueueOptions } from './queue-options.ts';
import { buildRedisConnectionOptions } from './main.ts';

const redisUrl = process.env.DUEL_FEED_WORKER_REDIS_INTEGRATION_URL ?? process.env.REDIS_URL;
const shouldRunIntegration = Boolean(redisUrl && !redisUrl.includes('://integration'));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('createWorkers processes all three queues against real Redis/BullMQ', { skip: !shouldRunIntegration }, async () => {
  const connection = buildRedisConnectionOptions(redisUrl!);
  const prefix = `duel-feed-it:${randomUUID()}`;
  const queueEnv = buildQueueOptions({
    QUEUE_MATCH_EVAL_ATTEMPTS: 3,
    QUEUE_JOB_TIMEOUT_MS: 20_000,
    QUEUE_CONCURRENCY: 1,
    QUEUE_TRIAGE_ATTEMPTS: 3,
    QUEUE_TRIAGE_CONCURRENCY: 1,
    NOTIFICATION_MAX_ATTEMPTS: 3,
    NOTIFICATION_QUEUE_CONCURRENCY: 1
  });

  const matchProcessed = deferred<{ matchId: string }>();
  const triageProcessed = deferred<{ reportId: string; assigneeUserId: string }>();
  const notificationProcessed = deferred<{ eventId: string }>();

  const workers = createWorkers({
    connection,
    prefix,
    queueEnv,
    matchEvalDeps: {
      ai: {
        async evaluate() {
          return {
            ok: true,
            result: {
              winner: 'left',
              confidence: 0.93,
              summary: 'integration smoke winner'
            }
          };
        }
      },
      matchState: {
        async getMatchForEvaluation(matchId) {
          return {
            id: matchId,
            status: 'evaluating',
            evaluationAttempts: 0,
            leftCharacter: { id: 'left', name: 'Alpha', coreStats: { power: 10 }, traits: { speed: 'fast' } },
            rightCharacter: { id: 'right', name: 'Beta', coreStats: { power: 8 }, traits: { guard: 'high' } },
            title: 'Alpha vs Beta',
            description: null
          };
        },
        async completeSuccess(matchId) {
          matchProcessed.resolve({ matchId });
          return { ok: true };
        },
        async completeFailure() {
          throw new Error('match_failure_path_not_expected');
        }
      },
      lock: {
        async acquire() {
          return true;
        },
        async release() {}
      },
      operations: {
        async report() {}
      }
    },
    triageDeps: {
      reportState: {
        async getReportStatus() {
          return 'open';
        }
      },
      moderatorPool: {
        async getAvailableModerators() {
          return [{ userId: 'mod-it-1', role: 'MODERATOR', activeCaseCount: 0 }];
        }
      },
      assignments: {
        async createAssignment(input) {
          triageProcessed.resolve({ reportId: input.reportId, assigneeUserId: input.assigneeUserId });
          return {
            ok: true,
            assignment: {
              assignmentId: randomUUID(),
              reportId: input.reportId,
              assigneeUserId: input.assigneeUserId,
              priority: input.priority,
              assignedAt: new Date().toISOString()
            }
          };
        }
      }
    },
    notificationDeps: {
      events: {
        async getEvent(eventId) {
          return {
            id: eventId,
            status: 'pending',
            attemptCount: 0,
            channel: 'webhook',
            payload: { text: 'hello integration' }
          };
        },
        async markSent(eventId) {
          notificationProcessed.resolve({ eventId });
          return { ok: true };
        },
        async markFailed() {
          throw new Error('notification_failure_path_not_expected');
        }
      },
      channel: {
        async dispatch() {
          return { ok: true };
        }
      },
      maxAttempts: 3
    }
  });

  const matchQueue = new Queue('match-evaluation', { connection, prefix });
  const triageQueue = new Queue('report-triage', { connection, prefix });
  const notificationQueue = new Queue('notification-delivery', { connection, prefix });
  const queueEvents = [
    new QueueEvents('match-evaluation', { connection, prefix }),
    new QueueEvents('report-triage', { connection, prefix }),
    new QueueEvents('notification-delivery', { connection, prefix })
  ];

  try {
    await Promise.all(queueEvents.map((events) => events.waitUntilReady()));

    const matchId = randomUUID();
    const reportId = randomUUID();
    const eventId = randomUUID();

    await matchQueue.add('integration-match', {
      jobVersion: 1,
      matchId,
      operationId: randomUUID(),
      traceId: randomUUID()
    });

    await triageQueue.add('integration-report', {
      jobVersion: 1,
      reportId,
      targetType: 'comment',
      reportType: 'spam',
      createdAt: new Date().toISOString(),
      traceId: randomUUID()
    });

    await notificationQueue.add('integration-notification', {
      jobVersion: 1,
      eventId,
      channel: 'webhook',
      eventType: 'match.published',
      recipientUserId: null,
      attempt: 1,
      traceId: randomUUID()
    });

    const [matchResult, triageResult, notificationResult] = await Promise.all([
      matchProcessed.promise,
      triageProcessed.promise,
      notificationProcessed.promise
    ]);

    assert.deepEqual(matchResult, { matchId });
    assert.deepEqual(triageResult, { reportId, assigneeUserId: 'mod-it-1' });
    assert.deepEqual(notificationResult, { eventId });
  } finally {
    await Promise.allSettled([
      workers.shutdown(),
      ...queueEvents.map((events) => events.close()),
      matchQueue.obliterate({ force: true }),
      triageQueue.obliterate({ force: true }),
      notificationQueue.obliterate({ force: true })
    ]);
    await Promise.allSettled([matchQueue.close(), triageQueue.close(), notificationQueue.close()]);
  }
});
