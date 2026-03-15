import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlAuditLogStore } from './audit-log-store-sql.ts';
import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Mock SqlExecutor ---

type Call = { sql: string; params: unknown[] };

function createMockExecutor(opts: {
  queryRows?: Record<string, unknown>[][];
  queryOneRow?: Record<string, unknown> | null;
}): SqlExecutor & { calls: Call[] } {
  let queryCallIdx = 0;
  const calls: Call[] = [];

  return {
    calls,

    async query<T>(_sql: string, params?: unknown[]): Promise<T[]> {
      calls.push({ sql: _sql, params: params ?? [] });
      const rows = opts.queryRows?.[queryCallIdx] ?? [];
      queryCallIdx++;
      return rows as T[];
    },

    async queryOne<T>(_sql: string, params?: unknown[]): Promise<T | null> {
      calls.push({ sql: _sql, params: params ?? [] });
      return (opts.queryOneRow ?? null) as T | null;
    },

    async execute(_sql: string, params?: unknown[]): Promise<number> {
      calls.push({ sql: _sql, params: params ?? [] });
      return 0;
    },
  };
}

// --- Test fixture ---

const NOW = '2026-03-10T12:00:00.000Z';

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'audit-1',
    moderator_user_id: 'mod-1',
    target_type: 'user',
    target_id: 'user-42',
    action: 'ban',
    reason: 'Violation of terms of service',
    metadata: { requestId: 'req-1', traceId: 'trace-1', actorRole: 'MODERATOR', reason: 'spam' },
    created_at: NOW,
    ...overrides,
  };
}

// --- Tests ---

test('append inserts and returns audit record', async () => {
  const row = makeRow();
  const db = createMockExecutor({ queryRows: [[row]] });
  const store = new SqlAuditLogStore(db);

  const result = await store.append({
    moderatorUserId: 'mod-1',
    targetType: 'user',
    targetId: 'user-42',
    action: 'ban',
    reason: 'Violation of terms of service',
    metadata: { requestId: 'req-1', traceId: 'trace-1', actorRole: 'MODERATOR', reason: 'spam' },
  });

  assert.equal(result.id, 'audit-1');
  assert.equal(result.targetType, 'user');
  assert.equal(result.targetId, 'user-42');
  assert.equal(result.action, 'ban');
  assert.deepEqual(result.metadata, {
    requestId: 'req-1',
    traceId: 'trace-1',
    actorRole: 'MODERATOR',
    reason: 'spam',
  });
  assert.equal(result.createdAt, NOW);

  // Verify SQL params
  assert.equal(db.calls.length, 1);
  const params = db.calls[0]!.params;
  assert.equal(params[0], 'mod-1');
  assert.equal(params[1], 'user');
  assert.equal(params[2], 'user-42');
  assert.equal(params[3], 'ban');
  assert.equal(params[4], 'Violation of terms of service');
  assert.equal(
    params[5],
    JSON.stringify({ requestId: 'req-1', traceId: 'trace-1', actorRole: 'MODERATOR', reason: 'spam' }),
  );
});

test('list returns items with cursor pagination', async () => {
  const row1 = makeRow({ id: 'audit-1', created_at: '2026-03-10T14:00:00.000Z' });
  const row2 = makeRow({ id: 'audit-2', created_at: '2026-03-10T13:00:00.000Z' });
  const row3 = makeRow({ id: 'audit-3', created_at: '2026-03-10T12:00:00.000Z' });

  // 3 rows for limit=2 means hasMore=true
  const db = createMockExecutor({ queryRows: [[row1, row2, row3]] });
  const store = new SqlAuditLogStore(db);

  const result = await store.list({ limit: 2 });

  assert.equal(result.items.length, 2);
  assert.equal(result.items[0]!.id, 'audit-1');
  assert.equal(result.items[1]!.id, 'audit-2');
  assert.equal(result.nextCursor, '2026-03-10T13:00:00.000Z:audit-2');

  // Verify limit+1 pattern
  assert.equal(db.calls[0]!.params[0], 3);
});

test('list with filters passes targetType and targetId params', async () => {
  const row = makeRow({ id: 'audit-5' });
  const db = createMockExecutor({ queryRows: [[row]] });
  const store = new SqlAuditLogStore(db);

  const result = await store.list({
    targetType: 'character',
    targetId: 'char-7',
    limit: 10,
  });

  assert.equal(result.items.length, 1);
  assert.equal(result.nextCursor, undefined);

  // Verify filter params
  const params = db.calls[0]!.params;
  assert.equal(params[0], 11); // limit+1
  assert.equal(params[1], 'character');
  assert.equal(params[2], 'char-7');

  // Verify SQL contains filter clauses
  assert.ok(db.calls[0]!.sql.includes('target_type'));
  assert.ok(db.calls[0]!.sql.includes('target_id'));
});

test('list with cursor passes cursor decomposition params', async () => {
  const row = makeRow({ id: 'audit-9' });
  const db = createMockExecutor({ queryRows: [[row]] });
  const store = new SqlAuditLogStore(db);

  await store.list({
    limit: 5,
    cursor: '2026-03-10T13:00:00.000Z:audit-4',
  });

  const params = db.calls[0]!.params;
  assert.equal(params[0], 6); // limit+1
  assert.equal(params[1], '2026-03-10T13:00:00.000Z');
  assert.equal(params[2], 'audit-4');

  // Verify SQL contains cursor clause
  assert.ok(db.calls[0]!.sql.includes('(created_at, id) <'));
});

test('list with no results returns empty items and no cursor', async () => {
  const db = createMockExecutor({ queryRows: [[]] });
  const store = new SqlAuditLogStore(db);

  const result = await store.list({ limit: 10 });

  assert.equal(result.items.length, 0);
  assert.equal(result.nextCursor, undefined);
});
