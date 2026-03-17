import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlReportAppealStore } from './report-appeal-store-sql.ts';
import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Mock SqlExecutor ---

type MockCall = { sql: string; params: unknown[] };

function createMockExecutor(handlers: {
  query?: (sql: string, params: unknown[]) => unknown[];
  queryOne?: (sql: string, params: unknown[]) => unknown;
  execute?: (sql: string, params: unknown[]) => number;
}): SqlExecutor & { calls: MockCall[] } {
  const calls: MockCall[] = [];
  return {
    calls,
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      calls.push({ sql, params });
      return (handlers.query?.(sql, params) ?? []) as T[];
    },
    async queryOne<T>(sql: string, params: unknown[] = []): Promise<T | null> {
      calls.push({ sql, params });
      return (handlers.queryOne?.(sql, params) ?? null) as T | null;
    },
    async execute(sql: string, params: unknown[] = []): Promise<number> {
      calls.push({ sql, params });
      return handlers.execute?.(sql, params) ?? 0;
    },
  };
}

const APPEAL_ROW = {
  id: 'appeal-1',
  report_id: 'report-1',
  appellant_user_id: 'user-1',
  reason: 'I believe this was a mistake',
  evidence_urls: '[]',
  status: 'pending',
  reviewed_by_user_id: null,
  review_note: null,
  reviewed_at: null,
  created_at: '2026-03-10T00:00:00.000Z',
};

// --- submit ---

test('submit inserts appeal and returns mapped record', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...APPEAL_ROW }),
  });
  const store = new SqlReportAppealStore(db);

  const result = await store.submit({
    reportId: 'report-1',
    appellantUserId: 'user-1',
    reason: 'I believe this was a mistake',
  });

  assert.equal(result.ok, true);
  assert.equal(result.appeal.id, 'appeal-1');
  assert.equal(result.appeal.reportId, 'report-1');
  assert.equal(result.appeal.appellantUserId, 'user-1');
  assert.equal(result.appeal.status, 'pending');
  assert.equal(result.appeal.reviewedByUserId, null);
  assert.deepEqual(result.appeal.evidenceUrls, []);

  assert.match(db.calls[0].sql, /INSERT INTO report_appeals/);
  assert.equal(db.calls[0].params[3], '[]'); // evidence_urls default
});

test('submit passes evidenceUrls as JSON string', async () => {
  const rowWithEvidence = {
    ...APPEAL_ROW,
    evidence_urls: '["https://example.com/proof.png"]',
  };

  const db = createMockExecutor({
    queryOne: () => rowWithEvidence,
  });
  const store = new SqlReportAppealStore(db);

  const result = await store.submit({
    reportId: 'report-1',
    appellantUserId: 'user-1',
    reason: 'Wrongly flagged',
    evidenceUrls: ['https://example.com/proof.png'],
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.appeal.evidenceUrls, [
    'https://example.com/proof.png',
  ]);
  assert.equal(
    db.calls[0].params[3],
    '["https://example.com/proof.png"]',
  );
});

// --- getByReportAndUser ---

test('getByReportAndUser returns record when found', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...APPEAL_ROW }),
  });
  const store = new SqlReportAppealStore(db);

  const result = await store.getByReportAndUser('report-1', 'user-1');

  assert.equal(result?.reportId, 'report-1');
  assert.equal(result?.appellantUserId, 'user-1');
  assert.match(db.calls[0].sql, /report_id = \$1/);
  assert.match(db.calls[0].sql, /appellant_user_id = \$2/);
});

test('getByReportAndUser returns null when not found', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlReportAppealStore(db);

  const result = await store.getByReportAndUser('report-99', 'user-99');

  assert.equal(result, null);
});

// --- getById ---

test('getById returns record when found', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...APPEAL_ROW }),
  });
  const store = new SqlReportAppealStore(db);

  const result = await store.getById('appeal-1');

  assert.equal(result?.id, 'appeal-1');
  assert.match(db.calls[0].sql, /WHERE id = \$1/);
});

// --- list ---

test('list returns items with cursor pagination', async () => {
  const row1 = { ...APPEAL_ROW, id: 'a1', created_at: '2026-03-11T00:00:00.000Z' };
  const row2 = { ...APPEAL_ROW, id: 'a2', created_at: '2026-03-10T00:00:00.000Z' };

  const db = createMockExecutor({ query: () => [row1, row2] });
  const store = new SqlReportAppealStore(db);

  const result = await store.list({ limit: 10 });

  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].id, 'a1');
  assert.equal(result.items[1].id, 'a2');
  assert.equal(result.nextCursor, null);
  assert.match(db.calls[0].sql, /ORDER BY created_at DESC/);
});

test('list sets nextCursor when more rows exist', async () => {
  const rows = [
    { ...APPEAL_ROW, id: 'a1', created_at: '2026-03-12T00:00:00.000Z' },
    { ...APPEAL_ROW, id: 'a2', created_at: '2026-03-11T00:00:00.000Z' },
    { ...APPEAL_ROW, id: 'a3', created_at: '2026-03-10T00:00:00.000Z' },
  ];

  const db = createMockExecutor({ query: () => rows });
  const store = new SqlReportAppealStore(db);

  const result = await store.list({ limit: 2 });

  assert.equal(result.items.length, 2);
  assert.deepEqual(
    result.nextCursor,
    JSON.stringify({ createdAt: '2026-03-11T00:00:00.000Z', id: 'a2' }),
  );
});

test('list filters by status when provided', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlReportAppealStore(db);

  await store.list({ status: 'pending', limit: 10 });

  assert.match(db.calls[0].sql, /status = \$1/);
  assert.equal(db.calls[0].params[0], 'pending');
});

test('list applies cursor condition', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlReportAppealStore(db);

  await store.list({
    limit: 10,
    cursor: JSON.stringify({ createdAt: '2026-03-10T00:00:00.000Z', id: 'a5' }),
  });

  assert.match(db.calls[0].sql, /\(created_at, id\) </);
});

// --- updateReview ---

test('updateReview sets review fields and returns updated record', async () => {
  const reviewedRow = {
    ...APPEAL_ROW,
    status: 'accepted',
    reviewed_by_user_id: 'mod-1',
    review_note: 'Appeal granted',
    reviewed_at: '2026-03-12T00:00:00.000Z',
  };

  const db = createMockExecutor({
    queryOne: () => reviewedRow,
  });
  const store = new SqlReportAppealStore(db);

  const result = await store.updateReview('appeal-1', {
    reviewerUserId: 'mod-1',
    decision: 'accepted',
    note: 'Appeal granted',
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.appeal.status, 'accepted');
    assert.equal(result.appeal.reviewedByUserId, 'mod-1');
    assert.equal(result.appeal.reviewNote, 'Appeal granted');
    assert.equal(result.appeal.reviewedAt, '2026-03-12T00:00:00.000Z');
  }

  assert.match(db.calls[0].sql, /UPDATE report_appeals/);
  assert.match(db.calls[0].sql, /reviewed_at = NOW\(\)/);
  assert.match(db.calls[0].sql, /status = \$4/);
});

test('updateReview returns NOT_FOUND when no row updated', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlReportAppealStore(db);

  const result = await store.updateReview('appeal-99', {
    reviewerUserId: 'mod-1',
    decision: 'rejected',
    note: 'No merit',
  });

  assert.deepEqual(result, { ok: false, code: 'NOT_FOUND' });
});
