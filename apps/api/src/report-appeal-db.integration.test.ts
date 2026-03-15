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
type ReportAppealRow = {
  id: string;
  report_id: string;
  appellant_user_id: string;
  reason: string;
  evidence_urls: string;
  status: string;
  reviewed_by_user_id: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string;
};
type ReportAppealReviewRow = {
  id: string;
  appeal_id: string;
  report_id: string;
  reviewer_user_id: string;
  decision: string;
  action: string;
  note: string;
  evidence_urls: string;
  created_at: string;
};

const reportRows: ReportRow[] = [];
const reportAppealRows: ReportAppealRow[] = [];
const reportAppealReviewRows: ReportAppealReviewRow[] = [];
let failReportAppealInsert = false;
let failReportAppealReviewInsert = false;
let failReportAppealReviewDecisionUpdate = false;

const sharedSqlExecutor = {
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

const reportAppealSqlExecutor = {
  execute(sql: string, params: readonly unknown[]) {
    if (sql.includes('insert into report_appeals')) {
      if (failReportAppealInsert) {
        return 0;
      }

      reportAppealRows.push({
        id: String(params[0]),
        report_id: String(params[1]),
        appellant_user_id: String(params[2]),
        reason: String(params[3]),
        evidence_urls: String(params[4]),
        status: String(params[5]),
        reviewed_by_user_id: params[6] === null ? null : String(params[6]),
        review_note: params[7] === null ? null : String(params[7]),
        reviewed_at: params[8] === null ? null : String(params[8]),
        created_at: String(params[9])
      });

      return 1;
    }

    if (!sql.includes('update report_appeals')) {
      return 0;
    }

    const appealId = String(params[0]);
    const isRollback = sql.includes("set status = 'submitted',");
    if (isRollback) {
      const row = reportAppealRows.find((entry) => entry.id === appealId);
      if (!row) {
        return 0;
      }

      row.status = 'submitted';
      row.reviewed_by_user_id = null;
      row.review_note = null;
      row.reviewed_at = null;
      return 1;
    }

    if (failReportAppealReviewDecisionUpdate) {
      return 0;
    }

    const row = reportAppealRows.find((entry) => entry.id === appealId && entry.status === 'submitted');
    if (!row) {
      return 0;
    }

    row.status = String(params[1]);
    row.reviewed_by_user_id = String(params[2]);
    row.review_note = String(params[3]);
    row.reviewed_at = String(params[4]);
    return 1;
  },
  query(sql: string, params: readonly unknown[]) {
    if (!sql.includes('from report_appeals')) {
      return [];
    }

    if (params.length === 0) {
      return reportAppealRows
        .slice()
        .sort((left, right) => right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id))
        .map((row) => ({ ...row }));
    }

    const appealId = String(params[0]);
    return reportAppealRows.filter((row) => row.id === appealId).map((row) => ({ ...row }));
  }
};

const reportAppealReviewSqlExecutor = {
  execute(sql: string, params: readonly unknown[]) {
    if (!sql.includes('insert into report_appeal_reviews')) {
      return 0;
    }

    if (failReportAppealReviewInsert) {
      return 0;
    }

    reportAppealReviewRows.push({
      id: String(params[0]),
      appeal_id: String(params[1]),
      report_id: String(params[2]),
      reviewer_user_id: String(params[3]),
      decision: String(params[4]),
      action: String(params[5]),
      note: String(params[6]),
      evidence_urls: String(params[7]),
      created_at: String(params[8])
    });

    return 1;
  },
  query(sql: string, params: readonly unknown[]) {
    if (!sql.includes('from report_appeal_reviews')) {
      return [];
    }

    const appealId = String(params[0]);
    return reportAppealReviewRows
      .filter((row) => row.appeal_id === appealId)
      .sort((left, right) => right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id))
      .map((row) => ({ ...row }));
  }
};

(globalThis as { __DUEL_SQL_EXECUTOR?: typeof sharedSqlExecutor }).__DUEL_SQL_EXECUTOR = sharedSqlExecutor;
(globalThis as { __DUEL_REPORT_APPEAL_SQL_EXECUTOR?: typeof reportAppealSqlExecutor }).__DUEL_REPORT_APPEAL_SQL_EXECUTOR =
  reportAppealSqlExecutor;
(globalThis as { __DUEL_REPORT_APPEAL_REVIEW_SQL_EXECUTOR?: typeof reportAppealReviewSqlExecutor }).__DUEL_REPORT_APPEAL_REVIEW_SQL_EXECUTOR =
  reportAppealReviewSqlExecutor;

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
  reportRows.length = 0;
  reportAppealRows.length = 0;
  reportAppealReviewRows.length = 0;
  failReportAppealInsert = false;
  failReportAppealReviewInsert = false;
  failReportAppealReviewDecisionUpdate = false;
});

after(async () => {
  delete (globalThis as { __DUEL_SQL_EXECUTOR?: typeof sharedSqlExecutor }).__DUEL_SQL_EXECUTOR;
  delete (globalThis as { __DUEL_REPORT_APPEAL_SQL_EXECUTOR?: typeof reportAppealSqlExecutor })
    .__DUEL_REPORT_APPEAL_SQL_EXECUTOR;
  delete (globalThis as { __DUEL_REPORT_APPEAL_REVIEW_SQL_EXECUTOR?: typeof reportAppealReviewSqlExecutor })
    .__DUEL_REPORT_APPEAL_REVIEW_SQL_EXECUTOR;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

test('appeal submission writes submitted row through report_appeals db executor', async () => {
  const response = await fetch(`${baseUrl}/api/v1/reports/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/appeal`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Persist the submitted appeal row via optional SQL executor.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/db-submit']
    })
  });

  assert.equal(response.status, 202);
  assert.equal(reportAppealRows.length, 1);
  assert.equal(reportAppealRows[0]?.report_id, '94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1');
  assert.equal(reportAppealRows[0]?.appellant_user_id, '00000000-0000-0000-0000-000000000001');
  assert.equal(reportAppealRows[0]?.status, 'submitted');
  assert.equal(reportAppealRows[0]?.reviewed_by_user_id, null);
  assert.equal(reportAppealRows[0]?.review_note, null);
  assert.equal(reportAppealRows[0]?.reviewed_at, null);
  assert.equal(
    reportAppealRows[0]?.evidence_urls,
    JSON.stringify(['https://evidence.duel-feed.local/appeals/db-submit'])
  );
});

test('appeal submission fails closed when report_appeals db executor does not write exactly one row', async () => {
  failReportAppealInsert = true;

  const response = await fetch(`${baseUrl}/api/v1/reports/4f4d57d3-f6eb-4f98-b4ad-678834f0ab71/appeal`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Fail closed when persistence cannot append the submitted appeal row.'
    })
  });

  assert.equal(response.status, 500);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'INTERNAL_ERROR');
  assert.equal(reportAppealRows.length, 0);
});

test('appellant read path can hydrate persisted appeal by report id from db executor', async () => {
  reportAppealRows.push({
    id: 'db-user-appeal-read-001',
    report_id: '4f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
    appellant_user_id: '00000000-0000-0000-0000-000000000001',
    reason: 'Hydrate the user-facing appeal detail from persisted report_appeals state.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/db-user-read']),
    status: 'submitted',
    reviewed_by_user_id: null,
    review_note: null,
    reviewed_at: null,
    created_at: '2026-03-10T16:50:00.000Z'
  });

  const response = await fetch(`${baseUrl}/api/v1/reports/4f4d57d3-f6eb-4f98-b4ad-678834f0ab71/appeal`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`
    }
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    data: {
      appealId: string;
      reportId: string;
      status: string;
      operationId: string;
      submitAuditId: string;
      sourceReportStatus: string;
      reportStatus: string;
    };
    meta: { links: { status: string } };
  };
  assert.equal(body.data.appealId, 'db-user-appeal-read-001');
  assert.equal(body.data.reportId, '4f4d57d3-f6eb-4f98-b4ad-678834f0ab71');
  assert.equal(body.data.status, 'submitted');
  assert.equal(body.data.operationId, 'db-backed-appeal:db-user-appeal-read-001');
  assert.equal(body.data.submitAuditId, 'db-backed-appeal-submit:db-user-appeal-read-001');
  assert.equal(body.data.sourceReportStatus, 'action_taken');
  assert.equal(body.data.reportStatus, 'action_taken');
  assert.equal(body.meta.links.status, '/api/v1/operations/db-backed-appeal:db-user-appeal-read-001');
});

test('duplicate appeal submission is rejected when persisted report_appeals row already exists', async () => {
  reportAppealRows.push({
    id: 'db-user-appeal-duplicate-001',
    report_id: '94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1',
    appellant_user_id: '00000000-0000-0000-0000-000000000001',
    reason: 'Persisted appeal should still block duplicate submissions after restart.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/db-duplicate']),
    status: 'submitted',
    reviewed_by_user_id: null,
    review_note: null,
    reviewed_at: null,
    created_at: '2026-03-10T16:55:00.000Z'
  });

  const response = await fetch(`${baseUrl}/api/v1/reports/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/appeal`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Reject duplicate appeal submissions even when the original row only exists in SQL.'
    })
  });

  assert.equal(response.status, 409);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'APPEAL_ALREADY_SUBMITTED');
  assert.equal(reportAppealRows.length, 1);
});

test('admin appeal read paths can hydrate persisted appeal + review rows from db executor', async () => {
  reportAppealRows.push({
    id: 'db-appeal-read-001',
    report_id: '4f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
    appellant_user_id: '00000000-0000-0000-0000-000000000001',
    reason: 'Hydrate admin appeal detail from persisted report_appeals row.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/db-read-detail']),
    status: 'accepted',
    reviewed_by_user_id: '00000000-0000-0000-0000-000000000777',
    review_note: 'Read the persisted appeal detail without relying on the in-memory map.',
    reviewed_at: '2026-03-10T17:10:00.000Z',
    created_at: '2026-03-10T17:00:00.000Z'
  });
  reportAppealReviewRows.push({
    id: 'db-appeal-review-read-001',
    appeal_id: 'db-appeal-read-001',
    report_id: '4f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
    reviewer_user_id: '00000000-0000-0000-0000-000000000777',
    decision: 'accepted',
    action: 'restore',
    note: 'Hydrate the append-only appeal review history from SQL query results.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/db-read-history']),
    created_at: '2026-03-10T17:10:00.000Z'
  });

  const detailResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/db-appeal-read-001`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN'
    }
  });

  assert.equal(detailResponse.status, 200);
  const detailBody = (await detailResponse.json()) as {
    data: {
      appealId: string;
      status: string;
      reviewedByUserId: string | null;
      reviewAction: string | null;
      reviewEvidenceUrls: string[];
      reviewAuditId: string | null;
      sourceReportStatus: string;
    };
  };
  assert.equal(detailBody.data.appealId, 'db-appeal-read-001');
  assert.equal(detailBody.data.status, 'accepted');
  assert.equal(detailBody.data.reviewedByUserId, '00000000-0000-0000-0000-000000000777');
  assert.equal(detailBody.data.reviewAction, 'restore');
  assert.deepEqual(detailBody.data.reviewEvidenceUrls, ['https://evidence.duel-feed.local/appeals/db-read-history']);
  assert.equal(detailBody.data.reviewAuditId, 'db-backed-appeal-review:db-appeal-review-read-001');
  assert.equal(detailBody.data.sourceReportStatus, 'action_taken');

  const historyResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/db-appeal-read-001/reviews`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN'
    }
  });

  assert.equal(historyResponse.status, 200);
  const historyBody = (await historyResponse.json()) as {
    data: {
      total: number;
      items: Array<{ appealId: string; decision: string; action: string; evidenceUrls: string[]; note: string }>;
    };
  };
  assert.equal(historyBody.data.total, 1);
  assert.equal(historyBody.data.items[0]?.appealId, 'db-appeal-read-001');
  assert.equal(historyBody.data.items[0]?.decision, 'accepted');
  assert.equal(historyBody.data.items[0]?.action, 'restore');
  assert.deepEqual(historyBody.data.items[0]?.evidenceUrls, ['https://evidence.duel-feed.local/appeals/db-read-history']);
  assert.match(historyBody.data.items[0]?.note ?? '', /sql query results/i);
});

test('admin appeal list can hydrate persisted appeals from db executor', async () => {
  reportAppealRows.push({
    id: 'db-appeal-list-002',
    report_id: '94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1',
    appellant_user_id: '00000000-0000-0000-0000-000000000001',
    reason: 'Hydrate the admin appeal list from persisted report_appeals rows.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/db-list']),
    status: 'accepted',
    reviewed_by_user_id: '00000000-0000-0000-0000-000000000777',
    review_note: 'Read the persisted appeal list without relying on in-memory state.',
    reviewed_at: '2026-03-10T18:05:00.000Z',
    created_at: '2026-03-10T18:00:00.000Z'
  });
  reportAppealReviewRows.push({
    id: 'db-appeal-review-list-002',
    appeal_id: 'db-appeal-list-002',
    report_id: '94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1',
    reviewer_user_id: '00000000-0000-0000-0000-000000000777',
    decision: 'accepted',
    action: 'restore',
    note: 'Hydrate the persisted list row with append-only review metadata.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/db-list-review']),
    created_at: '2026-03-10T18:05:00.000Z'
  });
  reportAppealRows.push({
    id: 'db-appeal-list-orphan-003',
    report_id: 'missing-report-appeal-003',
    appellant_user_id: '00000000-0000-0000-0000-000000000001',
    reason: 'Keep persisted appeal visible even when the source report row is no longer hydrated in memory.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/db-list-orphan']),
    status: 'accepted',
    reviewed_by_user_id: '00000000-0000-0000-0000-000000000777',
    review_note: 'Fallback to persisted source-report metadata for admin list/detail reads.',
    reviewed_at: '2026-03-10T18:15:00.000Z',
    created_at: '2026-03-10T18:10:00.000Z'
  });
  reportAppealReviewRows.push({
    id: 'db-appeal-review-list-orphan-003',
    appeal_id: 'db-appeal-list-orphan-003',
    report_id: 'missing-report-appeal-003',
    reviewer_user_id: '00000000-0000-0000-0000-000000000777',
    decision: 'accepted',
    action: 'restore',
    note: 'Hydrate review metadata for the orphaned persisted appeal as well.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/db-list-orphan-review']),
    created_at: '2026-03-10T18:15:00.000Z'
  });

  const response = await fetch(`${baseUrl}/api/v1/admin/appeals?status=accepted&reportStatus=action_taken`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN'
    }
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    data: {
      items: Array<{
        appealId: string;
        status: string;
        reportStatus: string | null;
        reportResolvedAt: string | null;
        reviewAction: string | null;
        reviewAuditId: string | null;
        reviewEvidenceUrls: string[];
        reviewNote: string | null;
      }>;
    };
  };
  assert.ok(
    body.data.items.some(
      (item) =>
        item.appealId === 'db-appeal-list-002' &&
        item.status === 'accepted' &&
        item.reportStatus === 'action_taken' &&
        item.reviewAction === 'restore' &&
        item.reviewAuditId === 'db-backed-appeal-review:db-appeal-review-list-002' &&
        item.reviewNote?.includes('persisted appeal list')
    )
  );

  const orphaned = body.data.items.find((item) => item.appealId === 'db-appeal-list-orphan-003');
  assert.ok(orphaned);
  assert.equal(orphaned?.reportStatus, 'action_taken');
  assert.equal(orphaned?.reportResolvedAt, null);
  assert.equal(orphaned?.reviewAuditId, 'db-backed-appeal-review:db-appeal-review-list-orphan-003');
  assert.deepEqual(orphaned?.reviewEvidenceUrls, ['https://evidence.duel-feed.local/appeals/db-list-orphan-review']);

  const detailResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/db-appeal-list-orphan-003`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(detailResponse.status, 200);
  const detailBody = (await detailResponse.json()) as {
    data: {
      appealId: string;
      reportStatus: string;
      reportResolvedAt: string | null;
      sourceReportStatus: string;
      sourceReportResolvedAt: string | null;
    };
  };
  assert.equal(detailBody.data.appealId, 'db-appeal-list-orphan-003');
  assert.equal(detailBody.data.reportStatus, 'action_taken');
  assert.equal(detailBody.data.reportResolvedAt, null);
  assert.equal(detailBody.data.sourceReportStatus, 'action_taken');
  assert.equal(detailBody.data.sourceReportResolvedAt, null);
});

test('persisted-only appeal can be reviewed through admin endpoint and updates db-backed state', async () => {
  const reportResponse = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '00001111-2222-4333-8444-555566667777',
      type: 'spam',
      reason: 'Create a fresh actionable report before reviewing a persisted-only appeal.'
    })
  });
  assert.equal(reportResponse.status, 201);
  const reportBody = (await reportResponse.json()) as { data: { id: string } };

  const reportReviewResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Make the report appealable before exercising the persisted-only admin review path.',
      evidenceUrls: ['https://evidence.duel-feed.local/reports/persisted-only-review-seed']
    })
  });
  assert.equal(reportReviewResponse.status, 200);

  reportAppealRows.push({
    id: 'db-persisted-review-001',
    report_id: reportBody.data.id,
    appellant_user_id: '00000000-0000-0000-0000-000000000001',
    reason: 'Review this appeal after reloading only from SQL-backed persistence.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/persisted-only']),
    status: 'submitted',
    reviewed_by_user_id: null,
    review_note: null,
    reviewed_at: null,
    created_at: '2026-03-10T19:00:00.000Z'
  });

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/db-persisted-review-001/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Persisted-only appeals should still be reviewable from the admin endpoint.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/persisted-only-review']
    })
  });

  assert.equal(reviewResponse.status, 200);
  assert.equal(reportAppealReviewRows.length, 1);
  assert.equal(reportAppealReviewRows[0]?.appeal_id, 'db-persisted-review-001');
  assert.equal(reportAppealRows[0]?.status, 'accepted');
  assert.equal(reportAppealRows[0]?.reviewed_by_user_id, '00000000-0000-0000-0000-000000000777');
  assert.match(reportAppealRows[0]?.review_note ?? '', /persisted-only appeals/i);
  assert.ok(reportAppealRows[0]?.reviewed_at);

  const detailResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/db-persisted-review-001`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(detailResponse.status, 200);
  const detailBody = (await detailResponse.json()) as {
    data: {
      status: string;
      reviewedByUserId: string | null;
      reviewAction: string | null;
      reviewAuditId: string | null;
      reviewEvidenceUrls: string[];
    };
  };
  assert.equal(detailBody.data.status, 'accepted');
  assert.equal(detailBody.data.reviewedByUserId, '00000000-0000-0000-0000-000000000777');
  assert.equal(detailBody.data.reviewAction, 'restore');
  assert.deepEqual(detailBody.data.reviewEvidenceUrls, ['https://evidence.duel-feed.local/appeals/persisted-only-review']);
  assert.ok(detailBody.data.reviewAuditId);
});

test('persisted-only appeal review fails closed when source report cannot be hydrated from memory or SQL', async () => {
  reportAppealRows.push({
    id: 'db-persisted-review-missing-source-001',
    report_id: 'missing-report-review-source-001',
    appellant_user_id: '00000000-0000-0000-0000-000000000001',
    reason: 'Reject persisted-only appeal reviews when the source report is unavailable everywhere.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/persisted-only-missing-source']),
    status: 'submitted',
    reviewed_by_user_id: null,
    review_note: null,
    reviewed_at: null,
    created_at: '2026-03-10T19:03:00.000Z'
  });

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/db-persisted-review-missing-source-001/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'rejected',
      action: 'none',
      note: 'Fail closed when neither in-memory nor SQL-backed source report state can be loaded.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/persisted-only-missing-source-review']
    })
  });

  assert.equal(reviewResponse.status, 409);
  const reviewBody = (await reviewResponse.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(reviewBody.error.code, 'INVALID_STATE_TRANSITION');
  assert.equal(reviewBody.error.details?.reason, 'source_report_unavailable');
  assert.equal(reportAppealReviewRows.length, 0);
  const persistedAppeal = reportAppealRows.find((row) => row.id === 'db-persisted-review-missing-source-001');
  assert.ok(persistedAppeal);
  assert.equal(persistedAppeal?.status, 'submitted');
  assert.equal(persistedAppeal?.reviewed_by_user_id, null);
  assert.equal(persistedAppeal?.review_note, null);
  assert.equal(persistedAppeal?.reviewed_at, null);
});

test('persisted-only appeal review hydrates source report from SQL-backed report query before applying review', async () => {
  reportRows.push({
    id: '11111111-2222-4333-8444-999999999999',
    reporter_user_id: '00000000-0000-0000-0000-000000000009',
    target_type: 'comment',
    target_id: '88888888-2222-4333-8444-999999999999',
    type: 'harassment',
    reason: 'Hydrate this report from SQL-only state during persisted appeal review.',
    status: 'escalated',
    subject_user_id: '00000000-0000-0000-0000-000000000001',
    resolved_at: '2026-03-10T19:02:00.000Z',
    created_at: '2026-03-10T18:59:00.000Z'
  });
  reportAppealRows.push({
    id: 'db-persisted-review-missing-report-001',
    report_id: '11111111-2222-4333-8444-999999999999',
    appellant_user_id: '00000000-0000-0000-0000-000000000001',
    reason: 'Hydrate the source report from SQL-only state before reviewing this appeal.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/persisted-only-missing-report']),
    status: 'submitted',
    reviewed_by_user_id: null,
    review_note: null,
    reviewed_at: null,
    created_at: '2026-03-10T19:05:00.000Z'
  });

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/db-persisted-review-missing-report-001/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'rejected',
      action: 'none',
      note: 'Hydrate SQL-only source reports before applying persisted appeal reviews.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/persisted-only-missing-report-review']
    })
  });

  assert.equal(reviewResponse.status, 200);
  const body = (await reviewResponse.json()) as { data: { reportId: string; reportStatusAfter: string } };
  assert.equal(body.data.reportId, '11111111-2222-4333-8444-999999999999');
  assert.equal(body.data.reportStatusAfter, 'escalated');
  assert.equal(reportAppealReviewRows.length, 1);
  assert.equal(reportAppealReviewRows[0]?.report_id, '11111111-2222-4333-8444-999999999999');
  const persistedAppeal = reportAppealRows.find((row) => row.id === 'db-persisted-review-missing-report-001');
  assert.ok(persistedAppeal);
  assert.equal(persistedAppeal?.status, 'rejected');
  assert.equal(persistedAppeal?.reviewed_by_user_id, '00000000-0000-0000-0000-000000000777');
  assert.match(persistedAppeal?.review_note ?? '', /sql-only source reports/i);

  const detailResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/db-persisted-review-missing-report-001`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(detailResponse.status, 200);
  const detailBody = (await detailResponse.json()) as {
    data: { reportStatus: string; reportResolvedAt: string | null; sourceReportStatus: string };
  };
  assert.equal(detailBody.data.reportStatus, 'escalated');
  assert.equal(detailBody.data.sourceReportStatus, 'escalated');
  assert.equal(detailBody.data.reportResolvedAt, '2026-03-10T19:02:00.000Z');

  const listResponse = await fetch(`${baseUrl}/api/v1/admin/appeals?status=rejected&reportStatus=escalated`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(listResponse.status, 200);
  const listBody = (await listResponse.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reportStatus: string;
        reportResolvedAt: string | null;
        sourceReportStatus: string;
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  const listedAppeal = listBody.data.items.find((item) => item.appealId === 'db-persisted-review-missing-report-001');
  assert.ok(listedAppeal);
  assert.equal(listedAppeal?.reportStatus, 'escalated');
  assert.equal(listedAppeal?.reportResolvedAt, '2026-03-10T19:02:00.000Z');
  assert.equal(listedAppeal?.sourceReportStatus, 'escalated');
  assert.equal(listedAppeal?.sourceReportResolvedAt, '2026-03-10T19:02:00.000Z');
});

test('persisted-only appeal review fails closed when report_appeals decision update does not affect exactly one row', async () => {
  const reportResponse = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '99991111-2222-4333-8444-555566667777',
      type: 'spam',
      reason: 'Create a fresh actionable report before forcing persisted-only review update failure.'
    })
  });
  assert.equal(reportResponse.status, 201);
  const reportBody = (await reportResponse.json()) as { data: { id: string } };

  const reportReviewResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Make the report appealable before forcing the persisted-only decision-update failure path.',
      evidenceUrls: ['https://evidence.duel-feed.local/reports/persisted-only-update-fail-seed']
    })
  });
  assert.equal(reportReviewResponse.status, 200);

  reportAppealRows.push({
    id: 'db-persisted-review-update-fail-001',
    report_id: reportBody.data.id,
    appellant_user_id: '00000000-0000-0000-0000-000000000001',
    reason: 'Keep this persisted-only appeal submitted if the review decision update fails closed.',
    evidence_urls: JSON.stringify(['https://evidence.duel-feed.local/appeals/persisted-only-update-fail']),
    status: 'submitted',
    reviewed_by_user_id: null,
    review_note: null,
    reviewed_at: null,
    created_at: '2026-03-10T19:10:00.000Z'
  });

  failReportAppealReviewDecisionUpdate = true;

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/db-persisted-review-update-fail-001/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Fail closed when the persisted-only appeal review cannot update exactly one report_appeals row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/persisted-only-update-fail-review']
    })
  });

  assert.equal(reviewResponse.status, 500);
  const body = (await reviewResponse.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'INTERNAL_ERROR');
  assert.equal(reportAppealReviewRows.length, 0);
  const persistedAppeal = reportAppealRows.find((row) => row.id === 'db-persisted-review-update-fail-001');
  assert.ok(persistedAppeal);
  assert.equal(persistedAppeal?.status, 'submitted');
  assert.equal(persistedAppeal?.reviewed_by_user_id, null);
  assert.equal(persistedAppeal?.review_note, null);
  assert.equal(persistedAppeal?.reviewed_at, null);
});

test('appeal review writes append-only review row through report_appeal_reviews db executor', async () => {
  const reportResponse = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '11111111-2222-4333-8444-555555555555',
      type: 'spam',
      reason: 'Create a fresh actionable report before persisting the appeal review append row.'
    })
  });
  assert.equal(reportResponse.status, 201);
  const reportBody = (await reportResponse.json()) as { data: { id: string } };

  const reportReviewResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Make the report appealable before persisting the appeal review append row.',
      evidenceUrls: ['https://evidence.duel-feed.local/reports/db-review-seed']
    })
  });
  assert.equal(reportReviewResponse.status, 200);

  const submitResponse = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Seed a submitted appeal before persisting the review append row.'
    })
  });
  assert.equal(submitResponse.status, 202);
  const submitBody = (await submitResponse.json()) as { data: { appealId: string } };

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Persist the appeal review decision in append-only storage.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/db-review']
    })
  });

  assert.equal(reviewResponse.status, 200);
  assert.equal(reportAppealReviewRows.length, 1);
  assert.equal(reportAppealReviewRows[0]?.appeal_id, submitBody.data.appealId);
  assert.equal(reportAppealReviewRows[0]?.report_id, reportBody.data.id);
  assert.equal(reportAppealReviewRows[0]?.reviewer_user_id, '00000000-0000-0000-0000-000000000777');
  assert.equal(reportAppealReviewRows[0]?.decision, 'accepted');
  assert.equal(reportAppealReviewRows[0]?.action, 'restore');
  assert.equal(reportAppealReviewRows[0]?.note, 'Persist the appeal review decision in append-only storage.');
  assert.equal(
    reportAppealReviewRows[0]?.evidence_urls,
    JSON.stringify(['https://evidence.duel-feed.local/appeals/db-review'])
  );

  const historyResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN'
    }
  });

  assert.equal(historyResponse.status, 200);
  const historyBody = (await historyResponse.json()) as {
    data: {
      total: number;
      items: Array<{ appealId: string; decision: string; action: string; evidenceUrls: string[]; note: string }>;
    };
  };
  assert.equal(historyBody.data.total, 1);
  assert.equal(historyBody.data.items[0]?.appealId, submitBody.data.appealId);
  assert.equal(historyBody.data.items[0]?.decision, 'accepted');
  assert.equal(historyBody.data.items[0]?.action, 'restore');
  assert.deepEqual(historyBody.data.items[0]?.evidenceUrls, ['https://evidence.duel-feed.local/appeals/db-review']);
  assert.match(historyBody.data.items[0]?.note ?? '', /append-only storage/i);
});

test('appeal review rolls back persisted appeal decision when report_appeal_reviews append fails', async () => {
  const reportResponse = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '55555555-6666-4777-8888-999999999999',
      type: 'spam',
      reason: 'Create a fresh actionable report before asserting persisted appeal rollback semantics.'
    })
  });
  assert.equal(reportResponse.status, 201);
  const reportBody = (await reportResponse.json()) as { data: { id: string } };

  const reportReviewResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Make the report appealable before asserting persisted rollback semantics.',
      evidenceUrls: ['https://evidence.duel-feed.local/reports/db-review-rollback-seed']
    })
  });
  assert.equal(reportReviewResponse.status, 200);

  const submitResponse = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Seed a submitted appeal before forcing review append rollback.'
    })
  });
  assert.equal(submitResponse.status, 202);
  const submitBody = (await submitResponse.json()) as { data: { appealId: string } };

  failReportAppealReviewInsert = true;

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Rollback persisted report_appeals state if append-only review persistence fails.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/db-review-rollback']
    })
  });

  assert.equal(reviewResponse.status, 500);
  const body = (await reviewResponse.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'INTERNAL_ERROR');
  assert.equal(reportAppealReviewRows.length, 0);
  const persistedAppeal = reportAppealRows.find((row) => row.id === submitBody.data.appealId);
  assert.ok(persistedAppeal);
  assert.equal(persistedAppeal?.status, 'submitted');
  assert.equal(persistedAppeal?.reviewed_by_user_id, null);
  assert.equal(persistedAppeal?.review_note, null);
  assert.equal(persistedAppeal?.reviewed_at, null);
});

test('appeal review fails closed when report_appeal_reviews db executor does not write exactly one row', async () => {
  const reportResponse = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '66666666-7777-4888-8999-000000000000',
      type: 'spam',
      reason: 'Create a fresh actionable report before forcing appeal review persistence failure.'
    })
  });
  assert.equal(reportResponse.status, 201);
  const reportBody = (await reportResponse.json()) as { data: { id: string } };

  const reportReviewResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Make the report appealable before forcing persistence failure.',
      evidenceUrls: ['https://evidence.duel-feed.local/reports/db-review-failure-seed']
    })
  });
  assert.equal(reportReviewResponse.status, 200);

  const submitResponse = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Seed a submitted appeal before forcing review persistence failure.'
    })
  });
  assert.equal(submitResponse.status, 202);
  const submitBody = (await submitResponse.json()) as { data: { appealId: string } };

  failReportAppealReviewInsert = true;

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000777')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'rejected',
      note: 'Fail closed when review persistence cannot append exactly one row.'
    })
  });

  assert.equal(reviewResponse.status, 500);
  const body = (await reviewResponse.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'INTERNAL_ERROR');
  assert.equal(reportAppealReviewRows.length, 0);
});
