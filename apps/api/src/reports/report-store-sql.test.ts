import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlReportStore } from './report-store-sql.ts';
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

const REPORT_ROW = {
  id: 'report-1',
  reporter_user_id: 'user-1',
  target_type: 'comment',
  target_id: 'comment-1',
  type: 'harassment',
  reason: 'Offensive content that violates community guidelines',
  status: 'open',
  resolution_note: null,
  resolved_by_user_id: null,
  resolved_at: null,
  created_at: '2026-03-15T00:00:00.000Z',
};

// --- create ---

test('create inserts report and calls refresh_report_target_counts', async () => {
  const db = createMockExecutor({
    query: (sql) => {
      if (sql.includes('INSERT INTO reports')) {
        return [{ ...REPORT_ROW }];
      }
      if (sql.includes('refresh_report_target_counts')) {
        return []; // void function
      }
      return [];
    },
  });
  const store = new SqlReportStore(db);

  const result = await store.create({
    reporterUserId: 'user-1',
    targetType: 'comment',
    targetId: 'comment-1',
    type: 'harassment',
    reason: 'Offensive content that violates community guidelines',
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.report.id, 'report-1');
    assert.equal(result.report.reporterUserId, 'user-1');
    assert.equal(result.report.targetType, 'comment');
    assert.equal(result.report.targetId, 'comment-1');
    assert.equal(result.report.type, 'harassment');
    assert.equal(result.report.status, 'open');
    assert.equal(result.report.resolutionNote, null);
  }

  // First call: INSERT
  assert.match(db.calls[0].sql, /INSERT INTO reports/);
  assert.match(db.calls[0].sql, /ON CONFLICT.*DO NOTHING/);

  // Second call: refresh aggregate counts
  assert.match(db.calls[1].sql, /refresh_report_target_counts/);
  assert.deepEqual(db.calls[1].params, ['comment', 'comment-1']);
});

test('create returns DUPLICATE_REPORT when insert conflicts', async () => {
  const db = createMockExecutor({
    query: () => [], // ON CONFLICT DO NOTHING — no RETURNING rows
  });
  const store = new SqlReportStore(db);

  const result = await store.create({
    reporterUserId: 'user-1',
    targetType: 'comment',
    targetId: 'comment-1',
    type: 'harassment',
    reason: 'Offensive content that violates community guidelines',
  });

  assert.deepEqual(result, { ok: false, code: 'DUPLICATE_REPORT' });

  // Should NOT call refresh_report_target_counts on duplicate
  assert.equal(db.calls.length, 1);
});

// --- get ---

test('get returns mapped record when row exists', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...REPORT_ROW }),
  });
  const store = new SqlReportStore(db);

  const result = await store.get('report-1');

  assert.ok(result);
  assert.equal(result.id, 'report-1');
  assert.equal(result.reporterUserId, 'user-1');
  assert.equal(result.targetType, 'comment');
  assert.equal(result.type, 'harassment');
  assert.equal(result.status, 'open');
});

test('get returns null when row is missing', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlReportStore(db);

  const result = await store.get('nonexistent');
  assert.equal(result, null);
});

// --- list ---

test('list returns items with cursor pagination', async () => {
  const row1 = { ...REPORT_ROW, id: 'r1', created_at: '2026-03-15T02:00:00.000Z' };
  const row2 = { ...REPORT_ROW, id: 'r2', created_at: '2026-03-15T01:00:00.000Z' };
  const row3 = { ...REPORT_ROW, id: 'r3', created_at: '2026-03-15T00:00:00.000Z' };

  const db = createMockExecutor({ query: () => [row1, row2, row3] });
  const store = new SqlReportStore(db);

  const result = await store.list({ limit: 2 });

  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].id, 'r1');
  assert.equal(result.items[1].id, 'r2');
  assert.deepEqual(result.nextCursor, '2026-03-15T01:00:00.000Z');

  assert.match(db.calls[0].sql, /ORDER BY created_at DESC/);
});

test('list applies status, targetType, and type filters to SQL', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlReportStore(db);

  await store.list({
    limit: 10,
    status: 'open',
    targetType: 'comment',
    type: 'harassment',
  });

  const sql = db.calls[0].sql;
  assert.match(sql, /status = \$/);
  assert.match(sql, /target_type = \$/);
  assert.match(sql, /type = \$/);
  assert.equal(db.calls[0].params[0], 'open');
  assert.equal(db.calls[0].params[1], 'comment');
  assert.equal(db.calls[0].params[2], 'harassment');
});

test('list returns empty nextCursor when no more items', async () => {
  const db = createMockExecutor({ query: () => [{ ...REPORT_ROW }] });
  const store = new SqlReportStore(db);

  const result = await store.list({ limit: 10 });

  assert.equal(result.items.length, 1);
  assert.equal(result.nextCursor, null);
});
