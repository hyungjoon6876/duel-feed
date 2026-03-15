import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlMatchStore } from './match-store-sql.ts';
import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Mock SqlExecutor that tracks calls and returns configurable results ---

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

const MATCH_ROW = {
  id: 'match-1',
  created_by_user_id: 'user-1',
  left_character_id: 'char-l',
  right_character_id: 'char-r',
  status: 'evaluating',
  title: 'Test Match',
  description: 'A test description',
  ai_result: null,
  evaluation_error_code: null,
  evaluation_attempts: 0,
  evaluated_at: null,
  published_at: null,
  limited_at: null,
  archived_at: null,
  created_at: '2026-03-10T00:00:00.000Z',
  updated_at: '2026-03-10T00:00:00.000Z',
};

// --- get ---

test('get returns mapped MatchRecord when row exists', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...MATCH_ROW }),
  });
  const store = new SqlMatchStore(db);

  const result = await store.get('match-1');

  assert.ok(result);
  assert.equal(result.id, 'match-1');
  assert.equal(result.createdByUserId, 'user-1');
  assert.equal(result.leftCharacterId, 'char-l');
  assert.equal(result.rightCharacterId, 'char-r');
  assert.equal(result.status, 'evaluating');
  assert.equal(result.title, 'Test Match');
  assert.equal(result.description, 'A test description');
  assert.equal(result.publishedAt, null);
  assert.equal(result.evaluationAttempts, 0);
});

test('get returns null when row is missing', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlMatchStore(db);

  const result = await store.get('nonexistent');
  assert.equal(result, null);
});

// --- create ---

test('create inserts daily_permission and match, returns MatchRecord', async () => {
  const db = createMockExecutor({
    execute: () => 1, // daily_permissions INSERT succeeds
    queryOne: (sql) => {
      if (sql.includes('INSERT INTO matches')) {
        return { ...MATCH_ROW, status: 'evaluating' };
      }
      return null;
    },
  });
  const store = new SqlMatchStore(db);

  const result = await store.create({
    userId: 'user-1',
    leftCharacterId: 'char-l',
    rightCharacterId: 'char-r',
    title: 'Test Match',
    description: 'A test description',
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.match.createdByUserId, 'user-1');
    assert.equal(result.match.status, 'evaluating');
  }

  // First call should be daily_permissions INSERT
  assert.match(db.calls[0].sql, /INSERT INTO daily_permissions/);
  assert.equal(db.calls[0].params[0], 'user-1');

  // Second call should be matches INSERT
  assert.match(db.calls[1].sql, /INSERT INTO matches/);
});

test('create returns DAILY_LIMIT_EXCEEDED when permission insert returns 0', async () => {
  const db = createMockExecutor({
    execute: () => 0, // daily_permissions conflict — DO NOTHING
  });
  const store = new SqlMatchStore(db);

  const result = await store.create({
    userId: 'user-1',
    leftCharacterId: 'char-l',
    rightCharacterId: 'char-r',
    title: 'Duplicate',
  });

  assert.deepEqual(result, { ok: false, code: 'DAILY_LIMIT_EXCEEDED' });
  assert.equal(db.calls.length, 1); // no match INSERT attempted
});

test('create passes null for missing description', async () => {
  const db = createMockExecutor({
    execute: () => 1,
    queryOne: () => ({ ...MATCH_ROW, description: null }),
  });
  const store = new SqlMatchStore(db);

  await store.create({
    userId: 'user-1',
    leftCharacterId: 'char-l',
    rightCharacterId: 'char-r',
    title: 'No Desc',
  });

  // The match INSERT params should have null as last param
  const matchCall = db.calls.find((c) => c.sql.includes('INSERT INTO matches'));
  assert.ok(matchCall);
  assert.equal(matchCall.params[4], null);
});

// --- list ---

test('list returns items with cursor pagination', async () => {
  const row1 = {
    ...MATCH_ROW,
    id: 'm1',
    published_at: '2026-03-11T00:00:00.000Z',
  };
  const row2 = {
    ...MATCH_ROW,
    id: 'm2',
    published_at: '2026-03-10T00:00:00.000Z',
  };

  const db = createMockExecutor({
    query: () => [row1, row2],
  });
  const store = new SqlMatchStore(db);

  const result = await store.list({ limit: 5 });

  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].id, 'm1');
  assert.equal(result.items[1].id, 'm2');
  assert.equal(result.nextCursor, null);
});

test('list sets nextCursor when more rows exist', async () => {
  const rows = [
    { ...MATCH_ROW, id: 'm1', published_at: '2026-03-12T00:00:00.000Z' },
    { ...MATCH_ROW, id: 'm2', published_at: '2026-03-11T00:00:00.000Z' },
    { ...MATCH_ROW, id: 'm3', published_at: '2026-03-10T00:00:00.000Z' },
  ];

  const db = createMockExecutor({ query: () => rows });
  const store = new SqlMatchStore(db);

  const result = await store.list({ limit: 2 });

  assert.equal(result.items.length, 2);
  assert.deepEqual(
    result.nextCursor,
    JSON.stringify({ publishedAt: '2026-03-11T00:00:00.000Z', id: 'm2' }),
  );
});

test('list applies cursor condition to SQL', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlMatchStore(db);

  await store.list({
    limit: 10,
    cursor: JSON.stringify({ publishedAt: '2026-03-11T00:00:00.000Z', id: 'm5' }),
  });

  const sql = db.calls[0].sql;
  assert.match(sql, /\(published_at, id\) </);
  assert.deepEqual(db.calls[0].params.slice(0, 2), [
    '2026-03-11T00:00:00.000Z',
    'm5',
  ]);
});

test('list applies status filter to SQL', async () => {
  const db = createMockExecutor({ query: () => [] });
  const store = new SqlMatchStore(db);

  await store.list({ limit: 10, status: 'evaluated' });

  const sql = db.calls[0].sql;
  assert.match(sql, /status = \$/);
  assert.equal(db.calls[0].params[0], 'evaluated');
});

// --- publish ---

test('publish transitions match and returns updated record', async () => {
  const publishedRow = {
    ...MATCH_ROW,
    status: 'evaluated',
    published_at: '2026-03-12T00:00:00.000Z',
  };

  const db = createMockExecutor({
    queryOne: (sql) => {
      if (sql.includes('UPDATE matches')) return publishedRow;
      return null;
    },
  });
  const store = new SqlMatchStore(db);

  const result = await store.publish('match-1');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.match.publishedAt, '2026-03-12T00:00:00.000Z');
  }
});

test('publish returns RESOURCE_NOT_FOUND when match does not exist', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlMatchStore(db);

  const result = await store.publish('nonexistent');

  assert.deepEqual(result, { ok: false, code: 'RESOURCE_NOT_FOUND' });
});

test('publish returns INVALID_STATE_TRANSITION when match exists but is not publishable', async () => {
  const db = createMockExecutor({
    queryOne: (sql) => {
      // UPDATE RETURNING returns null (wrong status / already published)
      if (sql.includes('UPDATE matches')) return null;
      // But SELECT confirms it exists
      if (sql.includes('SELECT id FROM matches')) return { id: 'match-1' };
      return null;
    },
  });
  const store = new SqlMatchStore(db);

  const result = await store.publish('match-1');

  assert.deepEqual(result, { ok: false, code: 'INVALID_STATE_TRANSITION' });
});
