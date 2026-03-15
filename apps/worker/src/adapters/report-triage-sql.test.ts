import test from 'node:test';
import assert from 'node:assert/strict';
import type { SqlExecutor } from './sql-executor.ts';
import type { ModeratorCandidate } from '../handlers/report-triage-handler.ts';
import {
  SqlReportStateAdapter,
  SqlModeratorPoolAdapter,
  SqlReportAssignmentAdapter,
  createTriageSqlAdapters,
} from './report-triage-sql.ts';

// --- Fake SqlExecutor ---

type QueryOneHandler = (sql: string, params: readonly unknown[]) => Promise<unknown>;

function createFakeExecutor(onQueryOne: QueryOneHandler): SqlExecutor {
  return {
    async queryOne(sql: string, params: readonly unknown[]): Promise<unknown> {
      return onQueryOne(sql, params);
    },
    async execute(_sql: string, _params: readonly unknown[]): Promise<number> {
      return 0;
    },
  };
}

// --- SqlReportStateAdapter ---

test('getReportStatus returns status for existing report', async () => {
  const db = createFakeExecutor(async (_sql, _params) => ({ status: 'open' }));
  const adapter = new SqlReportStateAdapter(db);

  const status = await adapter.getReportStatus('report-1');

  assert.equal(status, 'open');
});

test('getReportStatus returns null for missing report', async () => {
  const db = createFakeExecutor(async (_sql, _params) => null);
  const adapter = new SqlReportStateAdapter(db);

  const status = await adapter.getReportStatus('nonexistent');

  assert.equal(status, null);
});

// --- SqlModeratorPoolAdapter ---

test('getAvailableModerators returns parsed candidates', async () => {
  const candidates: ModeratorCandidate[] = [
    { userId: 'mod-1', role: 'MODERATOR', activeCaseCount: 3 },
    { userId: 'admin-1', role: 'ADMIN', activeCaseCount: 7 },
  ];

  const db = createFakeExecutor(async (_sql, _params) => ({ candidates }));
  const adapter = new SqlModeratorPoolAdapter(db);

  const result = await adapter.getAvailableModerators();

  assert.equal(result.length, 2);
  assert.deepEqual(result[0], { userId: 'mod-1', role: 'MODERATOR', activeCaseCount: 3 });
  assert.deepEqual(result[1], { userId: 'admin-1', role: 'ADMIN', activeCaseCount: 7 });
});

test('getAvailableModerators returns empty array when no candidates', async () => {
  const db = createFakeExecutor(async (_sql, _params) => ({ candidates: [] }));
  const adapter = new SqlModeratorPoolAdapter(db);

  const result = await adapter.getAvailableModerators();

  assert.deepEqual(result, []);
});

test('getAvailableModerators returns empty array when queryOne returns null', async () => {
  const db = createFakeExecutor(async (_sql, _params) => null);
  const adapter = new SqlModeratorPoolAdapter(db);

  const result = await adapter.getAvailableModerators();

  assert.deepEqual(result, []);
});

// --- SqlReportAssignmentAdapter ---

test('createAssignment returns ok with assignment record', async () => {
  const db = createFakeExecutor(async (_sql, _params) => ({
    id: 'assign-42',
    created_at: '2026-03-07T12:00:00Z',
  }));
  const adapter = new SqlReportAssignmentAdapter(db);

  const result = await adapter.createAssignment({
    reportId: 'report-1',
    assigneeUserId: 'mod-1',
    priority: 'high',
    reason: 'auto_triage',
    assignedByUserId: null,
  });

  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.deepEqual(result.assignment, {
    assignmentId: 'assign-42',
    reportId: 'report-1',
    assigneeUserId: 'mod-1',
    priority: 'high',
    assignedAt: '2026-03-07T12:00:00Z',
  });
});

test('createAssignment returns error when insert fails', async () => {
  const db = createFakeExecutor(async (_sql, _params) => null);
  const adapter = new SqlReportAssignmentAdapter(db);

  const result = await adapter.createAssignment({
    reportId: 'report-1',
    assigneeUserId: 'mod-1',
    priority: 'normal',
    reason: 'auto_triage',
    assignedByUserId: null,
  });

  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.code, 'db_conflict');
});

// --- Factory ---

test('createTriageSqlAdapters returns all three adapters', () => {
  const db = createFakeExecutor(async () => null);
  const adapters = createTriageSqlAdapters(db);

  assert.ok(adapters.reportState instanceof SqlReportStateAdapter);
  assert.ok(adapters.moderatorPool instanceof SqlModeratorPoolAdapter);
  assert.ok(adapters.assignments instanceof SqlReportAssignmentAdapter);
});
