import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Types ---

export type ReviewDecision =
  | 'escalate'
  | 'dismiss'
  | 'warn'
  | 'restrict'
  | 'ban';

export type ModAction =
  | 'content_removed'
  | 'user_warned'
  | 'user_suspended'
  | 'user_banned'
  | null;

export type ReportReviewRecord = {
  id: string;
  reportId: string;
  reviewerUserId: string;
  fromStatus: string;
  toStatus: string;
  decision: ReviewDecision;
  action: ModAction;
  note: string;
  evidenceUrls: string[];
  createdAt: string;
};

// --- DB row shape ---

type ReviewRow = {
  id: string;
  report_id: string;
  reviewer_user_id: string;
  from_status: string;
  to_status: string;
  decision: string;
  action: string | null;
  note: string;
  evidence_urls: string[] | string;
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

function rowToRecord(row: ReviewRow): ReportReviewRecord {
  return {
    id: row.id,
    reportId: row.report_id,
    reviewerUserId: row.reviewer_user_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    decision: row.decision as ReviewDecision,
    action: (row.action as ModAction) ?? null,
    note: row.note,
    evidenceUrls: parseEvidenceUrls(row.evidence_urls),
    createdAt: row.created_at,
  };
}

const RETURNING_COLS = `id, report_id, reviewer_user_id, from_status, to_status,
                decision, action, note, evidence_urls, created_at`;

// --- SQL-backed report review store ---

export class SqlReportReviewStore {
  constructor(private readonly db: SqlExecutor) {}

  async append(review: {
    reportId: string;
    reviewerUserId: string;
    fromStatus: string;
    toStatus: string;
    decision: ReviewDecision;
    action?: ModAction;
    note: string;
    evidenceUrls?: string[];
  }): Promise<{ ok: true; review: ReportReviewRecord }> {
    const row = await this.db.queryOne<ReviewRow>(
      `INSERT INTO report_reviews
            (report_id, reviewer_user_id, from_status, to_status,
             decision, action, note, evidence_urls)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       RETURNING ${RETURNING_COLS}`,
      [
        review.reportId,
        review.reviewerUserId,
        review.fromStatus,
        review.toStatus,
        review.decision,
        review.action ?? null,
        review.note,
        JSON.stringify(review.evidenceUrls ?? []),
      ],
    );

    return { ok: true, review: rowToRecord(row!) };
  }

  async listByReport(reportId: string): Promise<ReportReviewRecord[]> {
    const rows = await this.db.query<ReviewRow>(
      `SELECT ${RETURNING_COLS}
         FROM report_reviews
        WHERE report_id = $1
        ORDER BY created_at DESC`,
      [reportId],
    );

    return rows.map(rowToRecord);
  }
}
