import test from 'node:test';
import assert from 'node:assert/strict';
import { PgSqlExecutor, type PgPoolLike } from './pg-executor.ts';

// --- Fake pool that returns a canned result ---

function createFakePool(result: { rows: unknown[]; rowCount: number | null }): PgPoolLike {
  return {
    async query() { return result; },
  };
}

// --- Tests ---

test('queryOne returns first row when rows exist', async () => {
  const pool = createFakePool({ rows: [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }], rowCount: 2 });
  const executor = new PgSqlExecutor(pool);

  const row = await executor.queryOne('SELECT * FROM users WHERE id = $1', [1]);

  assert.deepEqual(row, { id: 1, name: 'Alice' });
});

test('queryOne returns null when no rows', async () => {
  const pool = createFakePool({ rows: [], rowCount: 0 });
  const executor = new PgSqlExecutor(pool);

  const row = await executor.queryOne('SELECT * FROM users WHERE id = $1', [999]);

  assert.equal(row, null);
});

test('execute returns rowCount on update', async () => {
  const pool = createFakePool({ rows: [], rowCount: 3 });
  const executor = new PgSqlExecutor(pool);

  const affected = await executor.execute('UPDATE users SET active = true WHERE org_id = $1', ['org-1']);

  assert.equal(affected, 3);
});

test('execute returns 0 when rowCount is null', async () => {
  const pool = createFakePool({ rows: [], rowCount: null });
  const executor = new PgSqlExecutor(pool);

  const affected = await executor.execute('UPDATE users SET active = false WHERE org_id = $1', ['org-2']);

  assert.equal(affected, 0);
});
