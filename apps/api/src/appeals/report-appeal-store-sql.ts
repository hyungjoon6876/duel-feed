import type { SqlExecutor } from '../db/sql-executor.ts';
import { signCursor, verifyCursor } from '../cursor/signed-cursor.ts';

// --- Types ---

export type AppealStatus = 'pending' | 'accepted' | 'rejected';

export type ReportAppealRecord = {
  id: string;
  reportId: string;
  appellantUserId: string;
  reason: string;
  evidenceUrls: string[];
  status: AppealStatus;
  reviewedByUserId: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
};

// --- DB row shape ---

type AppealRow = {
  id: string;
  report_id: string;
  appellant_user_id: string;
  reason: string;
  evidence_urls: string[] | string;
  status: string;
  reviewed_by_user_id: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string;
};

// --- Helpers ---

function parseEvidenceUrls(value: string[] | string): string[] {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rowToRecord(row: AppealRow): ReportAppealRecord {
  return {
    id: row.id,
    reportId: row.report_id,
    appellantUserId: row.appellant_user_id,
    reason: row.reason,
    evidenceUrls: parseEvidenceUrls(row.evidence_urls),
    status: row.status as AppealStatus,
    reviewedByUserId: row.reviewed_by_user_id,
    reviewNote: row.review_note,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
  };
}

const RETURNING_COLS = `id, report_id, appellant_user_id, reason, evidence_urls,
                status, reviewed_by_user_id, review_note, reviewed_at, created_at`;

// --- SQL-backed report appeal store ---

export class SqlReportAppealStore {
  constructor(
    private readonly db: SqlExecutor,
    private readonly cursorSecret?: string,
  ) {}

  async submit(input: {
    reportId: string;
    appellantUserId: string;
    reason: string;
    evidenceUrls?: string[];
  }): Promise<{ ok: true; appeal: ReportAppealRecord }> {
    const row = await this.db.queryOne<AppealRow>(
      `INSERT INTO report_appeals
            (report_id, appellant_user_id, reason, evidence_urls, status)
       VALUES ($1, $2, $3, $4::jsonb, 'pending')
       RETURNING ${RETURNING_COLS}`,
      [
        input.reportId,
        input.appellantUserId,
        input.reason,
        JSON.stringify(input.evidenceUrls ?? []),
      ],
    );

    return { ok: true, appeal: rowToRecord(row!) };
  }

  async getByReportAndUser(
    reportId: string,
    userId: string,
  ): Promise<ReportAppealRecord | null> {
    const row = await this.db.queryOne<AppealRow>(
      `SELECT ${RETURNING_COLS}
         FROM report_appeals
        WHERE report_id = $1
          AND appellant_user_id = $2`,
      [reportId, userId],
    );

    return row ? rowToRecord(row) : null;
  }

  async getById(appealId: string): Promise<ReportAppealRecord | null> {
    const row = await this.db.queryOne<AppealRow>(
      `SELECT ${RETURNING_COLS}
         FROM report_appeals
        WHERE id = $1`,
      [appealId],
    );

    return row ? rowToRecord(row) : null;
  }

  async list(opts: {
    status?: AppealStatus;
    limit: number;
    cursor?: string;
  }): Promise<{
    items: ReportAppealRecord[];
    nextCursor: string | null;
  }> {
    const params: unknown[] = [];
    const conditions: string[] = [];

    if (opts.status) {
      params.push(opts.status);
      conditions.push(`status = $${params.length}`);
    }

    if (opts.cursor) {
      let createdAt: string;
      let id: string;

      if (this.cursorSecret) {
        const verified = verifyCursor(opts.cursor, this.cursorSecret, 'appeals.list');
        if (!verified.ok) return { items: [], nextCursor: null };
        createdAt = verified.data.createdAt;
        id = verified.data.id;
      } else {
        const parsed = JSON.parse(opts.cursor) as { createdAt: string; id: string };
        createdAt = parsed.createdAt;
        id = parsed.id;
      }

      params.push(createdAt, id);
      conditions.push(
        `(created_at, id) < ($${params.length - 1}, $${params.length})`,
      );
    }

    params.push(opts.limit + 1);

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const sql = `
      SELECT ${RETURNING_COLS}
        FROM report_appeals
       ${whereClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}
    `;

    const rows = await this.db.query<AppealRow>(sql, params);
    const hasMore = rows.length > opts.limit;
    const items = hasMore ? rows.slice(0, opts.limit) : rows;
    const records = items.map(rowToRecord);

    let nextCursor: string | null = null;
    if (hasMore) {
      const last = records[records.length - 1];
      if (this.cursorSecret) {
        nextCursor = signCursor(
          { endpoint: 'appeals.list', createdAt: last.createdAt, id: last.id },
          this.cursorSecret,
        );
      } else {
        nextCursor = JSON.stringify({ createdAt: last.createdAt, id: last.id });
      }
    }

    return { items: records, nextCursor };
  }

  async updateReview(
    appealId: string,
    review: {
      reviewerUserId: string;
      decision: 'accepted' | 'rejected';
      note: string;
    },
  ): Promise<
    | { ok: true; appeal: ReportAppealRecord }
    | { ok: false; code: 'NOT_FOUND' }
  > {
    const row = await this.db.queryOne<AppealRow>(
      `UPDATE report_appeals
          SET reviewed_by_user_id = $2,
              review_note = $3,
              reviewed_at = NOW(),
              status = $4
        WHERE id = $1
      RETURNING ${RETURNING_COLS}`,
      [appealId, review.reviewerUserId, review.note, review.decision],
    );

    if (!row) {
      return { ok: false, code: 'NOT_FOUND' };
    }

    return { ok: true, appeal: rowToRecord(row) };
  }
}
