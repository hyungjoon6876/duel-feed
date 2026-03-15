import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleRetentionCleanup,
  type RetentionCleanupDeps,
  type RetentionCleanupResult
} from './retention-cleanup-handler.ts';
import type { SqlExecutor } from '../adapters/sql-executor.ts';

// --- Test helpers ---

type ExecuteCall = { sql: string; params: readonly unknown[] };

function createMockDb(rowCounts: Record<string, number> = {}): SqlExecutor & { executeCalls: ExecuteCall[] } {
  const executeCalls: ExecuteCall[] = [];
  return {
    executeCalls,
    async queryOne(_sql: string, _params: readonly unknown[]) {
      return null;
    },
    async execute(sql: string, params: readonly unknown[]) {
      executeCalls.push({ sql, params });
      // Match the SQL to return the appropriate count
      if (sql.includes('idempotency_keys')) return rowCounts.idempotencyKeys ?? 0;
      if (sql.includes('auth_sessions')) return rowCounts.sessions ?? 0;
      if (sql.includes('oauth_states')) return rowCounts.oauthStates ?? 0;
      if (sql.includes('admin_change_approvals')) return rowCounts.changeApprovals ?? 0;
      return 0;
    }
  };
}

function makeDeps(rowCounts: Record<string, number> = {}): RetentionCleanupDeps & { db: ReturnType<typeof createMockDb> } {
  const db = createMockDb(rowCounts);
  return { db };
}

// --- Tests ---

test('retention cleanup: deletes from all four tables and returns counts', async () => {
  const deps = makeDeps({
    idempotencyKeys: 5,
    sessions: 3,
    oauthStates: 12,
    changeApprovals: 1
  });

  const result = await handleRetentionCleanup(deps);

  assert.equal(result.outcome, 'success');
  assert.equal(result.deletedIdempotencyKeys, 5);
  assert.equal(result.deletedSessions, 3);
  assert.equal(result.deletedOAuthStates, 12);
  assert.equal(result.deletedChangeApprovals, 1);
});

test('retention cleanup: executes all four DELETE queries', async () => {
  const deps = makeDeps();

  await handleRetentionCleanup(deps);

  assert.equal(deps.db.executeCalls.length, 4);

  const sqls = deps.db.executeCalls.map(c => c.sql);
  assert.ok(sqls.some(s => s.includes('idempotency_keys') && s.includes('expires_at')),
    'Should delete expired idempotency keys');
  assert.ok(sqls.some(s => s.includes('auth_sessions') && s.includes('revoked_at')),
    'Should delete old revoked sessions');
  assert.ok(sqls.some(s => s.includes('oauth_states') && s.includes('expires_at')),
    'Should delete expired OAuth states');
  assert.ok(sqls.some(s => s.includes('admin_change_approvals') && s.includes('expires_at')),
    'Should delete expired change approvals');
});

test('retention cleanup: idempotency_keys query uses no params', async () => {
  const deps = makeDeps();

  await handleRetentionCleanup(deps);

  const idemCall = deps.db.executeCalls.find(c => c.sql.includes('idempotency_keys'));
  assert.ok(idemCall, 'Should have idempotency_keys DELETE');
  assert.deepEqual(idemCall.params, []);
});

test('retention cleanup: auth_sessions query targets revoked sessions older than 30 days', async () => {
  const deps = makeDeps();

  await handleRetentionCleanup(deps);

  const sessCall = deps.db.executeCalls.find(c => c.sql.includes('auth_sessions'));
  assert.ok(sessCall, 'Should have auth_sessions DELETE');
  assert.ok(sessCall.sql.includes('30'), 'Should reference 30-day retention');
  assert.ok(sessCall.sql.includes('revoked_at IS NOT NULL'), 'Should only target revoked sessions');
});

test('retention cleanup: oauth_states query targets states older than 1 day', async () => {
  const deps = makeDeps();

  await handleRetentionCleanup(deps);

  const oauthCall = deps.db.executeCalls.find(c => c.sql.includes('oauth_states'));
  assert.ok(oauthCall, 'Should have oauth_states DELETE');
  assert.ok(oauthCall.sql.includes('1 day'), 'Should reference 1-day retention');
});

test('retention cleanup: change_approvals query targets approvals older than 7 days', async () => {
  const deps = makeDeps();

  await handleRetentionCleanup(deps);

  const approvalCall = deps.db.executeCalls.find(c => c.sql.includes('admin_change_approvals'));
  assert.ok(approvalCall, 'Should have admin_change_approvals DELETE');
  assert.ok(approvalCall.sql.includes('7 day'), 'Should reference 7-day retention');
});

test('retention cleanup: returns zero counts when nothing to delete', async () => {
  const deps = makeDeps();

  const result = await handleRetentionCleanup(deps);

  assert.equal(result.outcome, 'success');
  assert.equal(result.deletedIdempotencyKeys, 0);
  assert.equal(result.deletedSessions, 0);
  assert.equal(result.deletedOAuthStates, 0);
  assert.equal(result.deletedChangeApprovals, 0);
});

test('retention cleanup: returns error outcome when db throws', async () => {
  const db: SqlExecutor = {
    async queryOne() { return null; },
    async execute() { throw new Error('connection refused'); }
  };
  const deps: RetentionCleanupDeps = { db };

  const result = await handleRetentionCleanup(deps);

  assert.equal(result.outcome, 'error');
  assert.equal(result.deletedIdempotencyKeys, 0);
  assert.equal(result.deletedSessions, 0);
  assert.equal(result.deletedOAuthStates, 0);
  assert.equal(result.deletedChangeApprovals, 0);
});

test('retention cleanup: partial failure still returns error', async () => {
  let callCount = 0;
  const db: SqlExecutor = {
    async queryOne() { return null; },
    async execute() {
      callCount++;
      if (callCount === 3) throw new Error('disk full');
      return 2;
    }
  };
  const deps: RetentionCleanupDeps = { db };

  const result = await handleRetentionCleanup(deps);

  assert.equal(result.outcome, 'error');
});
