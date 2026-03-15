import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlOperationStore } from './operation-store-sql.ts';
import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Mock SqlExecutor ---

type Call = { sql: string; params: unknown[] };

function createMockExecutor(opts: {
  queryRows?: Record<string, unknown>[][];
  queryOneRow?: Record<string, unknown> | null;
  executeResult?: number;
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
      return opts.executeResult ?? 0;
    },
  };
}

// --- Test fixture ---

const NOW = '2026-03-10T12:00:00.000Z';

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'op-1',
    operation_type: 're_evaluate_match',
    status: 'queued',
    resource_type: 'match',
    resource_id: 'match-42',
    requested_by_user_id: 'user-1',
    reason: 'Appeal granted',
    progress: 0,
    result: null,
    error_code: null,
    error_message: null,
    created_at: NOW,
    updated_at: NOW,
    completed_at: null,
    ...overrides,
  };
}

// --- Tests ---

test('create inserts and returns operation with status=queued', async () => {
  const row = makeRow();
  const db = createMockExecutor({ queryRows: [[row]] });
  const store = new SqlOperationStore(db);

  const result = await store.create({
    operationType: 're_evaluate_match',
    resourceType: 'match',
    resourceId: 'match-42',
    requestedByUserId: 'user-1',
    reason: 'Appeal granted',
  });

  assert.equal(result.id, 'op-1');
  assert.equal(result.operationType, 're_evaluate_match');
  assert.equal(result.status, 'queued');
  assert.equal(result.progress, 0);
  assert.equal(result.requestedByUserId, 'user-1');
  assert.equal(result.result, null);
  assert.equal(result.errorCode, null);
  assert.equal(result.completedAt, null);

  // Verify SQL params
  assert.equal(db.calls.length, 1);
  const params = db.calls[0]!.params;
  assert.equal(params[0], 're_evaluate_match');
  assert.equal(params[1], 'match');
  assert.equal(params[2], 'match-42');
  assert.equal(params[3], 'user-1');
  assert.equal(params[4], 'Appeal granted');
  assert.ok(db.calls[0]!.sql.includes("'queued'"));
});

test('get returns operation by id', async () => {
  const row = makeRow();
  const db = createMockExecutor({ queryOneRow: row });
  const store = new SqlOperationStore(db);

  const result = await store.get('op-1');

  assert.ok(result);
  assert.equal(result.id, 'op-1');
  assert.equal(result.operationType, 're_evaluate_match');
  assert.equal(result.requestedByUserId, 'user-1');

  assert.equal(db.calls.length, 1);
  assert.deepEqual(db.calls[0]!.params, ['op-1']);
});

test('get returns null if not found', async () => {
  const db = createMockExecutor({ queryOneRow: null });
  const store = new SqlOperationStore(db);

  const result = await store.get('nonexistent');

  assert.equal(result, null);
});

test('updateProgress transitions status and sets completed_at for terminal states', async () => {
  const currentRow = makeRow({ status: 'running', progress: 50 });
  const updatedRow = makeRow({
    status: 'succeeded',
    progress: 100,
    result: { winner: 'char-a' },
    completed_at: '2026-03-10T13:00:00.000Z',
    updated_at: '2026-03-10T13:00:00.000Z',
  });

  // First call: queryOne (get current), second call: query (UPDATE RETURNING)
  const db = createMockExecutor({
    queryOneRow: currentRow,
    queryRows: [[updatedRow]],
  });
  const store = new SqlOperationStore(db);

  const result = await store.updateProgress('op-1', {
    status: 'succeeded',
    progress: 100,
    result: { winner: 'char-a' },
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.record.status, 'succeeded');
    assert.equal(result.record.progress, 100);
    assert.deepEqual(result.record.result, { winner: 'char-a' });
    assert.equal(result.record.completedAt, '2026-03-10T13:00:00.000Z');
  }

  // Two calls: SELECT (get) then UPDATE
  assert.equal(db.calls.length, 2);
  assert.ok(db.calls[1]!.sql.includes('UPDATE'));
  assert.ok(db.calls[1]!.sql.includes('completed_at = NOW()'));
});

test('updateProgress rejects when current status is terminal', async () => {
  const terminalRow = makeRow({
    status: 'succeeded',
    progress: 100,
    completed_at: '2026-03-10T13:00:00.000Z',
  });

  const db = createMockExecutor({ queryOneRow: terminalRow });
  const store = new SqlOperationStore(db);

  const result = await store.updateProgress('op-1', { status: 'running', progress: 50 });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'INVALID_STATE_TRANSITION');
    assert.equal(result.reason, 'operation_already_terminal');
  }

  // Only one call (the SELECT), no UPDATE attempted
  assert.equal(db.calls.length, 1);
});

test('updateProgress returns RESOURCE_NOT_FOUND when id missing', async () => {
  const db = createMockExecutor({ queryOneRow: null });
  const store = new SqlOperationStore(db);

  const result = await store.updateProgress('nonexistent', { status: 'running' });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'RESOURCE_NOT_FOUND');
  }
});

test('delete calls DELETE with correct id param', async () => {
  const db = createMockExecutor({ executeResult: 1 });
  const store = new SqlOperationStore(db);

  const count = await store.delete('op-1');

  assert.equal(count, 1);
  assert.equal(db.calls.length, 1);
  assert.ok(db.calls[0]!.sql.includes('DELETE'));
  assert.deepEqual(db.calls[0]!.params, ['op-1']);
});

test('create with optional fields as undefined passes null', async () => {
  const row = makeRow({ operation_type: 'user_delete', resource_type: null, resource_id: null, reason: null });
  const db = createMockExecutor({ queryRows: [[row]] });
  const store = new SqlOperationStore(db);

  const result = await store.create({
    operationType: 'user_delete',
    requestedByUserId: 'admin-1',
  });

  assert.equal(result.operationType, 'user_delete');

  const params = db.calls[0]!.params;
  assert.equal(params[1], null); // resourceType
  assert.equal(params[2], null); // resourceId
  assert.equal(params[4], null); // reason
});
