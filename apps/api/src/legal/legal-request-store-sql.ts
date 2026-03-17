import type { SqlExecutor } from '../db/sql-executor.ts';
import type { LegalRequestRecord, LegalRequestStatus, LegalRequestType } from './legal-request-store.ts';
import { signCursor, verifyCursor } from '../cursor/signed-cursor.ts';

// --- DB row shape ---

type LegalRequestRow = {
  id: string;
  request_type: string;
  requester: string;
  target_type: string;
  target_id: string | null;
  status: string;
  note: string | null;
  legal_hold: boolean;
  legal_hold_expires_at: string | null;
  handled_by_user_id: string | null;
  due_at: string | null;
  created_at: string;
  updated_at: string;
};

// --- Helpers ---

function rowToRecord(row: LegalRequestRow): LegalRequestRecord {
  return {
    id: row.id,
    requestType: row.request_type as LegalRequestType,
    requester: row.requester,
    targetType: row.target_type,
    targetId: row.target_id,
    status: row.status as LegalRequestStatus,
    note: row.note,
    legalHold: row.legal_hold,
    legalHoldExpiresAt: row.legal_hold_expires_at,
    handledByUserId: row.handled_by_user_id,
    dueAt: row.due_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const COLUMNS = `id, request_type, requester, target_type, target_id, status,
                 note, legal_hold, legal_hold_expires_at, handled_by_user_id,
                 due_at, created_at, updated_at`;

// --- SQL-backed legal request store ---

type ListOpts = {
  status?: LegalRequestStatus;
  limit: number;
  cursor?: string; // created_at ISO string for keyset pagination
};

type CreateInput = {
  requestType: LegalRequestType;
  requester: string;
  targetType: string;
  targetId: string | null;
  note: string | null;
  dueAt: string | null;
  legalHold: boolean;
  legalHoldExpiresAt: string | null;
};

export class SqlLegalRequestStore {
  constructor(
    private readonly db: SqlExecutor,
    private readonly cursorSecret?: string,
  ) {}

  async list(
    opts: ListOpts,
  ): Promise<{ items: LegalRequestRecord[]; nextCursor: string | null }> {
    const params: unknown[] = [];
    const conditions: string[] = [];

    if (opts.status) {
      params.push(opts.status);
      conditions.push(`status = $${params.length}`);
    }

    if (opts.cursor) {
      let createdAt: string;

      if (this.cursorSecret) {
        const verified = verifyCursor(opts.cursor, this.cursorSecret, 'legal.list');
        if (!verified.ok) return { items: [], nextCursor: null };
        createdAt = verified.data.createdAt;
      } else {
        createdAt = opts.cursor;
      }

      params.push(createdAt);
      conditions.push(`created_at < $${params.length}`);
    }

    params.push(opts.limit + 1);

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const sql = `
      SELECT ${COLUMNS}
        FROM legal_requests
       ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length}
    `;

    const rows = await this.db.query<LegalRequestRow>(sql, params);
    const hasMore = rows.length > opts.limit;
    const items = hasMore ? rows.slice(0, opts.limit) : rows;
    const records = items.map(rowToRecord);

    let nextCursor: string | null = null;
    if (hasMore) {
      const last = records[records.length - 1];
      if (this.cursorSecret) {
        nextCursor = signCursor(
          { endpoint: 'legal.list', createdAt: last.createdAt },
          this.cursorSecret,
        );
      } else {
        nextCursor = last.createdAt;
      }
    }

    return { items: records, nextCursor };
  }

  async create(input: CreateInput): Promise<LegalRequestRecord> {
    const row = await this.db.queryOne<LegalRequestRow>(
      `INSERT INTO legal_requests (request_type, requester, target_type, target_id,
                                   note, due_at, legal_hold, legal_hold_expires_at, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'received')
       RETURNING ${COLUMNS}`,
      [
        input.requestType,
        input.requester,
        input.targetType,
        input.targetId,
        input.note,
        input.dueAt,
        input.legalHold,
        input.legalHoldExpiresAt,
      ],
    );

    return rowToRecord(row!);
  }

  async getById(id: string): Promise<LegalRequestRecord | null> {
    const row = await this.db.queryOne<LegalRequestRow>(
      `SELECT ${COLUMNS} FROM legal_requests WHERE id = $1`,
      [id],
    );
    return row ? rowToRecord(row) : null;
  }

  async resolve(
    id: string,
    handledByUserId: string,
    status: 'resolved' | 'rejected',
    note?: string,
  ): Promise<
    | { ok: true; record: LegalRequestRecord }
    | { ok: false; code: 'RESOURCE_NOT_FOUND' }
  > {
    const row = await this.db.queryOne<LegalRequestRow>(
      `UPDATE legal_requests
          SET status = $2,
              handled_by_user_id = $3,
              note = COALESCE($4, note),
              updated_at = NOW()
        WHERE id = $1
      RETURNING ${COLUMNS}`,
      [id, status, handledByUserId, note ?? null],
    );

    if (!row) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    return { ok: true, record: rowToRecord(row) };
  }
}
