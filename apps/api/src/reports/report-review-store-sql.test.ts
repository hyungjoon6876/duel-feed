import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlReportReviewStore } from './report-review-store-sql.ts';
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

const REVIEW_ROW = {
  id: 'review-1',
  report_id: 'report-1',
  reviewer_user_id: 'mod-1',
  from_status: 'open',
  to_status: 'resolved',
  decision: 'dismiss',
  action: null,
  note: 'Not a violation',
  evidence_urls: '[]',
  created_at: '2026-03-10T00:00:00.000Z',
};

// --- append ---

test('append inserts review and returns mapped record', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...REVIEW_ROW }),
  });
  const store = new SqlReportReviewStore(db);

  const result = await store.append({
    reportId: 'report-1',
    reviewerUserId: 'mod-1',
    fromStatus: 'open',
    toStatus: 'resolved',
    decision: 'dismiss',
    note: 'Not a violation',
  });

  assert.equal(result.ok, true);
  assert.equal(result.review.id, 'review-1');
  assert.equal(result.review.reportId, 'report-1');
  assert.equal(result.review.reviewerUserId, 'mod-1');
  assert.equal(result.review.fromStatus, 'open');
  assert.equal(result.review.toStatus, 'resolved');
  assert.equal(result.review.decision, 'dismiss');
  assert.equal(result.review.action, null);
  assert.equal(result.review.note, 'Not a violation');
  assert.deepEqual(result.review.evidenceUrls, []);

  assert.match(db.calls[0].sql, /INSERT INTO report_reviews/);
});

test('append passes action and evidenceUrls when provided', async () => {
  const rowWithAction = {
    ...REVIEW_ROW,
    action: 'content_removed',
    evidence_urls: '["https://example.com/screenshot.png"]',
  };

  const db = createMockExecutor({
    queryOne: () => rowWithAction,
  });
  const store = new SqlReportReviewStore(db);

  const result = await store.append({
    reportId: 'report-1',
    reviewerUserId: 'mod-1',
    fromStatus: 'open',
    toStatus: 'actioned',
    decision: 'restrict',
    action: 'content_removed',
    note: 'Removed offensive content',
    evidenceUrls: ['https://example.com/screenshot.png'],
  });

  assert.equal(result.ok, true);
  assert.equal(result.review.action, 'content_removed');
  assert.deepEqual(result.review.evidenceUrls, [
    'https://example.com/screenshot.png',
  ]);

  // Verify evidenceUrls passed as JSON string
  assert.equal(
    db.calls[0].params[7],
    '["https://example.com/screenshot.png"]',
  );
});

test('append defaults action to null and evidenceUrls to empty array', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...REVIEW_ROW }),
  });
  const store = new SqlReportReviewStore(db);

  await store.append({
    reportId: 'report-1',
    reviewerUserId: 'mod-1',
    fromStatus: 'open',
    toStatus: 'resolved',
    decision: 'dismiss',
    note: 'No action needed',
  });

  assert.equal(db.calls[0].params[5], null); // action
  assert.equal(db.calls[0].params[7], '[]'); // evidence_urls
});

// --- listByReport ---

test('listByReport returns mapped records ordered by created_at DESC', async () => {
  const row1 = {
    ...REVIEW_ROW,
    id: 'review-1',
    created_at: '2026-03-10T00:00:00.000Z',
  };
  const row2 = {
    ...REVIEW_ROW,
    id: 'review-2',
    created_at: '2026-03-11T00:00:00.000Z',
  };

  const db = createMockExecutor({
    query: () => [row2, row1],
  });
  const store = new SqlReportReviewStore(db);

  const reviews = await store.listByReport('report-1');

  assert.equal(reviews.length, 2);
  assert.equal(reviews[0].id, 'review-2');
  assert.equal(reviews[1].id, 'review-1');
  assert.match(db.calls[0].sql, /ORDER BY created_at DESC/);
  assert.equal(db.calls[0].params[0], 'report-1');
});

test('listByReport returns empty array when no reviews exist', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlReportReviewStore(db);

  const reviews = await store.listByReport('report-99');

  assert.deepEqual(reviews, []);
});

test('listByReport parses evidence_urls from JSON string', async () => {
  const row = {
    ...REVIEW_ROW,
    evidence_urls: '["https://a.com","https://b.com"]',
  };

  const db = createMockExecutor({ query: () => [row] });
  const store = new SqlReportReviewStore(db);

  const reviews = await store.listByReport('report-1');

  assert.deepEqual(reviews[0].evidenceUrls, [
    'https://a.com',
    'https://b.com',
  ]);
});
