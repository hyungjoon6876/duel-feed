import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlReportAssignmentStore } from './report-assignment-store-sql.ts';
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
      const result = handlers.queryOne?.(sql, params);
      if (result instanceof Error) throw result;
      return (result ?? null) as T | null;
    },
    async execute(sql: string, params: unknown[] = []): Promise<number> {
      calls.push({ sql, params });
      return handlers.execute?.(sql, params) ?? 0;
    },
  };
}

const ASSIGNMENT_ROW = {
  id: 'asgn-1',
  report_id: 'report-1',
  assignee_user_id: 'mod-1',
  assigned_by_user_id: null,
  queue_priority: 'normal',
  reason: 'Auto-assigned by triage',
  unassigned_at: null,
  created_at: '2026-03-10T00:00:00.000Z',
};

// --- assign ---

test('assign inserts and returns mapped record', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...ASSIGNMENT_ROW }),
  });
  const store = new SqlReportAssignmentStore(db);

  const result = await store.assign({
    reportId: 'report-1',
    assigneeUserId: 'mod-1',
    priority: 'normal',
    reason: 'Auto-assigned by triage',
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.assignment.id, 'asgn-1');
    assert.equal(result.assignment.reportId, 'report-1');
    assert.equal(result.assignment.assigneeUserId, 'mod-1');
    assert.equal(result.assignment.assignedByUserId, null);
    assert.equal(result.assignment.queuePriority, 'normal');
    assert.equal(result.assignment.reason, 'Auto-assigned by triage');
    assert.equal(result.assignment.unassignedAt, null);
  }

  assert.match(db.calls[0].sql, /INSERT INTO report_assignments/);
  assert.deepEqual(db.calls[0].params, [
    'report-1',
    'mod-1',
    null,
    'normal',
    'Auto-assigned by triage',
  ]);
});

test('assign returns ALREADY_ASSIGNED on unique constraint violation', async () => {
  const db = createMockExecutor({
    queryOne: () => {
      throw new Error(
        'duplicate key value violates unique constraint "uq_report_assignments_active"',
      );
    },
  });
  const store = new SqlReportAssignmentStore(db);

  const result = await store.assign({
    reportId: 'report-1',
    assigneeUserId: 'mod-2',
    priority: 'high',
    reason: 'Manual assign',
  });

  assert.deepEqual(result, { ok: false, code: 'ALREADY_ASSIGNED' });
});

// --- getActiveByReport ---

test('getActiveByReport returns record when active assignment exists', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...ASSIGNMENT_ROW }),
  });
  const store = new SqlReportAssignmentStore(db);

  const result = await store.getActiveByReport('report-1');

  assert.equal(result?.reportId, 'report-1');
  assert.equal(result?.assigneeUserId, 'mod-1');
  assert.match(db.calls[0].sql, /unassigned_at IS NULL/);
});

test('getActiveByReport returns null when no active assignment', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlReportAssignmentStore(db);

  const result = await store.getActiveByReport('report-99');

  assert.equal(result, null);
});

// --- countActiveByAssignee ---

test('countActiveByAssignee returns numeric count', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ count: '5' }),
  });
  const store = new SqlReportAssignmentStore(db);

  const count = await store.countActiveByAssignee('mod-1');

  assert.equal(count, 5);
  assert.match(db.calls[0].sql, /COUNT\(\*\)/);
  assert.match(db.calls[0].sql, /assignee_user_id = \$1/);
  assert.match(db.calls[0].sql, /unassigned_at IS NULL/);
});

// --- unassign ---

test('unassign sets unassigned_at and returns updated record', async () => {
  const unassignedRow = {
    ...ASSIGNMENT_ROW,
    unassigned_at: '2026-03-12T00:00:00.000Z',
  };

  const db = createMockExecutor({
    queryOne: () => unassignedRow,
  });
  const store = new SqlReportAssignmentStore(db);

  const result = await store.unassign('report-1');

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.assignment.unassignedAt, '2026-03-12T00:00:00.000Z');
  }

  assert.match(db.calls[0].sql, /UPDATE report_assignments/);
  assert.match(db.calls[0].sql, /SET unassigned_at = NOW\(\)/);
  assert.match(db.calls[0].sql, /unassigned_at IS NULL/);
});

test('unassign returns NOT_FOUND when no active assignment exists', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlReportAssignmentStore(db);

  const result = await store.unassign('report-99');

  assert.deepEqual(result, { ok: false, code: 'NOT_FOUND' });
});
