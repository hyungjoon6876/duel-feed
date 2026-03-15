import type { SqlExecutor } from '../db/sql-executor.ts';
import type { OperationRecord, OperationStatus } from './operation-store.ts';

// --- DB row shape (snake_case from PostgreSQL) ---

type OperationRow = {
  id: string;
  operation_type: string;
  status: string;
  resource_type: string | null;
  resource_id: string | null;
  requested_by_user_id: string;
  reason: string | null;
  progress: number;
  result: string | Record<string, unknown> | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

function parseJson<T>(value: string | T | null): T | null {
  if (value === null) return null;
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function rowToRecord(row: OperationRow): OperationRecord {
  return {
    id: row.id,
    operationType: row.operation_type as OperationRecord['operationType'],
    status: row.status as OperationStatus,
    progress: row.progress,
    requestedByUserId: row.requested_by_user_id,
    result: parseJson<Record<string, unknown>>(row.result),
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

// --- Input / result types ---

export type CreateOperationInput = {
  operationType: string;
  resourceType?: string;
  resourceId?: string;
  requestedByUserId: string;
  reason?: string;
};

export type UpdateProgressInput = {
  status?: OperationStatus;
  progress?: number;
  result?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
};

export type UpdateProgressResult =
  | { ok: true; record: OperationRecord }
  | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'INVALID_STATE_TRANSITION'; reason: string };

const TERMINAL: ReadonlySet<string> = new Set(['succeeded', 'failed', 'canceled']);

const COLUMNS = `id, operation_type, status, resource_type, resource_id,
                 requested_by_user_id, reason, progress, result,
                 error_code, error_message, created_at, updated_at, completed_at`;

// --- SQL-backed OperationStore ---

export class SqlOperationStore {
  constructor(private readonly db: SqlExecutor) {}

  async create(input: CreateOperationInput): Promise<OperationRecord> {
    const sql = `
      INSERT INTO background_operations
        (operation_type, resource_type, resource_id, requested_by_user_id, reason, status)
      VALUES ($1, $2, $3, $4, $5, 'queued')
      RETURNING ${COLUMNS}
    `;

    const rows = await this.db.query<OperationRow>(sql, [
      input.operationType,
      input.resourceType ?? null,
      input.resourceId ?? null,
      input.requestedByUserId,
      input.reason ?? null,
    ]);

    return rowToRecord(rows[0]!);
  }

  async get(id: string): Promise<OperationRecord | null> {
    const sql = `
      SELECT ${COLUMNS}
      FROM background_operations
      WHERE id = $1
    `;

    const row = await this.db.queryOne<OperationRow>(sql, [id]);
    return row ? rowToRecord(row) : null;
  }

  async updateProgress(id: string, update: UpdateProgressInput): Promise<UpdateProgressResult> {
    // Fetch current state to enforce transition guards
    const current = await this.get(id);
    if (!current) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND', reason: 'operation_not_found' };
    }

    if (TERMINAL.has(current.status)) {
      return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'operation_already_terminal' };
    }

    const nextStatus = update.status ?? current.status;
    const isTerminal = TERMINAL.has(nextStatus);

    const setClauses: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [];
    let idx = 1;

    if (update.status !== undefined) {
      setClauses.push(`status = $${idx}`);
      params.push(update.status);
      idx++;
    }

    if (update.progress !== undefined) {
      setClauses.push(`progress = $${idx}`);
      params.push(update.progress);
      idx++;
    }

    if (update.result !== undefined) {
      setClauses.push(`result = $${idx}::jsonb`);
      params.push(JSON.stringify(update.result));
      idx++;
    }

    if (update.errorCode !== undefined) {
      setClauses.push(`error_code = $${idx}`);
      params.push(update.errorCode);
      idx++;
    }

    if (update.errorMessage !== undefined) {
      setClauses.push(`error_message = $${idx}`);
      params.push(update.errorMessage);
      idx++;
    }

    if (isTerminal) {
      setClauses.push('completed_at = NOW()');
    }

    params.push(id);
    const sql = `
      UPDATE background_operations
      SET ${setClauses.join(', ')}
      WHERE id = $${idx}
      RETURNING ${COLUMNS}
    `;

    const rows = await this.db.query<OperationRow>(sql, params);
    if (rows.length === 0) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND', reason: 'operation_not_found' };
    }

    return { ok: true, record: rowToRecord(rows[0]!) };
  }

  async delete(id: string): Promise<number> {
    const sql = `DELETE FROM background_operations WHERE id = $1`;
    return this.db.execute(sql, [id]);
  }
}
