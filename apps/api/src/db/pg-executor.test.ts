import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { PgSqlExecutor } from './pg-executor.ts';

describe('PgSqlExecutor', () => {
  it('query returns rows', async () => {
    const mockPool = { query: mock.fn(async () => ({ rows: [{ id: '1' }], rowCount: 1 })) };
    const executor = new PgSqlExecutor(mockPool as any);
    const rows = await executor.query('SELECT 1');
    assert.deepEqual(rows, [{ id: '1' }]);
  });

  it('queryOne returns first row or null', async () => {
    const mockPool = { query: mock.fn(async () => ({ rows: [], rowCount: 0 })) };
    const executor = new PgSqlExecutor(mockPool as any);
    const row = await executor.queryOne('SELECT 1 WHERE false');
    assert.equal(row, null);
  });

  it('execute returns rowCount', async () => {
    const mockPool = { query: mock.fn(async () => ({ rows: [], rowCount: 3 })) };
    const executor = new PgSqlExecutor(mockPool as any);
    const count = await executor.execute('UPDATE x SET y=1');
    assert.equal(count, 3);
  });
});
