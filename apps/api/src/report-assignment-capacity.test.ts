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

const reportAssignmentRows: ReportAssignmentRow[] = [];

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
      return updated;
    }

    if (!sql.includes('insert into report_assignments')) {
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
    return reportAssignmentRows.filter((row) => row.report_id === reportId);
  }
};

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

function makeToken(userId: string) {
  return Buffer.from(JSON.stringify({ sessionId: 'session-1', userId })).toString('base64url');
}

beforeEach(() => {
  reportAssignmentRows.length = 0;
});

after(async () => {
  delete (globalThis as { __DUEL_REPORT_ASSIGNMENT_SQL_EXECUTOR?: typeof reportAssignmentSqlExecutor })
    .__DUEL_REPORT_ASSIGNMENT_SQL_EXECUTOR;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

test('admin report assignment enforces assignee capacity from persisted db state', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000f031');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000f032');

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
      assigned_by_user_id: '00000000-0000-0000-0000-00000000f032',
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
