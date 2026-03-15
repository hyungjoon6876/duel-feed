import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlCommentStore } from './comment-store-sql.ts';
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

const COMMENT_ROW = {
  id: 'comment-1',
  match_id: 'match-1',
  user_id: 'user-1',
  content: 'Great match!',
  status: 'visible',
  report_count: 0,
  deleted_at: null,
  created_at: '2026-03-10T00:00:00.000Z',
  updated_at: '2026-03-10T00:00:00.000Z',
};

// --- create ---

test('create checks match state then inserts comment', async () => {
  const db = createMockExecutor({
    queryOne: (sql) => {
      if (sql.includes('SELECT status, published_at FROM matches')) {
        return { status: 'evaluated', published_at: '2026-03-10T00:00:00.000Z' };
      }
      if (sql.includes('INSERT INTO comments')) {
        return { ...COMMENT_ROW };
      }
      return null;
    },
  });
  const store = new SqlCommentStore(db);

  const result = await store.create('match-1', 'user-1', 'Great match!');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.comment.id, 'comment-1');
    assert.equal(result.comment.matchId, 'match-1');
    assert.equal(result.comment.userId, 'user-1');
    assert.equal(result.comment.content, 'Great match!');
    assert.equal(result.comment.status, 'visible');
    assert.equal(result.comment.reportCount, 0);
    assert.equal(result.comment.deletedAt, null);
  }

  assert.equal(db.calls.length, 2);
  assert.match(db.calls[0].sql, /SELECT status, published_at FROM matches/);
  assert.match(db.calls[1].sql, /INSERT INTO comments/);
});

test('create rejects when match has no published_at', async () => {
  const db = createMockExecutor({
    queryOne: (sql) => {
      if (sql.includes('SELECT status, published_at FROM matches')) {
        return { status: 'evaluated', published_at: null };
      }
      return null;
    },
  });
  const store = new SqlCommentStore(db);

  const result = await store.create('match-1', 'user-1', 'Comment');

  assert.deepEqual(result, { ok: false, code: 'INVALID_STATE_TRANSITION' });
  assert.equal(db.calls.length, 1); // no INSERT attempted
});

test('create rejects when match is in draft status', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ status: 'draft', published_at: '2026-03-10T00:00:00.000Z' }),
  });
  const store = new SqlCommentStore(db);

  const result = await store.create('match-1', 'user-1', 'Comment');

  assert.deepEqual(result, { ok: false, code: 'INVALID_STATE_TRANSITION' });
});

test('create rejects when match is limited', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ status: 'limited', published_at: '2026-03-10T00:00:00.000Z' }),
  });
  const store = new SqlCommentStore(db);

  const result = await store.create('match-1', 'user-1', 'Comment');

  assert.deepEqual(result, { ok: false, code: 'INVALID_STATE_TRANSITION' });
});

test('create rejects when match is archived', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ status: 'archived', published_at: '2026-03-10T00:00:00.000Z' }),
  });
  const store = new SqlCommentStore(db);

  const result = await store.create('match-1', 'user-1', 'Comment');

  assert.deepEqual(result, { ok: false, code: 'INVALID_STATE_TRANSITION' });
});

test('create rejects when match is evaluating', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ status: 'evaluating', published_at: '2026-03-10T00:00:00.000Z' }),
  });
  const store = new SqlCommentStore(db);

  const result = await store.create('match-1', 'user-1', 'Comment');

  assert.deepEqual(result, { ok: false, code: 'INVALID_STATE_TRANSITION' });
});

test('create rejects when match does not exist', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlCommentStore(db);

  const result = await store.create('nonexistent', 'user-1', 'Comment');

  assert.deepEqual(result, { ok: false, code: 'INVALID_STATE_TRANSITION' });
});

// --- list ---

test('list returns items with cursor pagination', async () => {
  const row1 = { ...COMMENT_ROW, id: 'c1', created_at: '2026-03-10T00:00:00.000Z' };
  const row2 = { ...COMMENT_ROW, id: 'c2', created_at: '2026-03-10T01:00:00.000Z' };

  const db = createMockExecutor({ query: () => [row1, row2] });
  const store = new SqlCommentStore(db);

  const result = await store.list('match-1', { limit: 10 });

  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].id, 'c1');
  assert.equal(result.items[1].id, 'c2');
  assert.equal(result.nextCursor, null);
});

test('list sets nextCursor when more rows exist', async () => {
  const rows = [
    { ...COMMENT_ROW, id: 'c1', created_at: '2026-03-10T00:00:00.000Z' },
    { ...COMMENT_ROW, id: 'c2', created_at: '2026-03-10T01:00:00.000Z' },
    { ...COMMENT_ROW, id: 'c3', created_at: '2026-03-10T02:00:00.000Z' },
  ];

  const db = createMockExecutor({ query: () => rows });
  const store = new SqlCommentStore(db);

  const result = await store.list('match-1', { limit: 2 });

  assert.equal(result.items.length, 2);
  assert.deepEqual(
    result.nextCursor,
    JSON.stringify({ createdAt: '2026-03-10T01:00:00.000Z', id: 'c2' }),
  );
});

test('list excludes deleted comments by default', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlCommentStore(db);

  await store.list('match-1', { limit: 10 });

  assert.match(db.calls[0].sql, /deleted_at IS NULL/);
});

test('list includes deleted comments when includeDeleted is true', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlCommentStore(db);

  await store.list('match-1', { limit: 10, includeDeleted: true });

  const sql = db.calls[0].sql;
  assert.ok(!sql.includes('deleted_at IS NULL'));
});

test('list applies cursor condition to SQL', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlCommentStore(db);

  await store.list('match-1', {
    limit: 10,
    cursor: JSON.stringify({ createdAt: '2026-03-10T01:00:00.000Z', id: 'c5' }),
  });

  const sql = db.calls[0].sql;
  assert.match(sql, /\(created_at, id\) >/);
  assert.equal(db.calls[0].params[1], '2026-03-10T01:00:00.000Z');
  assert.equal(db.calls[0].params[2], 'c5');
});

test('list orders by created_at ASC', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlCommentStore(db);

  await store.list('match-1', { limit: 10 });

  assert.match(db.calls[0].sql, /ORDER BY created_at ASC/);
});

// --- softDelete ---

test('softDelete marks comment as deleted and returns updated record', async () => {
  const deletedRow = {
    ...COMMENT_ROW,
    status: 'deleted',
    deleted_at: '2026-03-12T00:00:00.000Z',
    updated_at: '2026-03-12T00:00:00.000Z',
  };

  const db = createMockExecutor({
    queryOne: () => deletedRow,
  });
  const store = new SqlCommentStore(db);

  const result = await store.softDelete('comment-1');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.comment.status, 'deleted');
    assert.equal(result.comment.deletedAt, '2026-03-12T00:00:00.000Z');
  }

  assert.match(db.calls[0].sql, /UPDATE comments/);
  assert.match(db.calls[0].sql, /deleted_at = NOW\(\)/);
  assert.match(db.calls[0].sql, /status = 'deleted'/);
  assert.match(db.calls[0].sql, /WHERE id = \$1/);
  assert.match(db.calls[0].sql, /AND deleted_at IS NULL/);
});

test('softDelete returns RESOURCE_NOT_FOUND when no row updated', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlCommentStore(db);

  const result = await store.softDelete('nonexistent');

  assert.deepEqual(result, { ok: false, code: 'RESOURCE_NOT_FOUND' });
});
