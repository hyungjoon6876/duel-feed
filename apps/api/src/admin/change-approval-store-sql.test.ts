import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlChangeApprovalStore } from './change-approval-store-sql.ts';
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

const APPROVAL_ROW = {
  id: 'appr-1',
  change_id: 'chg-1',
  target_type: 'user_delete',
  target_id: 'user-target-1',
  requested_by_user_id: 'user-requester',
  approved_by_user_id: null,
  approval_token_hash: 'abc123hash',
  status: 'pending',
  reason: 'delete request confirmed by incident playbook',
  expires_at: '2026-03-15T00:30:00.000Z',
  approved_at: null,
  consumed_at: null,
  created_at: '2026-03-15T00:00:00.000Z',
  updated_at: '2026-03-15T00:00:00.000Z',
};

// --- createApprovalRequest ---

test('createApprovalRequest inserts record with hashed token and returns token + record', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...APPROVAL_ROW }),
  });
  const store = new SqlChangeApprovalStore(db);

  const result = await store.createApprovalRequest({
    changeId: 'chg-1',
    targetType: 'user_delete',
    targetId: 'user-target-1',
    requestedByUserId: 'user-requester',
    reason: 'delete request confirmed by incident playbook',
  });

  assert.ok(result.approvalToken);
  assert.ok(result.approvalToken.length > 0);
  assert.equal(result.record.changeId, 'chg-1');
  assert.equal(result.record.targetType, 'user_delete');
  assert.equal(result.record.requestedByUserId, 'user-requester');
  assert.equal(result.record.status, 'pending');

  assert.match(db.calls[0].sql, /INSERT INTO admin_change_approvals/);
  assert.match(db.calls[0].sql, /INTERVAL '30 minutes'/);
  assert.match(db.calls[0].sql, /RETURNING/);

  // Token hash param should be a 64-char hex string (SHA-256)
  const tokenHashParam = db.calls[0].params[4] as string;
  assert.match(tokenHashParam, /^[0-9a-f]{64}$/);
});

// --- get ---

test('get returns mapped record when row exists', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...APPROVAL_ROW }),
  });
  const store = new SqlChangeApprovalStore(db);

  const result = await store.get('chg-1');

  assert.ok(result);
  assert.equal(result.changeId, 'chg-1');
  assert.equal(result.targetType, 'user_delete');
  assert.equal(result.targetId, 'user-target-1');
  assert.equal(result.reason, 'delete request confirmed by incident playbook');
});

test('get returns null when row is missing', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlChangeApprovalStore(db);

  const result = await store.get('nonexistent');
  assert.equal(result, null);
});

// --- approveChange ---

test('approveChange verifies token, checks self-approval, updates status', async () => {
  // We need the real token hash to match. Generate the hash the adapter will compute.
  const { createHash } = await import('node:crypto');
  const fakeToken = 'test-approval-token';
  const fakeTokenHash = createHash('sha256').update(fakeToken).digest('hex');

  const pendingRow = {
    ...APPROVAL_ROW,
    approval_token_hash: fakeTokenHash,
  };

  const approvedRow = {
    ...pendingRow,
    status: 'approved',
    approved_by_user_id: 'user-approver',
    approved_at: '2026-03-15T00:05:00.000Z',
    updated_at: '2026-03-15T00:05:00.000Z',
  };

  const db = createMockExecutor({
    queryOne: (sql) => {
      if (sql.includes('SELECT') && sql.includes('FROM admin_change_approvals') && !sql.includes('UPDATE')) {
        return { ...pendingRow };
      }
      if (sql.includes('UPDATE')) {
        return { ...approvedRow };
      }
      return null;
    },
  });
  const store = new SqlChangeApprovalStore(db);

  const result = await store.approveChange('chg-1', 'user-approver', fakeToken);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.record.status, 'approved');
    assert.equal(result.record.approvedByUserId, 'user-approver');
  }
});

test('approveChange returns FORBIDDEN for self-approval', async () => {
  const db = createMockExecutor({
    queryOne: (sql) => {
      if (sql.includes('SELECT')) {
        return { ...APPROVAL_ROW };
      }
      return null;
    },
  });
  const store = new SqlChangeApprovalStore(db);

  const result = await store.approveChange('chg-1', 'user-requester', 'any-token');

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'FORBIDDEN');
  }
});

// --- consumeApprovalToken ---

test('consumeApprovalToken updates status to consumed', async () => {
  const consumedRow = {
    ...APPROVAL_ROW,
    status: 'consumed',
    consumed_at: '2026-03-15T00:10:00.000Z',
    updated_at: '2026-03-15T00:10:00.000Z',
  };

  const db = createMockExecutor({
    queryOne: () => consumedRow,
  });
  const store = new SqlChangeApprovalStore(db);

  const result = await store.consumeApprovalToken('chg-1');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.record.status, 'consumed');
    assert.equal(result.record.consumedAt, '2026-03-15T00:10:00.000Z');
  }

  assert.match(db.calls[0].sql, /UPDATE admin_change_approvals/);
  assert.match(db.calls[0].sql, /status = 'consumed'/);
  assert.match(db.calls[0].sql, /consumed_at = NOW\(\)/);
  assert.match(db.calls[0].sql, /AND status = 'approved'/);
});

test('consumeApprovalToken returns RESOURCE_NOT_FOUND when change does not exist', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlChangeApprovalStore(db);

  const result = await store.consumeApprovalToken('nonexistent');

  assert.deepEqual(result, { ok: false, code: 'RESOURCE_NOT_FOUND' });
});

test('consumeApprovalToken returns INVALID_STATE_TRANSITION when not in approved status', async () => {
  const db = createMockExecutor({
    queryOne: (sql) => {
      // UPDATE RETURNING returns null (wrong status)
      if (sql.includes('UPDATE')) return null;
      // But SELECT confirms it exists
      if (sql.includes('SELECT')) return { change_id: 'chg-1' };
      return null;
    },
  });
  const store = new SqlChangeApprovalStore(db);

  const result = await store.consumeApprovalToken('chg-1');

  assert.deepEqual(result, { ok: false, code: 'INVALID_STATE_TRANSITION' });
});
