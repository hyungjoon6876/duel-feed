import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlVoteStore } from './vote-store-sql.ts';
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

const VOTE_ROW = {
  id: 'vote-1',
  match_id: 'match-1',
  user_id: 'user-1',
  side: 'left',
  created_at: '2026-03-10T00:00:00.000Z',
};

// --- create ---

test('create returns mapped VoteRecord on successful insert', async () => {
  const db = createMockExecutor({
    query: () => [{ ...VOTE_ROW }],
  });
  const store = new SqlVoteStore(db);

  const result = await store.create('match-1', 'user-1', 'left');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.vote.matchId, 'match-1');
    assert.equal(result.vote.userId, 'user-1');
    assert.equal(result.vote.side, 'left');
    assert.equal(result.vote.createdAt, '2026-03-10T00:00:00.000Z');
  }

  assert.match(db.calls[0].sql, /INSERT INTO votes/);
  assert.match(db.calls[0].sql, /ON CONFLICT.*DO NOTHING/);
});

test('create returns DUPLICATE_VOTE when insert returns no rows', async () => {
  const db = createMockExecutor({
    query: () => [], // ON CONFLICT DO NOTHING — no RETURNING
  });
  const store = new SqlVoteStore(db);

  const result = await store.create('match-1', 'user-1', 'right');

  assert.deepEqual(result, { ok: false, code: 'DUPLICATE_VOTE' });
});

test('create passes correct params to SQL', async () => {
  const db = createMockExecutor({
    query: () => [{ ...VOTE_ROW, side: 'right' }],
  });
  const store = new SqlVoteStore(db);

  await store.create('match-42', 'user-7', 'right');

  assert.deepEqual(db.calls[0].params, ['match-42', 'user-7', 'right']);
});

// --- summarize ---

test('summarize returns left/right/total from grouped rows', async () => {
  const db = createMockExecutor({
    query: () => [
      { side: 'left', count: '3' },
      { side: 'right', count: '2' },
    ],
  });
  const store = new SqlVoteStore(db);

  const summary = await store.summarize('match-1');

  assert.deepEqual(summary, { left: 3, right: 2, total: 5 });
  assert.match(db.calls[0].sql, /GROUP BY side/);
  assert.equal(db.calls[0].params[0], 'match-1');
});

test('summarize returns zeroes when no votes exist', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlVoteStore(db);

  const summary = await store.summarize('empty-match');

  assert.deepEqual(summary, { left: 0, right: 0, total: 0 });
});

test('summarize handles single-side votes', async () => {
  const db = createMockExecutor({
    query: () => [{ side: 'right', count: '7' }],
  });
  const store = new SqlVoteStore(db);

  const summary = await store.summarize('match-1');

  assert.deepEqual(summary, { left: 0, right: 7, total: 7 });
});
