import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleReportTriage,
  type TriageHandlerDeps,
  type ReportStateAdapter,
  type ModeratorPoolAdapter,
  type ReportAssignmentAdapter,
  type ModeratorCandidate,
  type ReportStatus,
  type AssignmentRecord
} from './report-triage-handler.ts';
import type { ReportTriageJob } from '@duel-feed/types';

// --- Test helpers ---

function makeJob(overrides: Partial<ReportTriageJob> = {}): ReportTriageJob {
  return {
    jobVersion: 1,
    reportId: 'report-001',
    targetType: 'comment',
    reportType: 'harassment',
    createdAt: new Date().toISOString(),
    traceId: 'trace-001',
    ...overrides
  };
}

function createMockReportState(status: ReportStatus | null = 'open'): ReportStateAdapter {
  return {
    async getReportStatus(_reportId) {
      return status;
    }
  };
}

function createMockPool(candidates: ModeratorCandidate[] = [
  { userId: 'mod-1', role: 'MODERATOR', activeCaseCount: 5 },
  { userId: 'mod-2', role: 'MODERATOR', activeCaseCount: 12 },
  { userId: 'admin-1', role: 'ADMIN', activeCaseCount: 2 }
]): ModeratorPoolAdapter {
  return {
    async getAvailableModerators() {
      return candidates;
    }
  };
}

function createMockAssignments(): ReportAssignmentAdapter & { created: Array<Record<string, unknown>> } {
  const created: Array<Record<string, unknown>> = [];
  return {
    created,
    async createAssignment(input) {
      created.push(input);
      const assignment: AssignmentRecord = {
        assignmentId: 'assign-001',
        reportId: input.reportId,
        assigneeUserId: input.assigneeUserId,
        priority: input.priority,
        assignedAt: new Date().toISOString()
      };
      return { ok: true as const, assignment };
    }
  };
}

function makeDeps(overrides: Partial<TriageHandlerDeps> = {}): TriageHandlerDeps {
  return {
    reportState: createMockReportState(),
    moderatorPool: createMockPool(),
    assignments: createMockAssignments(),
    ...overrides
  };
}

// --- Tests ---

test('assigns report to least-loaded moderator (PLAN 9.11 rule 1)', async () => {
  const deps = makeDeps();
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'assigned');
  if (result.outcome === 'assigned') {
    // admin-1 has activeCaseCount=2 (lowest)
    assert.equal(result.assigneeUserId, 'admin-1');
    assert.equal(result.reportId, 'report-001');
    assert.ok(result.latencyMs >= 0);
  }
});

test('copyright reports get high priority (PLAN 9.11 rule 2)', async () => {
  const assignments = createMockAssignments();
  const deps = makeDeps({ assignments });
  const job = makeJob({ reportType: 'copyright' });

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'assigned');
  if (result.outcome === 'assigned') {
    assert.equal(result.priority, 'high');
  }
  assert.equal(assignments.created[0].priority, 'high');
});

test('non-copyright reports get normal priority', async () => {
  const assignments = createMockAssignments();
  const deps = makeDeps({ assignments });
  const job = makeJob({ reportType: 'spam' });

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'assigned');
  if (result.outcome === 'assigned') {
    assert.equal(result.priority, 'normal');
  }
});

test('no available moderators → assign_no_capacity retry (PLAN 9.11 rule 3)', async () => {
  const deps = makeDeps({ moderatorPool: createMockPool([]) });
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'retry');
  if (result.outcome === 'retry') {
    assert.equal(result.failureCode, 'assign_no_capacity');
    assert.equal(result.retryable, true);
  }
});

test('all moderators at 50+ cases → assign_no_capacity retry (PLAN 9.11 rule 3)', async () => {
  const deps = makeDeps({
    moderatorPool: createMockPool([
      { userId: 'mod-1', role: 'MODERATOR', activeCaseCount: 50 },
      { userId: 'mod-2', role: 'MODERATOR', activeCaseCount: 55 }
    ])
  });
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'retry');
  if (result.outcome === 'retry') {
    assert.equal(result.failureCode, 'assign_no_capacity');
  }
});

test('moderator with 49 cases can still receive assignment', async () => {
  const deps = makeDeps({
    moderatorPool: createMockPool([
      { userId: 'mod-1', role: 'MODERATOR', activeCaseCount: 49 }
    ])
  });
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'assigned');
  if (result.outcome === 'assigned') {
    assert.equal(result.assigneeUserId, 'mod-1');
  }
});

test('report not found → noop', async () => {
  const deps = makeDeps({ reportState: createMockReportState(null) });
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'report_not_found');
  }
});

test('terminal report (dismissed) → noop', async () => {
  const deps = makeDeps({ reportState: createMockReportState('dismissed') });
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'report_terminal_dismissed');
  }
});

test('terminal report (action_taken) → noop', async () => {
  const deps = makeDeps({ reportState: createMockReportState('action_taken') });
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'report_terminal_action_taken');
  }
});

test('terminal report (escalated) → noop', async () => {
  const deps = makeDeps({ reportState: createMockReportState('escalated') });
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'report_terminal_escalated');
  }
});

test('in_review report is still assignable', async () => {
  const deps = makeDeps({ reportState: createMockReportState('in_review') });
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'assigned');
});

test('assignment uses auto_triage reason and null assignedByUserId', async () => {
  const assignments = createMockAssignments();
  const deps = makeDeps({ assignments });
  const job = makeJob();

  await handleReportTriage(job, deps);

  assert.equal(assignments.created.length, 1);
  assert.equal(assignments.created[0].reason, 'auto_triage');
  assert.equal(assignments.created[0].assignedByUserId, null);
});

test('assignment DB failure returns retryable error', async () => {
  const failingAssignments: ReportAssignmentAdapter = {
    async createAssignment() {
      return { ok: false as const, code: 'db_conflict' };
    }
  };
  const deps = makeDeps({ assignments: failingAssignments });
  const job = makeJob();

  const result = await handleReportTriage(job, deps);

  assert.equal(result.outcome, 'retry');
  if (result.outcome === 'retry') {
    assert.equal(result.failureCode, 'db_conflict');
    assert.equal(result.retryable, true);
  }
});
