import pg from 'pg';
import type { SqlExecutor } from './sql-executor.ts';

// --- Minimal pool interface for testability ---

export interface PgPoolLike {
  query(text: string, values?: readonly unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
}

// --- PgSqlExecutor ---

export class PgSqlExecutor implements SqlExecutor {
  constructor(private readonly pool: PgPoolLike) {}

  async queryOne(sql: string, params: readonly unknown[]): Promise<unknown> {
    const result = await this.pool.query(sql, params);
    return result.rows[0] ?? null;
  }

  async execute(sql: string, params: readonly unknown[]): Promise<number> {
    const result = await this.pool.query(sql, params);
    return result.rowCount ?? 0;
  }
}

// --- Factory for real pg Pool ---

export function createPgPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl, max: 5 });
}
