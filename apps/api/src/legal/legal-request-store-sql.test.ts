import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlLegalRequestStore } from './legal-request-store-sql.ts';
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

const LEGAL_ROW = {
  id: 'lr-1',
  request_type: 'dmca',
  requester: 'rights-holder@example.com',
  target_type: 'character',
  target_id: 'char-1',
  status: 'received',
  note: null,
  legal_hold: false,
  legal_hold_expires_at: null,
  handled_by_user_id: null,
  due_at: '2026-03-18T00:00:00.000Z',
  created_at: '2026-03-15T00:00:00.000Z',
  updated_at: '2026-03-15T00:00:00.000Z',
};

// --- create ---

test('create inserts legal request and returns mapped record', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...LEGAL_ROW }),
  });
  const store = new SqlLegalRequestStore(db);

  const result = await store.create({
    requestType: 'dmca',
    requester: 'rights-holder@example.com',
    targetType: 'character',
    targetId: 'char-1',
    note: null,
    dueAt: '2026-03-18T00:00:00.000Z',
    legalHold: false,
    legalHoldExpiresAt: null,
  });

  assert.equal(result.id, 'lr-1');
  assert.equal(result.requestType, 'dmca');
  assert.equal(result.requester, 'rights-holder@example.com');
  assert.equal(result.targetType, 'character');
  assert.equal(result.targetId, 'char-1');
  assert.equal(result.status, 'received');
  assert.equal(result.legalHold, false);

  assert.match(db.calls[0].sql, /INSERT INTO legal_requests/);
  assert.match(db.calls[0].sql, /RETURNING/);
});

// --- getById ---

test('getById returns mapped record when row exists', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...LEGAL_ROW }),
  });
  const store = new SqlLegalRequestStore(db);

  const result = await store.getById('lr-1');

  assert.ok(result);
  assert.equal(result.id, 'lr-1');
  assert.equal(result.requestType, 'dmca');
  assert.equal(result.handledByUserId, null);
  assert.equal(result.dueAt, '2026-03-18T00:00:00.000Z');
});

test('getById returns null when row is missing', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlLegalRequestStore(db);

  const result = await store.getById('nonexistent');
  assert.equal(result, null);
});

// --- list ---

test('list returns items with cursor pagination and status filter', async () => {
  const row1 = { ...LEGAL_ROW, id: 'lr-1', created_at: '2026-03-15T02:00:00.000Z' };
  const row2 = { ...LEGAL_ROW, id: 'lr-2', created_at: '2026-03-15T01:00:00.000Z' };
  const row3 = { ...LEGAL_ROW, id: 'lr-3', created_at: '2026-03-15T00:00:00.000Z' };

  const db = createMockExecutor({ query: () => [row1, row2, row3] });
  const store = new SqlLegalRequestStore(db);

  const result = await store.list({ limit: 2, status: 'received' });

  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].id, 'lr-1');
  assert.equal(result.items[1].id, 'lr-2');
  assert.deepEqual(result.nextCursor, '2026-03-15T01:00:00.000Z');

  // Verify status filter is applied
  assert.match(db.calls[0].sql, /status = \$/);
  assert.equal(db.calls[0].params[0], 'received');

  // Verify ORDER BY
  assert.match(db.calls[0].sql, /ORDER BY created_at DESC/);
});

test('list returns empty nextCursor when no more items', async () => {
  const db = createMockExecutor({ query: () => [{ ...LEGAL_ROW }] });
  const store = new SqlLegalRequestStore(db);

  const result = await store.list({ limit: 10 });

  assert.equal(result.items.length, 1);
  assert.equal(result.nextCursor, null);
});

// --- resolve ---

test('resolve updates status and returns mapped record', async () => {
  const resolvedRow = {
    ...LEGAL_ROW,
    status: 'resolved',
    handled_by_user_id: 'admin-1',
    note: 'Content removed',
    updated_at: '2026-03-16T00:00:00.000Z',
  };

  const db = createMockExecutor({
    queryOne: () => resolvedRow,
  });
  const store = new SqlLegalRequestStore(db);

  const result = await store.resolve('lr-1', 'admin-1', 'resolved', 'Content removed');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.record.status, 'resolved');
    assert.equal(result.record.handledByUserId, 'admin-1');
    assert.equal(result.record.note, 'Content removed');
  }

  assert.match(db.calls[0].sql, /UPDATE legal_requests/);
  assert.match(db.calls[0].sql, /SET status = \$2/);
  assert.match(db.calls[0].sql, /handled_by_user_id = \$3/);
  assert.match(db.calls[0].sql, /updated_at = NOW\(\)/);
});

test('resolve returns RESOURCE_NOT_FOUND when no row updated', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlLegalRequestStore(db);

  const result = await store.resolve('nonexistent', 'admin-1', 'rejected');

  assert.deepEqual(result, { ok: false, code: 'RESOURCE_NOT_FOUND' });
});
