import test from 'node:test';
import assert from 'node:assert/strict';
import {
  closeWorkers,
  createMatchEvalProcessor,
  createNotificationProcessor,
  createTriageProcessor
} from './worker-bootstrap.ts';
import type { HandlerDeps as MatchEvalDeps } from './handlers/match-evaluation-handler.ts';
import type { TriageHandlerDeps } from './handlers/report-triage-handler.ts';
import type { NotificationHandlerDeps } from './handlers/notification-delivery-handler.ts';

function createMatchEvalDeps(): MatchEvalDeps {
  return {
    ai: {
      async evaluate() {
        return {
          ok: true,
          result: {
            winner: 'left',
            confidence: 0.91,
            summary: 'Left wins the duel.'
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
          leftCharacter: { id: 'left', name: 'Alpha', coreStats: { strength: 9 }, traits: { speed: 'fast' } },
          rightCharacter: { id: 'right', name: 'Beta', coreStats: { strength: 7 }, traits: { defense: 'high' } },
          title: 'Alpha vs Beta',
          description: null
        };
      },
      async completeSuccess() {
        return { ok: true };
      },
      async completeFailure() {
        return { ok: true };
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
  };
}

function createTriageDeps(): TriageHandlerDeps {
  return {
    reportState: {
      async getReportStatus() {
        return 'open';
      }
    },
    moderatorPool: {
      async getAvailableModerators() {
        return [{ userId: 'mod-1', role: 'MODERATOR', activeCaseCount: 2 }];
      }
    },
    assignments: {
      async createAssignment(input) {
        return {
          ok: true,
          assignment: {
            assignmentId: 'assignment-1',
            reportId: input.reportId,
            assigneeUserId: input.assigneeUserId,
            priority: input.priority,
            assignedAt: '2026-03-10T00:00:00.000Z'
          }
        };
      }
    }
  };
}

function createNotificationDeps(): NotificationHandlerDeps {
  return {
    events: {
      async getEvent(eventId) {
        return {
          id: eventId,
          status: 'pending',
          attemptCount: 0,
          channel: 'webhook',
          payload: { title: 'hello' }
        };
      },
      async markSent() {
        return { ok: true };
      },
      async markFailed() {
        return { ok: true };
      }
    },
    channel: {
      async dispatch() {
        return { ok: true };
      }
    },
    maxAttempts: 3
  };
}

test('match evaluation processor smoke path succeeds for valid queue payload', async () => {
  const processor = createMatchEvalProcessor(createMatchEvalDeps());
  const result = await processor({
    id: 'job-1',
    data: {
      jobVersion: 1,
      matchId: '8e80bf41-6d0b-4db8-b3ee-b1b1da6510fa',
      requestedBy: '63b0f83e-aec6-4e36-b8a4-9d5e0ad8d682',
      requestedAt: '2026-03-10T00:00:00.000Z',
      source: 'create_match',
      idempotencyKey: 'match:8e80bf41-6d0b-4db8-b3ee-b1b1da6510fa:eval:v1',
      operationId: '0d7f0d8f-1265-4ffa-870d-c9842b57ca19',
      traceId: '98709083-8d96-4bf8-8804-a0252e71186c',
      priority: 'normal'
    }
  } as never);

  assert.deepEqual(result, {
    outcome: 'success',
    matchId: '8e80bf41-6d0b-4db8-b3ee-b1b1da6510fa'
  });
});

test('report triage processor smoke path assigns moderator for valid queue payload', async () => {
  const processor = createTriageProcessor(createTriageDeps());
  const result = await processor({
    id: 'job-2',
    data: {
      jobVersion: 1,
      reportId: 'e2d73927-bf3b-4c6e-8910-5c7e6839ccbb',
      targetType: 'comment',
      reportType: 'spam',
      createdAt: '2026-03-01T00:00:00.000Z',
      traceId: '41132fb7-f17a-4f08-a90b-001f69c2e4ec'
    }
  } as never);

  assert.equal(result.outcome, 'assigned');
  assert.equal(result.reportId, 'e2d73927-bf3b-4c6e-8910-5c7e6839ccbb');
  assert.equal(result.assigneeUserId, 'mod-1');
});

test('notification processor smoke path marks sent for valid queue payload', async () => {
  const processor = createNotificationProcessor(createNotificationDeps());
  const result = await processor({
    id: 'job-3',
    data: {
      jobVersion: 1,
      eventId: '8cb65dc3-8ec0-4ee9-aa51-97d8cf72af24',
      channel: 'webhook',
      eventType: 'report_decision',
      recipientUserId: null,
      attempt: 1,
      traceId: '3834836c-ec7f-4738-9d1d-17e1fa9eef4c'
    }
  } as never);

  assert.deepEqual(result, {
    outcome: 'sent',
    eventId: '8cb65dc3-8ec0-4ee9-aa51-97d8cf72af24'
  });
});

test('processors fail closed on unsupported job versions before handler execution', async () => {
  const processor = createMatchEvalProcessor({
    ...createMatchEvalDeps(),
    ai: {
      async evaluate() {
        throw new Error('should_not_run');
      }
    }
  });

  await assert.rejects(
    () => processor({ id: 'job-invalid', data: { jobVersion: 99 } } as never),
    /invalid_payload_version/
  );
});

test('report triage processor fails closed on schema errors before handler execution', async () => {
  const processor = createTriageProcessor({
    ...createTriageDeps(),
    reportState: {
      async getReportStatus() {
        throw new Error('should_not_run');
      }
    }
  });

  await assert.rejects(
    () => processor({ id: 'job-bad-report', data: { jobVersion: 1, reportId: 'not-a-uuid' } } as never),
    /payload_schema_error/
  );
});

test('notification processor fails closed on schema errors before handler execution', async () => {
  const processor = createNotificationProcessor({
    ...createNotificationDeps(),
    events: {
      async getEvent() {
        throw new Error('should_not_run');
      },
      async markSent() {
        return { ok: true };
      },
      async markFailed() {
        return { ok: true };
      }
    }
  });

  await assert.rejects(
    () => processor({ id: 'job-bad-notification', data: { jobVersion: 1, eventId: 'not-a-uuid' } } as never),
    /payload_schema_error/
  );
});

test('closeWorkers rejects when any worker close fails after attempting all closes', async () => {
  const closeCalls: string[] = [];

  await assert.rejects(
    () => closeWorkers([
      {
        async close() {
          closeCalls.push('match-evaluation');
        }
      },
      {
        async close() {
          closeCalls.push('report-triage');
          throw new Error('triage_close_failed');
        }
      },
      {
        async close() {
          closeCalls.push('notification-delivery');
        }
      }
    ]),
    /worker_shutdown_failed:triage_close_failed/
  );

  assert.deepEqual(closeCalls, ['match-evaluation', 'report-triage', 'notification-delivery']);
});
