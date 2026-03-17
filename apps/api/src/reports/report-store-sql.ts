import type { SqlExecutor } from '../db/sql-executor.ts';
import { signCursor, verifyCursor } from '../cursor/signed-cursor.ts';

// --- Types ---

export type ReportType = 'copyright' | 'harassment' | 'spam' | 'other';
export type ReportStatus = 'open' | 'in_review' | 'dismissed' | 'action_taken' | 'escalated';
export type ReportTargetType = 'character' | 'comment' | 'match';

export type ReportRecord = {
  id: string;
  reporterUserId: string;
  targetType: ReportTargetType;
  targetId: string;
  type: ReportType;
  reason: string;
  status: ReportStatus;
  resolutionNote: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  createdAt: string;
};

// --- DB row shape ---

type ReportRow = {
  id: string;
  reporter_user_id: string;
  target_type: string;
  target_id: string;
  type: string;
  reason: string;
  status: string;
  resolution_note: string | null;
  resolved_by_user_id: string | null;
  resolved_at: string | null;
  created_at: string;
};

// --- Helpers ---

function rowToRecord(row: ReportRow): ReportRecord {
  return {
    id: row.id,
    reporterUserId: row.reporter_user_id,
    targetType: row.target_type as ReportTargetType,
    targetId: row.target_id,
    type: row.type as ReportType,
    reason: row.reason,
    status: row.status as ReportStatus,
    resolutionNote: row.resolution_note,
    resolvedByUserId: row.resolved_by_user_id,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
  };
}

const COLUMNS = `id, reporter_user_id, target_type, target_id, type, reason,
                 status, resolution_note, resolved_by_user_id, resolved_at,
                 created_at`;

// --- SQL-backed report store ---

type CreateInput = {
  reporterUserId: string;
  targetType: ReportTargetType;
  targetId: string;
  type: ReportType;
  reason: string;
};

type ListOpts = {
  status?: ReportStatus;
  targetType?: ReportTargetType;
  type?: ReportType;
  limit: number;
  cursor?: string; // created_at ISO string for keyset pagination
};

export class SqlReportStore {
  constructor(
    private readonly db: SqlExecutor,
    private readonly cursorSecret?: string,
  ) {}

  async create(
    input: CreateInput,
  ): Promise<
    | { ok: true; report: ReportRecord }
    | { ok: false; code: 'DUPLICATE_REPORT' }
  > {
    const rows = await this.db.query<ReportRow>(
      `INSERT INTO reports (reporter_user_id, target_type, target_id, type, reason)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (reporter_user_id, target_type, target_id, type) DO NOTHING
       RETURNING ${COLUMNS}`,
      [
        input.reporterUserId,
        input.targetType,
        input.targetId,
        input.type,
        input.reason,
      ],
    );

    if (rows.length === 0) {
      return { ok: false, code: 'DUPLICATE_REPORT' };
    }

    // Refresh report target aggregate counts
    await this.db.query(
      `SELECT refresh_report_target_counts($1, $2)`,
      [input.targetType, input.targetId],
    );

    return { ok: true, report: rowToRecord(rows[0]) };
  }

  async get(id: string): Promise<ReportRecord | null> {
    const row = await this.db.queryOne<ReportRow>(
      `SELECT ${COLUMNS} FROM reports WHERE id = $1`,
      [id],
    );
    return row ? rowToRecord(row) : null;
  }

  async list(
    opts: ListOpts,
  ): Promise<{ items: ReportRecord[]; nextCursor: string | null }> {
    const params: unknown[] = [];
    const conditions: string[] = [];

    if (opts.status) {
      params.push(opts.status);
      conditions.push(`status = $${params.length}`);
    }

    if (opts.targetType) {
      params.push(opts.targetType);
      conditions.push(`target_type = $${params.length}`);
    }

    if (opts.type) {
      params.push(opts.type);
      conditions.push(`type = $${params.length}`);
    }

    if (opts.cursor) {
      let createdAt: string;

      if (this.cursorSecret) {
        const verified = verifyCursor(opts.cursor, this.cursorSecret, 'reports.list');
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
        FROM reports
       ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length}
    `;

    const rows = await this.db.query<ReportRow>(sql, params);
    const hasMore = rows.length > opts.limit;
    const items = hasMore ? rows.slice(0, opts.limit) : rows;
    const records = items.map(rowToRecord);

    let nextCursor: string | null = null;
    if (hasMore) {
      const last = records[records.length - 1];
      if (this.cursorSecret) {
        nextCursor = signCursor(
          { endpoint: 'reports.list', createdAt: last.createdAt },
          this.cursorSecret,
        );
      } else {
        nextCursor = last.createdAt;
      }
    }

    return { items: records, nextCursor };
  }
}
