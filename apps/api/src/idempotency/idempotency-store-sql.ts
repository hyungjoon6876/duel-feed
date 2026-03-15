import type { SqlExecutor } from '../db/sql-executor.ts';

// --- DB row shape (snake_case from PostgreSQL) ---

type IdempotencyRow = {
  id: string;
  scope: string;
  idempotency_key: string;
  request_hash: string;
  response_status: number;
  response_body: string | unknown;
  resource_id: string | null;
  expires_at: string;
  created_at: string;
};

function parseJson<T>(value: string | T): T {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

// --- Record type (camelCase) ---

export type IdempotencyRecord = {
  id: string;
  scope: string;
  idempotencyKey: string;
  requestHash: string;
  responseStatus: number;
  responseBody: unknown;
  resourceId: string | null;
  expiresAt: string;
  createdAt: string;
};

function rowToRecord(row: IdempotencyRow): IdempotencyRecord {
  return {
    id: row.id,
    scope: row.scope,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    responseStatus: row.response_status,
    responseBody: parseJson(row.response_body),
    resourceId: row.resource_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

// --- Input type ---

export type SaveIdempotencyInput = {
  scope: string;
  key: string;
  requestHash: string;
  responseStatus: number;
  responseBody: unknown;
  resourceId?: string | null;
};

// --- SQL-backed IdempotencyStore ---

export class SqlIdempotencyStore {
  constructor(private readonly db: SqlExecutor) {}

  async check(scope: string, key: string): Promise<IdempotencyRecord | null> {
    const sql = `
      SELECT id, scope, idempotency_key, request_hash,
             response_status, response_body, resource_id,
             expires_at, created_at
      FROM idempotency_keys
      WHERE scope = $1 AND idempotency_key = $2 AND expires_at > NOW()
    `;

    const row = await this.db.queryOne<IdempotencyRow>(sql, [scope, key]);
    return row ? rowToRecord(row) : null;
  }

  async save(input: SaveIdempotencyInput): Promise<IdempotencyRecord> {
    const sql = `
      INSERT INTO idempotency_keys
        (scope, idempotency_key, request_hash, response_status, response_body, resource_id, expires_at)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, NOW() + INTERVAL '24 hours')
      ON CONFLICT (scope, idempotency_key) DO NOTHING
      RETURNING id, scope, idempotency_key, request_hash,
                response_status, response_body, resource_id,
                expires_at, created_at
    `;

    const rows = await this.db.query<IdempotencyRow>(sql, [
      input.scope,
      input.key,
      input.requestHash,
      input.responseStatus,
      JSON.stringify(input.responseBody),
      input.resourceId ?? null,
    ]);

    // INSERT succeeded — return the new record
    if (rows.length > 0) {
      return rowToRecord(rows[0]!);
    }

    // ON CONFLICT DO NOTHING — key already exists, fetch the existing record
    const existing = await this.check(input.scope, input.key);
    return existing!;
  }
}
