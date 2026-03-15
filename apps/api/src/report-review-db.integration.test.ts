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

type ReportReviewRow = {
  id: string;
  report_id: string;
  reviewer_user_id: string;
  from_status: string;
  to_status: string;
  decision: string;
  action: string | null;
  note: string;
  evidence_urls: string;
  created_at: string;
};

const reportRows: ReportRow[] = [];
const reportReviewRows: ReportReviewRow[] = [];
let failReportReviewInsert = false;

const reportSqlExecutor = {
  execute() {
    return 0;
  },
  query(sql: string, params: readonly unknown[]) {
    if (!sql.includes('from reports')) {
      return [];
    }

    const reportId = String(params[0]);
    return reportRows.filter((row) => row.id === reportId).map((row) => ({ ...row }));
  }
};

const reportReviewSqlExecutor = {
  execute(sql: string, params: readonly unknown[]) {
    if (!sql.includes('insert into report_reviews')) {
      return 0;
    }

    if (failReportReviewInsert) {
      return 0;
    }

    reportReviewRows.push({
      id: String(params[0]),
      report_id: String(params[1]),
      reviewer_user_id: String(params[2]),
      from_status: String(params[3]),
      to_status: String(params[4]),
      decision: String(params[5]),
      action: params[6] === null ? null : String(params[6]),
      note: String(params[7]),
      evidence_urls: String(params[8]),
      created_at: String(params[9])
    });
    return 1;
  },
  query(sql: string, params: readonly unknown[]) {
    if (!sql.includes('from report_reviews')) {
      return [];
    }

    const reportId = String(params[0]);
    return reportReviewRows
      .filter((row) => row.report_id === reportId)
      .sort((a, b) => (a.created_at === b.created_at ? b.id.localeCompare(a.id) : b.created_at.localeCompare(a.created_at)));
  }
};

(globalThis as { __DUEL_REPORT_SQL_EXECUTOR?: typeof reportSqlExecutor }).__DUEL_REPORT_SQL_EXECUTOR = reportSqlExecutor;
(globalThis as { __DUEL_REPORT_REVIEW_SQL_EXECUTOR?: typeof reportReviewSqlExecutor }).__DUEL_REPORT_REVIEW_SQL_EXECUTOR =
  reportReviewSqlExecutor;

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
  reportReviewRows.length = 0;
  failReportReviewInsert = false;
});

after(async () => {
  delete (globalThis as { __DUEL_REPORT_SQL_EXECUTOR?: typeof reportSqlExecutor }).__DUEL_REPORT_SQL_EXECUTOR;
  delete (globalThis as { __DUEL_REPORT_REVIEW_SQL_EXECUTOR?: typeof reportReviewSqlExecutor })
    .__DUEL_REPORT_REVIEW_SQL_EXECUTOR;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

test('admin report review writes to db executor and reads history back from persisted rows', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000d001');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000d002');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '9f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'harassment',
      reason: 'DB-backed report review persistence 검증용 신고입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const review = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'DB executor 경유로 review append-only 이력을 남깁니다.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/db-review-1']
    })
  });
  assert.equal(review.status, 200);
  assert.equal(reportReviewRows.length, 1);
  assert.equal(reportReviewRows[0]?.report_id, report.data.id);

  reportReviewRows.unshift({
    id: '00000000-0000-0000-0000-00000000d099',
    report_id: report.data.id,
    reviewer_user_id: '00000000-0000-0000-0000-00000000d099',
    from_status: 'open',
    to_status: 'dismissed',
    decision: 'dismissed',
    action: null,
    note: 'persisted row injected to prove GET reads DB state',
    evidence_urls: JSON.stringify([]),
    created_at: new Date(Date.now() + 1000).toISOString()
  });

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(history.status, 200);

  const historyBody = (await history.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; decision: string; evidenceUrls: string[] }>;
    };
  };

  assert.equal(historyBody.data.total, 2);
  assert.equal(historyBody.data.items[0]?.id, '00000000-0000-0000-0000-00000000d099');
  assert.equal(historyBody.data.items[0]?.decision, 'dismissed');
  assert.deepEqual(historyBody.data.items[1]?.evidenceUrls, ['https://evidence.duel-feed.local/report/db-review-1']);
});

test('admin report review can operate on persisted-only report rows after restart-style hydration', async () => {
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000d020');
  const persistedReportId = '00000000-0000-0000-0000-00000000d020';

  reportRows.push({
    id: persistedReportId,
    reporter_user_id: '00000000-0000-0000-0000-00000000d111',
    target_type: 'comment',
    target_id: '7f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
    type: 'harassment',
    reason: 'Persisted-only report should still be reviewable after process restart.',
    status: 'open',
    subject_user_id: null,
    resolved_at: null,
    created_at: '2026-03-10T20:10:00.000Z'
  });

  const review = await fetch(`${baseUrl}/api/v1/admin/reports/${persistedReportId}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'Persisted-only report review should hydrate from SQL executor.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/db-review-persisted-only']
    })
  });
  assert.equal(review.status, 200);
  assert.equal(reportReviewRows.length, 1);
  assert.equal(reportReviewRows[0]?.report_id, persistedReportId);

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${persistedReportId}/reviews`, {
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
      items: Array<{ decision: string; evidenceUrls: string[] }>;
    };
  };

  assert.equal(historyBody.data.reportId, persistedReportId);
  assert.equal(historyBody.data.total, 1);
  assert.equal(historyBody.data.items[0]?.decision, 'action_taken');
  assert.deepEqual(historyBody.data.items[0]?.evidenceUrls, ['https://evidence.duel-feed.local/report/db-review-persisted-only']);
});

test('admin report review GET tolerates malformed persisted evidence_urls rows', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000d021');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000d022');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '7f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'harassment',
      reason: '손상된 evidence_urls persisted row 조회 회귀 테스트입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  reportReviewRows.push({
    id: '00000000-0000-0000-0000-00000000d120',
    report_id: report.data.id,
    reviewer_user_id: '00000000-0000-0000-0000-00000000d022',
    from_status: 'open',
    to_status: 'dismissed',
    decision: 'dismissed',
    action: null,
    note: 'malformed evidence_urls row should not break GET history',
    evidence_urls: '{not-json',
    created_at: new Date().toISOString()
  });

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(history.status, 200);

  const historyBody = (await history.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; evidenceUrls: string[] }>;
    };
  };

  assert.equal(historyBody.data.total, 1);
  assert.equal(historyBody.data.items[0]?.id, '00000000-0000-0000-0000-00000000d120');
  assert.deepEqual(historyBody.data.items[0]?.evidenceUrls, []);
});

test('admin report review history alias can filter persisted rows by decision', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000d031');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000d032');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '6f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'harassment',
      reason: 'Persisted review alias/filter 회귀 테스트용 신고입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  reportReviewRows.push(
    {
      id: '00000000-0000-0000-0000-00000000d130',
      report_id: report.data.id,
      reviewer_user_id: '00000000-0000-0000-0000-00000000d032',
      from_status: 'open',
      to_status: 'escalated',
      decision: 'escalated',
      action: null,
      note: 'persisted escalated review row for alias filter coverage',
      evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/report/db-review-escalated']),
      created_at: '2026-03-10T20:00:00.000Z'
    },
    {
      id: '00000000-0000-0000-0000-00000000d131',
      report_id: report.data.id,
      reviewer_user_id: '00000000-0000-0000-0000-00000000d032',
      from_status: 'escalated',
      to_status: 'dismissed',
      decision: 'dismissed',
      action: null,
      note: 'persisted dismissed review row for alias filter coverage',
      evidence_urls: JSON.stringify([]),
      created_at: '2026-03-10T20:01:00.000Z'
    }
  );

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?decision=escalated`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(history.status, 200);

  const historyBody = (await history.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; decision: string; evidenceUrls: string[] }>;
    };
  };

  assert.equal(historyBody.data.total, 1);
  assert.equal(historyBody.data.items[0]?.id, '00000000-0000-0000-0000-00000000d130');
  assert.equal(historyBody.data.items[0]?.decision, 'escalated');
  assert.deepEqual(historyBody.data.items[0]?.evidenceUrls, ['https://evidence.duel-feed.local/report/db-review-escalated']);
});

test('admin report review fails closed when db persistence does not write exactly one row', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000d011');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000d012');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '8f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'harassment',
      reason: 'report review fail-closed 검증용 신고입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  failReportReviewInsert = true;
  const failedReview = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'DB append-only persist 실패 시 성공 응답을 주면 안 됩니다.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/db-review-failed']
    })
  });
  assert.equal(failedReview.status, 500);
  assert.equal(reportReviewRows.length, 0);

  failReportReviewInsert = false;
  const retriedReview = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: '첫 시도가 실패했어도 report 상태는 열려 있어 재시도 가능해야 합니다.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/db-review-retry']
    })
  });
  assert.equal(retriedReview.status, 200);
  assert.equal(reportReviewRows.length, 1);
});
