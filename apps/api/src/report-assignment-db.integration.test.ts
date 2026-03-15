import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = process.env.CURSOR_SIGNING_SECRET ?? 'c'.repeat(32);
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? 'integration-google-client';
process.env.GOOGLE_CALLBACK_URL =
  process.env.GOOGLE_CALLBACK_URL ?? 'https://duel-api.example.com/api/v1/auth/google/callback';
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://integration';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://integration';
process.env.QUEUE_PREFIX = process.env.QUEUE_PREFIX ?? 'duel';
process.env.QUEUE_ENV_SUFFIX = process.env.QUEUE_ENV_SUFFIX ?? 'dev';
process.env.AI_API_KEY = process.env.AI_API_KEY ?? 'integration-ai-key';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'x'.repeat(32);
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'y'.repeat(32);
process.env.METRICS_INTERNAL_TOKEN = process.env.METRICS_INTERNAL_TOKEN ?? 'db-assignment-metrics-token';

function makeToken(userId: string) {
  return Buffer.from(JSON.stringify({ sessionId: 'session-1', userId })).toString('base64url');
}

type ReportRow = {
  id: string;
  reporter_user_id: string;
  target_type: 'character' | 'comment' | 'match';
  target_id: string;
  type: 'copyright' | 'harassment' | 'spam' | 'other';
  reason: string;
  status: 'open' | 'in_review' | 'dismissed' | 'action_taken' | 'escalated';
  subject_user_id: string | null;
  resolved_at: string | null;
  created_at: string;
};

type ReportAssignmentRow = {
  id: string;
  report_id: string;
  assignee_user_id: string;
  assigned_by_user_id: string | null;
  queue_priority: string;
  reason: string;
  created_at: string;
  unassigned_at: string | null;
};

const reportRows: ReportRow[] = [];
const reportAssignmentRows: ReportAssignmentRow[] = [];
let failReportAssignmentInsert = false;
let forcedClosedAssignmentCount: number | null = null;

const reportSqlExecutor = {
  execute() {
    return 0;
  },
  query(sql: string, params: readonly unknown[]) {
    if (!sql.includes('from reports')) {
      return [];
    }

    if (sql.includes("where status in ('open', 'in_review')")) {
      const cutoff = String(params[0]);
      return reportRows
        .filter((row) => (row.status === 'open' || row.status === 'in_review') && row.created_at <= cutoff)
        .map((row) => ({ ...row }));
    }

    const reportId = String(params[0]);
    return reportRows.filter((row) => row.id === reportId).map((row) => ({ ...row }));
  }
};

const reportAssignmentSqlExecutor = {
  execute(sql: string, params: readonly unknown[]) {
    if (sql.includes('update report_assignments set unassigned_at')) {
      const reportId = String(params[0]);
      const unassignedAt = String(params[1]);
      let updated = 0;
      for (const row of reportAssignmentRows) {
        if (row.report_id === reportId && row.unassigned_at === null) {
          row.unassigned_at = unassignedAt;
          updated += 1;
        }
      }
      return forcedClosedAssignmentCount ?? updated;
    }

    if (!sql.includes('insert into report_assignments')) {
      return 0;
    }

    if (failReportAssignmentInsert) {
      return 0;
    }

    reportAssignmentRows.push({
      id: String(params[0]),
      report_id: String(params[1]),
      assignee_user_id: String(params[2]),
      assigned_by_user_id: params[3] === null ? null : String(params[3]),
      queue_priority: String(params[4]),
      reason: String(params[5]),
      created_at: String(params[6]),
      unassigned_at: params[7] === null ? null : String(params[7])
    });
    return 1;
  },
  query(sql: string, params: readonly unknown[]) {
    if (!sql.includes('from report_assignments')) {
      return [];
    }

    if (sql.includes('count(*)::int as active_count')) {
      const assigneeUserId = String(params[0]);
      return [
        {
          active_count: reportAssignmentRows.filter(
            (row) => row.assignee_user_id === assigneeUserId && row.unassigned_at === null
          ).length
        }
      ];
    }

    const reportId = String(params[0]);
    return reportAssignmentRows
      .filter((row) => row.report_id === reportId)
      .sort((a, b) => (a.created_at === b.created_at ? b.id.localeCompare(a.id) : b.created_at.localeCompare(a.created_at)));
  }
};

(globalThis as { __DUEL_REPORT_SQL_EXECUTOR?: typeof reportSqlExecutor }).__DUEL_REPORT_SQL_EXECUTOR = reportSqlExecutor;
(globalThis as { __DUEL_REPORT_ASSIGNMENT_SQL_EXECUTOR?: typeof reportAssignmentSqlExecutor }).__DUEL_REPORT_ASSIGNMENT_SQL_EXECUTOR =
  reportAssignmentSqlExecutor;

const { createApiServer } = await import('./main.js');
const server = createApiServer();
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;

beforeEach(() => {
  reportRows.length = 0;
  reportAssignmentRows.length = 0;
  failReportAssignmentInsert = false;
  forcedClosedAssignmentCount = null;
});

after(async () => {
  delete (globalThis as { __DUEL_REPORT_SQL_EXECUTOR?: typeof reportSqlExecutor }).__DUEL_REPORT_SQL_EXECUTOR;
  delete (globalThis as { __DUEL_REPORT_ASSIGNMENT_SQL_EXECUTOR?: typeof reportAssignmentSqlExecutor })
    .__DUEL_REPORT_ASSIGNMENT_SQL_EXECUTOR;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

test('admin report assignment writes db rows, closes prior active row, and reads history from persisted state', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000e001');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000e002');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '6f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'spam',
      reason: 'DB-backed assignment persistence 회귀 검증용 신고입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const firstAssign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'high',
      reason: '첫 DB 할당입니다.'
    })
  });
  assert.equal(firstAssign.status, 200);
  assert.equal(reportAssignmentRows.length, 1);
  assert.equal(reportAssignmentRows[0]?.report_id, report.data.id);
  assert.equal(reportAssignmentRows[0]?.unassigned_at, null);

  const secondAssign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'admin-user',
      priority: 'normal',
      reason: 'DB row unassign + 재할당 검증입니다.'
    })
  });
  assert.equal(secondAssign.status, 200);
  assert.equal(reportAssignmentRows.length, 2);
  assert.ok(reportAssignmentRows[0]?.unassigned_at);
  assert.equal(reportAssignmentRows[1]?.unassigned_at, null);

  reportAssignmentRows.unshift({
    id: '00000000-0000-0000-0000-00000000e099',
    report_id: report.data.id,
    assignee_user_id: 'admin-user',
    assigned_by_user_id: '00000000-0000-0000-0000-00000000e099',
    queue_priority: 'low',
    reason: 'persisted row injected to prove GET reads DB state',
    created_at: new Date(Date.now() + 1000).toISOString(),
    unassigned_at: null
  });

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(history.status, 200);

  const historyBody = (await history.json()) as {
    data: {
      total: number;
      activeAssignmentId: string | null;
      activeAssigneeUserId: string | null;
      items: Array<{
        assignmentId: string;
        assigneeUserId: string;
        assignee: { userId: string; displayName: string; role: string; status: string } | null;
        priority: string;
        assignedByUserId: string | null;
        assignedBy: { userId: string; displayName: string; role: string; status: string } | null;
        isActive: boolean;
      }>;
    };
  };

  assert.equal(historyBody.data.total, 3);
  assert.equal(historyBody.data.activeAssignmentId, '00000000-0000-0000-0000-00000000e099');
  assert.equal(historyBody.data.activeAssigneeUserId, 'admin-user');
  assert.equal(historyBody.data.items[0]?.assignmentId, '00000000-0000-0000-0000-00000000e099');
  assert.deepEqual(historyBody.data.items[0]?.assignee, {
    userId: 'admin-user',
    displayName: 'Admin User',
    role: 'ADMIN',
    status: 'active'
  });
  assert.equal(historyBody.data.items[0]?.assignedBy, null);
  assert.equal(historyBody.data.items[0]?.priority, 'low');
  assert.equal(historyBody.data.items[1]?.isActive, true);
  assert.equal(historyBody.data.items[2]?.isActive, false);

  const persistedAssignedAt = reportAssignmentRows[1]?.created_at;
  assert.ok(persistedAssignedAt);
  const assignedWindow = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?assigneeUserId=moderator-user&priority=high&assignedFrom=${encodeURIComponent(persistedAssignedAt!)}&assignedTo=${encodeURIComponent(persistedAssignedAt!)}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(assignedWindow.status, 200);
  const assignedWindowBody = (await assignedWindow.json()) as {
    data: { total: number; items: Array<{ assignmentId: string; assignedAt: string }> };
  };
  assert.equal(assignedWindowBody.data.total, 1);
  assert.equal(assignedWindowBody.data.items[0]?.assignmentId, reportAssignmentRows[1]?.id);
  assert.equal(assignedWindowBody.data.items[0]?.assignedAt, persistedAssignedAt);
});

test('admin report assignment hydrates persisted-only report rows for POST and GET history', async () => {
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000e102');
  const persistedReportId = '00000000-0000-0000-0000-00000000e199';

  reportRows.push({
    id: persistedReportId,
    reporter_user_id: '00000000-0000-0000-0000-00000000e101',
    target_type: 'comment',
    target_id: '6f4d57d3-f6eb-4f98-b4ad-678834f0ab88',
    type: 'spam',
    reason: 'persisted-only report hydration for assignment endpoints',
    status: 'open',
    subject_user_id: null,
    resolved_at: null,
    created_at: new Date(Date.now() - 60_000).toISOString()
  });

  const assigned = await fetch(`${baseUrl}/api/v1/admin/reports/${persistedReportId}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'high',
      reason: 'persisted-only report도 바로 assignment 가능해야 합니다.'
    })
  });
  assert.equal(assigned.status, 200);
  assert.equal(reportAssignmentRows.length, 1);
  assert.equal(reportAssignmentRows[0]?.report_id, persistedReportId);

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${persistedReportId}/assign`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(history.status, 200);

  const historyBody = (await history.json()) as {
    data: {
      reportId: string;
      total: number;
      activeAssigneeUserId: string | null;
      items: Array<{
        assigneeUserId: string;
        isActive: boolean;
      }>;
    };
  };

  assert.equal(historyBody.data.reportId, persistedReportId);
  assert.equal(historyBody.data.total, 1);
  assert.equal(historyBody.data.activeAssigneeUserId, 'moderator-user');
  assert.equal(historyBody.data.items[0]?.assigneeUserId, 'moderator-user');
  assert.equal(historyBody.data.items[0]?.isActive, true);
});

test('admin report assignment fails closed when db persistence does not write exactly one row', async () => {
  const metricsBefore = await fetch(`${baseUrl}/metrics`, {
    headers: { 'x-metrics-internal-token': 'db-assignment-metrics-token' }
  });
  assert.equal(metricsBefore.status, 200);
  const metricsBeforeBody = await metricsBefore.text();
  const baselineSamples = Number(metricsBeforeBody.match(/^report_assignment_samples_total\s+(\d+)$/m)?.[1] ?? '0');

  const reporterToken = makeToken('00000000-0000-0000-0000-00000000e011');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000e012');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '5f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'spam',
      reason: 'assignment fail-closed 검증용 신고입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  failReportAssignmentInsert = true;
  const failedAssign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'high',
      reason: 'DB insert 실패 시 성공 응답을 주면 안 됩니다.'
    })
  });
  assert.equal(failedAssign.status, 500);
  assert.equal(reportAssignmentRows.length, 0);

  const metricsAfter = await fetch(`${baseUrl}/metrics`, {
    headers: { 'x-metrics-internal-token': 'db-assignment-metrics-token' }
  });
  assert.equal(metricsAfter.status, 200);
  const metricsAfterBody = await metricsAfter.text();
  const finalSamples = Number(metricsAfterBody.match(/^report_assignment_samples_total\s+(\d+)$/m)?.[1] ?? '0');

  assert.equal(finalSamples, baselineSamples);
});


test('admin report assignment fails closed when db closes multiple active rows at once', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000e021');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000e022');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '7f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'spam',
      reason: '중복 active assignment 드리프트 fail-closed 검증입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  reportAssignmentRows.push({
    id: '00000000-0000-0000-0000-00000000e023',
    report_id: report.data.id,
    assignee_user_id: 'moderator-user',
    assigned_by_user_id: '00000000-0000-0000-0000-00000000e022',
    queue_priority: 'high',
    reason: 'existing active row #1',
    created_at: new Date().toISOString(),
    unassigned_at: null
  });
  reportAssignmentRows.push({
    id: '00000000-0000-0000-0000-00000000e024',
    report_id: report.data.id,
    assignee_user_id: 'admin-user',
    assigned_by_user_id: '00000000-0000-0000-0000-00000000e022',
    queue_priority: 'normal',
    reason: 'existing active row #2',
    created_at: new Date(Date.now() - 1000).toISOString(),
    unassigned_at: null
  });

  forcedClosedAssignmentCount = 2;

  const failedAssign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'low',
      reason: '중복 active row가 보이면 재할당 대신 즉시 실패해야 합니다.'
    })
  });

  assert.equal(failedAssign.status, 500);
  assert.equal(reportAssignmentRows.length, 2);
});

test('admin report assignment enforces assignee capacity from persisted db state', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000e031');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000e032');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '8f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'spam',
      reason: 'DB persisted capacity guard 회귀 테스트용 신고입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  for (let index = 0; index < 50; index += 1) {
    reportAssignmentRows.push({
      id: `00000000-0000-0000-0000-${String(index + 1).padStart(12, '0')}`,
      report_id: `persisted-report-${index}`,
      assignee_user_id: 'moderator-user',
      assigned_by_user_id: '00000000-0000-0000-0000-00000000e032',
      queue_priority: 'normal',
      reason: `persisted active assignment ${index + 1}`,
      created_at: new Date(Date.now() - index * 1000).toISOString(),
      unassigned_at: null
    });
  }

  const response = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'normal',
      reason: 'persisted active cases가 50건이면 차단되어야 합니다.'
    })
  });

  assert.equal(response.status, 409);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'ASSIGNEE_CAPACITY_EXCEEDED');
  assert.equal(reportAssignmentRows.length, 50);
});

test('admin report assignment DELETE closes persisted active row and leaves history readable', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000e061');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000e062');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '9f4d57d3-f6eb-4f98-b4ad-678834f0ab72',
      type: 'spam',
      reason: 'DB persisted unassign 회귀 테스트용 신고입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const assign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'high',
      reason: 'DB row를 먼저 활성 할당합니다.'
    })
  });
  assert.equal(assign.status, 200);
  assert.equal(reportAssignmentRows.length, 1);
  assert.equal(reportAssignmentRows[0]?.unassigned_at, null);

  const unassign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true'
    }
  });
  assert.equal(unassign.status, 200);
  const unassignBody = (await unassign.json()) as { data: { assignmentId: string; unassignedAt: string } };
  assert.equal(reportAssignmentRows.length, 1);
  assert.equal(reportAssignmentRows[0]?.id, unassignBody.data.assignmentId);
  assert.equal(reportAssignmentRows[0]?.unassigned_at, unassignBody.data.unassignedAt);

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(history.status, 200);
  const historyBody = (await history.json()) as {
    data: {
      activeAssignmentId: string | null;
      activeAssigneeUserId: string | null;
      items: Array<{ assignmentId: string; isActive: boolean; unassignedAt: string | null }>;
    };
  };
  assert.equal(historyBody.data.activeAssignmentId, null);
  assert.equal(historyBody.data.activeAssigneeUserId, null);
  assert.equal(historyBody.data.items.length, 1);
  assert.equal(historyBody.data.items[0]?.assignmentId, unassignBody.data.assignmentId);
  assert.equal(historyBody.data.items[0]?.isActive, false);
  assert.equal(historyBody.data.items[0]?.unassignedAt, unassignBody.data.unassignedAt);
});

test('db-backed metrics counts overdue unassigned persisted reports only', async () => {
  reportRows.push({
    id: '00000000-0000-0000-0000-00000000e301',
    reporter_user_id: '00000000-0000-0000-0000-00000000e302',
    target_type: 'comment',
    target_id: '6f4d57d3-f6eb-4f98-b4ad-678834f0ab99',
    type: 'spam',
    reason: 'overdue + unassigned should be counted',
    status: 'open',
    subject_user_id: null,
    resolved_at: null,
    created_at: new Date(Date.now() - 31 * 60 * 1000).toISOString()
  });
  reportRows.push({
    id: '00000000-0000-0000-0000-00000000e303',
    reporter_user_id: '00000000-0000-0000-0000-00000000e304',
    target_type: 'comment',
    target_id: '6f4d57d3-f6eb-4f98-b4ad-678834f0ab98',
    type: 'spam',
    reason: 'overdue but already assigned should be excluded',
    status: 'in_review',
    subject_user_id: null,
    resolved_at: null,
    created_at: new Date(Date.now() - 45 * 60 * 1000).toISOString()
  });
  reportRows.push({
    id: '00000000-0000-0000-0000-00000000e305',
    reporter_user_id: '00000000-0000-0000-0000-00000000e306',
    target_type: 'match',
    target_id: '6f4d57d3-f6eb-4f98-b4ad-678834f0ab97',
    type: 'other',
    reason: 'fresh unassigned should not count',
    status: 'open',
    subject_user_id: null,
    resolved_at: null,
    created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString()
  });

  reportAssignmentRows.push({
    id: '00000000-0000-0000-0000-00000000e307',
    report_id: '00000000-0000-0000-0000-00000000e303',
    assignee_user_id: 'moderator-user',
    assigned_by_user_id: '00000000-0000-0000-0000-00000000e308',
    queue_priority: 'high',
    reason: 'active assignment excludes overdue report from risk gauge',
    created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    unassigned_at: null
  });

  const metrics = await fetch(`${baseUrl}/metrics`, {
    headers: { 'x-metrics-internal-token': 'db-assignment-metrics-token' }
  });
  assert.equal(metrics.status, 200);
  const body = await metrics.text();

  assert.match(body, /^report_assignment_sla_overdue_unassigned_total\s+1$/m);
});

test('db-backed report assignment records first-assignment SLA sample only once across reassignments', async () => {
  const metricsBefore = await fetch(`${baseUrl}/metrics`, {
    headers: { 'x-metrics-internal-token': 'db-assignment-metrics-token' }
  });
  assert.equal(metricsBefore.status, 200);
  const metricsBeforeBody = await metricsBefore.text();
  const baselineSamples = Number(metricsBeforeBody.match(/^report_assignment_samples_total\s+(\d+)$/m)?.[1] ?? '0');

  const reporterToken = makeToken('00000000-0000-0000-0000-00000000e041');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000e042');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '9f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'spam',
      reason: 'DB first-assignment SLA sample 중복 집계 회귀 테스트용 신고입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const firstAssign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'high',
      reason: '첫 할당입니다.'
    })
  });
  assert.equal(firstAssign.status, 200);

  const secondAssign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'admin-user',
      priority: 'normal',
      reason: '재할당입니다.'
    })
  });
  assert.equal(secondAssign.status, 200);

  const metrics = await fetch(`${baseUrl}/metrics`, {
    headers: { 'x-metrics-internal-token': 'db-assignment-metrics-token' }
  });
  assert.equal(metrics.status, 200);
  const body = await metrics.text();
  const finalSamples = Number(body.match(/^report_assignment_samples_total\s+(\d+)$/m)?.[1] ?? '0');

  assert.equal(finalSamples, baselineSamples + 1);
});
