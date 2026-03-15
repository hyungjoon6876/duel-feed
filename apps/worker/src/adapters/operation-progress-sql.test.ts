import test from 'node:test';
import assert from 'node:assert/strict';
import type { SqlExecutor } from './sql-executor.ts';
import { SqlOperationProgressAdapter } from './operation-progress-sql.ts';

function createRecordingDb() {
  const calls: Array<{ sql: string; params: readonly unknown[] }> = [];

  const db: SqlExecutor = {
    async queryOne() {
      return null;
    },
    async execute(sql, params = []) {
      calls.push({ sql, params });
      return 1;
    }
  };

  return { db, calls };
}

test('running update writes non-terminal transition SQL', async () => {
  const { db, calls } = createRecordingDb();
  const adapter = new SqlOperationProgressAdapter(db);

  await adapter.report('op-1', { status: 'running', progress: 40 });

  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /status = 'running'/);
  assert.deepEqual(calls[0]!.params, [40, 'op-1']);
});

test('succeeded update writes terminal success SQL', async () => {
  const { db, calls } = createRecordingDb();
  const adapter = new SqlOperationProgressAdapter(db);

  await adapter.report('op-2', { status: 'succeeded', progress: 100, result: { winner: 'left' } });

  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /status = 'succeeded'/);
  assert.deepEqual(calls[0]!.params, [JSON.stringify({ winner: 'left' }), 'op-2']);
});

test('failed update writes terminal failure SQL', async () => {
  const { db, calls } = createRecordingDb();
  const adapter = new SqlOperationProgressAdapter(db);

  await adapter.report('op-3', {
    status: 'failed',
    progress: 100,
    errorCode: 'provider_timeout',
    errorMessage: 'provider timed out'
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /status = 'failed'/);
  assert.deepEqual(calls[0]!.params, ['provider_timeout', 'provider timed out', 'op-3']);
});
