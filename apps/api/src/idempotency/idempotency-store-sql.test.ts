import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlIdempotencyStore } from './idempotency-store-sql.ts';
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
const EXPIRES = '2026-03-11T12:00:00.000Z';

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'idem-1',
    scope: 'POST /matches',
    idempotency_key: 'key-abc',
    request_hash: 'sha256-hash',
    response_status: 201,
    response_body: { id: 'match-1', status: 'pending' },
    resource_id: 'match-1',
    expires_at: EXPIRES,
    created_at: NOW,
    ...overrides,
  };
}

// --- Tests ---

test('check returns record when key exists and not expired', async () => {
  const row = makeRow();
  const db = createMockExecutor({ queryOneRow: row });
  const store = new SqlIdempotencyStore(db);

  const result = await store.check('POST /matches', 'key-abc');

  assert.ok(result);
  assert.equal(result.id, 'idem-1');
  assert.equal(result.scope, 'POST /matches');
  assert.equal(result.idempotencyKey, 'key-abc');
  assert.equal(result.requestHash, 'sha256-hash');
  assert.equal(result.responseStatus, 201);
  assert.deepEqual(result.responseBody, { id: 'match-1', status: 'pending' });
  assert.equal(result.resourceId, 'match-1');
  assert.equal(result.expiresAt, EXPIRES);
  assert.equal(result.createdAt, NOW);

  // Verify SQL params
  assert.equal(db.calls.length, 1);
  assert.deepEqual(db.calls[0]!.params, ['POST /matches', 'key-abc']);
  assert.ok(db.calls[0]!.sql.includes('expires_at > NOW()'));
});

test('check returns null when key does not exist', async () => {
  const db = createMockExecutor({ queryOneRow: null });
  const store = new SqlIdempotencyStore(db);

  const result = await store.check('POST /matches', 'nonexistent');

  assert.equal(result, null);
  assert.equal(db.calls.length, 1);
});

test('save inserts new record and returns it', async () => {
  const row = makeRow();
  const db = createMockExecutor({ queryRows: [[row]] });
  const store = new SqlIdempotencyStore(db);

  const result = await store.save({
    scope: 'POST /matches',
    key: 'key-abc',
    requestHash: 'sha256-hash',
    responseStatus: 201,
    responseBody: { id: 'match-1', status: 'pending' },
    resourceId: 'match-1',
  });

  assert.equal(result.id, 'idem-1');
  assert.equal(result.scope, 'POST /matches');
  assert.equal(result.idempotencyKey, 'key-abc');
  assert.equal(result.responseStatus, 201);

  // Verify SQL params
  assert.equal(db.calls.length, 1);
  const params = db.calls[0]!.params;
  assert.equal(params[0], 'POST /matches');
  assert.equal(params[1], 'key-abc');
  assert.equal(params[2], 'sha256-hash');
  assert.equal(params[3], 201);
  assert.equal(params[4], JSON.stringify({ id: 'match-1', status: 'pending' }));
  assert.equal(params[5], 'match-1');

  // Verify INSERT with ON CONFLICT
  assert.ok(db.calls[0]!.sql.includes('ON CONFLICT'));
  assert.ok(db.calls[0]!.sql.includes("INTERVAL '24 hours'"));
});

test('save falls back to check when key already exists (ON CONFLICT DO NOTHING)', async () => {
  const existingRow = makeRow();
  // First call (INSERT) returns empty (conflict), second call (check/queryOne) returns existing
  const db = createMockExecutor({ queryRows: [[]], queryOneRow: existingRow });
  const store = new SqlIdempotencyStore(db);

  const result = await store.save({
    scope: 'POST /matches',
    key: 'key-abc',
    requestHash: 'sha256-hash',
    responseStatus: 201,
    responseBody: { id: 'match-1', status: 'pending' },
    resourceId: 'match-1',
  });

  assert.equal(result.id, 'idem-1');
  assert.equal(result.idempotencyKey, 'key-abc');

  // Two calls: INSERT (empty result) then SELECT (check)
  assert.equal(db.calls.length, 2);
  assert.ok(db.calls[0]!.sql.includes('INSERT'));
  assert.ok(db.calls[1]!.sql.includes('SELECT'));
});

test('save with null resourceId passes null', async () => {
  const row = makeRow({ resource_id: null });
  const db = createMockExecutor({ queryRows: [[row]] });
  const store = new SqlIdempotencyStore(db);

  const result = await store.save({
    scope: 'POST /votes',
    key: 'key-xyz',
    requestHash: 'hash-2',
    responseStatus: 200,
    responseBody: { ok: true },
  });

  assert.equal(result.resourceId, null);

  const params = db.calls[0]!.params;
  assert.equal(params[5], null);
});
