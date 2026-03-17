import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleUserDelete,
  type UserDeleteDeps,
  type UserDeletePayload,
  type UserDeleteResult
} from './user-delete-handler.ts';
import type { SqlExecutor } from '../adapters/sql-executor.ts';

// --- Test helpers ---

type QueryOneCall = { sql: string; params: readonly unknown[] };
type ExecuteCall = { sql: string; params: readonly unknown[] };

interface MockDbOptions {
  /** What queryOne returns for the legal_hold check. null = user not found. */
  userRow: { legal_hold: boolean; legal_hold_until: string | null; status: string } | null;
  /** What execute returns for the UPDATE users anonymization. */
  anonymizeCount?: number;
  /** What execute returns for the UPDATE auth_sessions revocation. */
  revokeCount?: number;
}

function createMockDb(opts: MockDbOptions): SqlExecutor & { queryOneCalls: QueryOneCall[]; executeCalls: ExecuteCall[] } {
  const queryOneCalls: QueryOneCall[] = [];
  const executeCalls: ExecuteCall[] = [];
  return {
    queryOneCalls,
    executeCalls,
    async queryOne(sql: string, params: readonly unknown[]) {
      queryOneCalls.push({ sql, params });
      return opts.userRow;
    },
    async execute(sql: string, params: readonly unknown[]) {
      executeCalls.push({ sql, params });
      if (sql.includes('users')) return opts.anonymizeCount ?? 1;
      if (sql.includes('auth_sessions')) return opts.revokeCount ?? 3;
      return 0;
    }
  };
}

function makePayload(overrides: Partial<UserDeletePayload> = {}): UserDeletePayload {
  return {
    userId: 'user-001',
    requestedByUserId: 'admin-001',
    ...overrides
  };
}

function makeDeps(dbOpts: MockDbOptions): UserDeleteDeps & { db: ReturnType<typeof createMockDb> } {
  const db = createMockDb(dbOpts);
  return { db };
}

// --- Tests ---

test('user delete: normal deletion anonymizes user and revokes sessions', async () => {
  const deps = makeDeps({
    userRow: { legal_hold: false, legal_hold_until: null, status: 'active' }
  });
  const payload = makePayload();

  const result = await handleUserDelete(deps, payload);

  assert.equal(result.outcome, 'success');
  assert.equal(result.userId, 'user-001');
});

test('user delete: queries legal_hold status first', async () => {
  const deps = makeDeps({
    userRow: { legal_hold: false, legal_hold_until: null, status: 'active' }
  });
  const payload = makePayload();

  await handleUserDelete(deps, payload);

  assert.equal(deps.db.queryOneCalls.length, 1);
  const call = deps.db.queryOneCalls[0];
  assert.ok(call.sql.includes('legal_hold'), 'Should query legal_hold field');
  assert.ok(call.sql.includes('users'), 'Should query users table');
  assert.deepEqual(call.params, ['user-001']);
});

test('user delete: executes anonymize UPDATE on users table', async () => {
  const deps = makeDeps({
    userRow: { legal_hold: false, legal_hold_until: null, status: 'active' }
  });
  const payload = makePayload();

  await handleUserDelete(deps, payload);

  const userUpdate = deps.db.executeCalls.find(c => c.sql.includes('users'));
  assert.ok(userUpdate, 'Should UPDATE users table');
  assert.ok(userUpdate.sql.includes('deleted_'), 'Should set tombstone email');
  assert.ok(userUpdate.sql.includes('Deleted User'), 'Should set display_name to Deleted User');
  assert.ok(userUpdate.sql.includes('sha256'), 'Should hash oauth_subject');
  assert.ok(userUpdate.sql.includes("status = 'deleted'"), 'Should set status to deleted');
  assert.ok(userUpdate.sql.includes("status != 'deleted'"), 'Should guard against already-deleted');
  assert.deepEqual(userUpdate.params, ['user-001']);
});

test('user delete: revokes all active sessions', async () => {
  const deps = makeDeps({
    userRow: { legal_hold: false, legal_hold_until: null, status: 'active' }
  });
  const payload = makePayload();

  await handleUserDelete(deps, payload);

  const sessionUpdate = deps.db.executeCalls.find(c => c.sql.includes('auth_sessions'));
  assert.ok(sessionUpdate, 'Should UPDATE auth_sessions');
  assert.ok(sessionUpdate.sql.includes('revoked_at'), 'Should set revoked_at');
  assert.ok(sessionUpdate.sql.includes('revoked_at IS NULL'), 'Should only revoke active sessions');
  assert.deepEqual(sessionUpdate.params, ['user-001']);
});

test('user delete: legal_hold with future date blocks deletion', async () => {
  const futureDate = new Date(Date.now() + 86400000).toISOString(); // tomorrow
  const deps = makeDeps({
    userRow: { legal_hold: true, legal_hold_until: futureDate, status: 'active' }
  });
  const payload = makePayload();

  const result = await handleUserDelete(deps, payload);

  assert.equal(result.outcome, 'blocked_legal_hold');
  assert.equal(result.userId, 'user-001');
  // Should NOT have executed any UPDATE
  assert.equal(deps.db.executeCalls.length, 0);
});

test('user delete: legal_hold with past date does not block', async () => {
  const pastDate = new Date(Date.now() - 86400000).toISOString(); // yesterday
  const deps = makeDeps({
    userRow: { legal_hold: true, legal_hold_until: pastDate, status: 'active' }
  });
  const payload = makePayload();

  const result = await handleUserDelete(deps, payload);

  assert.equal(result.outcome, 'success');
  assert.equal(result.userId, 'user-001');
});

test('user delete: legal_hold with null until date does not block', async () => {
  // legal_hold true but no until date means it was cleared or never set properly
  const deps = makeDeps({
    userRow: { legal_hold: true, legal_hold_until: null, status: 'active' }
  });
  const payload = makePayload();

  const result = await handleUserDelete(deps, payload);

  assert.equal(result.outcome, 'success');
});

test('user delete: user not found returns not_found', async () => {
  const deps = makeDeps({ userRow: null });
  const payload = makePayload();

  const result = await handleUserDelete(deps, payload);

  assert.equal(result.outcome, 'not_found');
  assert.equal(result.userId, 'user-001');
  assert.equal(deps.db.executeCalls.length, 0);
});

test('user delete: already deleted user is idempotent (returns success)', async () => {
  const deps = makeDeps({
    userRow: { legal_hold: false, legal_hold_until: null, status: 'deleted' },
    anonymizeCount: 0 // WHERE status != 'deleted' matches 0 rows
  });
  const payload = makePayload();

  const result = await handleUserDelete(deps, payload);

  assert.equal(result.outcome, 'success');
  assert.equal(result.userId, 'user-001');
});

test('user delete: db error returns error outcome', async () => {
  const db: SqlExecutor = {
    async queryOne() { throw new Error('connection timeout'); },
    async execute() { return 0; }
  };
  const deps: UserDeleteDeps = { db };
  const payload = makePayload();

  const result = await handleUserDelete(deps, payload);

  assert.equal(result.outcome, 'error');
  assert.ok(result.errorMessage?.includes('connection timeout'));
});

test('user delete: anonymize error after legal hold check returns error', async () => {
  const queryOneCount = { count: 0 };
  const db: SqlExecutor = {
    async queryOne() {
      queryOneCount.count++;
      return { legal_hold: false, legal_hold_until: null, status: 'active' };
    },
    async execute() { throw new Error('deadlock detected'); }
  };
  const deps: UserDeleteDeps = { db };
  const payload = makePayload();

  const result = await handleUserDelete(deps, payload);

  assert.equal(result.outcome, 'error');
  assert.ok(result.errorMessage?.includes('deadlock'));
});

test('user delete: uses correct userId from payload', async () => {
  const deps = makeDeps({
    userRow: { legal_hold: false, legal_hold_until: null, status: 'active' }
  });
  const payload = makePayload({ userId: 'user-xyz-999' });

  await handleUserDelete(deps, payload);

  // queryOne should use the userId
  assert.deepEqual(deps.db.queryOneCalls[0].params, ['user-xyz-999']);
  // execute calls should also use the userId
  for (const call of deps.db.executeCalls) {
    assert.deepEqual(call.params, ['user-xyz-999']);
  }
});
