export type ReportAppealSqlExecutor = {
  execute(sql: string, params: readonly unknown[]): number;
  query(sql: string, params: readonly unknown[]): unknown[];
};

export type ReportAppealReviewSqlExecutor = {
  execute(sql: string, params: readonly unknown[]): number;
  query(sql: string, params: readonly unknown[]): unknown[];
};

export type PersistedReportAppealInput = {
  id: string;
  reportId: string;
  appellantUserId: string;
  reason: string;
  evidenceUrls: string[];
  status: 'submitted' | 'accepted' | 'rejected';
  reviewedByUserId: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
};

export type PersistedReportAppealRow = {
  id: string;
  report_id: string;
  appellant_user_id: string;
  reason: string;
  evidence_urls: string[] | string;
  status: 'submitted' | 'accepted' | 'rejected';
  reviewed_by_user_id: string | null;
  review_note: string | null;
  reviewed_at: string | Date | null;
  created_at: string | Date;
};

export type ReportAppealReviewRecord = {
  id: string;
  appealId: string;
  reportId: string;
  reviewerUserId: string;
  decision: 'accepted' | 'rejected';
  action: 'restore' | 'warn_user' | 'suspend_user' | 'archive' | 'none';
  note: string;
  evidenceUrls: string[];
  createdAt: string;
};

function hasExecutor<T extends { query(sql: string, params: readonly unknown[]): unknown[] }>(
  executor: T | Partial<T> | undefined
): executor is T {
  return !!executor && typeof executor.query === 'function';
}

function hasWritableExecutor<T extends { execute(sql: string, params: readonly unknown[]): number; query(sql: string, params: readonly unknown[]): unknown[] }>(
  executor: T | Partial<T> | undefined
): executor is T {
  return !!executor && typeof executor.execute === 'function' && typeof executor.query === 'function';
}

function normalizeEvidenceUrls(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === 'string');
  }

  if (typeof value !== 'string') {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

export function persistReportAppealSubmission(
  executor: ReportAppealSqlExecutor | Partial<ReportAppealSqlExecutor> | undefined,
  appeal: PersistedReportAppealInput
) {
  if (!hasWritableExecutor(executor)) {
    return;
  }

  const inserted = executor.execute(
    `insert into report_appeals (
      id,
      report_id,
      appellant_user_id,
      reason,
      evidence_urls,
      status,
      reviewed_by_user_id,
      review_note,
      reviewed_at,
      created_at
    ) values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::timestamptz, $10::timestamptz)`,
    [
      appeal.id,
      appeal.reportId,
      appeal.appellantUserId,
      appeal.reason,
      JSON.stringify(appeal.evidenceUrls),
      appeal.status,
      appeal.reviewedByUserId,
      appeal.reviewNote,
      appeal.reviewedAt,
      appeal.createdAt
    ]
  );

  if (inserted !== 1) {
    throw new Error('report_appeal_db_write_failed');
  }
}

export function persistReportAppealReviewDecision(
  executor: ReportAppealSqlExecutor | Partial<ReportAppealSqlExecutor> | undefined,
  params: {
    appealId: string;
    status: 'accepted' | 'rejected';
    reviewedByUserId: string;
    reviewNote: string;
    reviewedAt: string;
  }
) {
  if (!hasWritableExecutor(executor)) {
    return;
  }

  const updated = executor.execute(
    `update report_appeals
        set status = $2,
            reviewed_by_user_id = $3,
            review_note = $4,
            reviewed_at = $5::timestamptz
      where id = $1
        and status = 'submitted'`,
    [params.appealId, params.status, params.reviewedByUserId, params.reviewNote, params.reviewedAt]
  );

  if (updated !== 1) {
    throw new Error('report_appeal_db_update_failed');
  }
}

export function rollbackPersistedReportAppealReviewDecision(
  executor: ReportAppealSqlExecutor | Partial<ReportAppealSqlExecutor> | undefined,
  appealId: string
) {
  if (!hasWritableExecutor(executor)) {
    return;
  }

  const rolledBack = executor.execute(
    `update report_appeals
        set status = 'submitted',
            reviewed_by_user_id = null,
            review_note = null,
            reviewed_at = null
      where id = $1`,
    [appealId]
  );

  if (rolledBack !== 1) {
    throw new Error('report_appeal_db_rollback_failed');
  }
}

function mapPersistedReportAppealRow(row: PersistedReportAppealRow) {
  return {
    id: row.id,
    reportId: row.report_id,
    appellantUserId: row.appellant_user_id,
    reason: row.reason,
    evidenceUrls: normalizeEvidenceUrls(row.evidence_urls),
    status: row.status,
    reviewedByUserId: row.reviewed_by_user_id,
    reviewNote: row.review_note,
    reviewedAt: row.reviewed_at instanceof Date ? row.reviewed_at.toISOString() : row.reviewed_at,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  };
}

export function listPersistedReportAppeals(
  executor: ReportAppealSqlExecutor | Partial<ReportAppealSqlExecutor> | undefined
) {
  if (!hasExecutor(executor)) {
    return [];
  }

  const rows = executor.query(
    `select
        id,
        report_id,
        appellant_user_id,
        reason,
        evidence_urls,
        status,
        reviewed_by_user_id,
        review_note,
        reviewed_at,
        created_at
       from report_appeals
      order by created_at desc, id desc`,
    []
  ) as PersistedReportAppealRow[];

  return rows.map(mapPersistedReportAppealRow);
}

export function getPersistedReportAppealById(
  executor: ReportAppealSqlExecutor | Partial<ReportAppealSqlExecutor> | undefined,
  appealId: string
) {
  if (!hasExecutor(executor)) {
    return null;
  }

  const rows = executor.query(
    `select
        id,
        report_id,
        appellant_user_id,
        reason,
        evidence_urls,
        status,
        reviewed_by_user_id,
        review_note,
        reviewed_at,
        created_at
       from report_appeals
      where id = $1
      limit 1`,
    [appealId]
  ) as PersistedReportAppealRow[];

  const row = rows[0];
  return row ? mapPersistedReportAppealRow(row) : null;
}

export function getPersistedReportAppealForAppellant(
  executor: ReportAppealSqlExecutor | Partial<ReportAppealSqlExecutor> | undefined,
  reportId: string,
  appellantUserId: string
) {
  if (!hasExecutor(executor)) {
    return null;
  }

  const rows = executor.query(
    `select
        id,
        report_id,
        appellant_user_id,
        reason,
        evidence_urls,
        status,
        reviewed_by_user_id,
        review_note,
        reviewed_at,
        created_at
       from report_appeals
      where report_id = $1
        and appellant_user_id = $2
      order by created_at desc, id desc
      limit 1`,
    [reportId, appellantUserId]
  ) as PersistedReportAppealRow[];

  const row = rows[0];
  return row ? mapPersistedReportAppealRow(row) : null;
}

export function persistReportAppealReview(
  executor: ReportAppealReviewSqlExecutor | Partial<ReportAppealReviewSqlExecutor> | undefined,
  inMemoryReviews: ReportAppealReviewRecord[],
  review: ReportAppealReviewRecord
) {
  if (hasWritableExecutor(executor)) {
    const inserted = executor.execute(
      `insert into report_appeal_reviews (
        id,
        appeal_id,
        report_id,
        reviewer_user_id,
        decision,
        action,
        note,
        evidence_urls,
        created_at
      ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz)`,
      [
        review.id,
        review.appealId,
        review.reportId,
        review.reviewerUserId,
        review.decision,
        review.action,
        review.note,
        JSON.stringify(review.evidenceUrls),
        review.createdAt
      ]
    );

    if (inserted !== 1) {
      throw new Error('report_appeal_review_db_write_failed');
    }
  }

  inMemoryReviews.push({
    ...review,
    evidenceUrls: [...review.evidenceUrls]
  });
}

export function listReportAppealReviews(
  executor: ReportAppealReviewSqlExecutor | Partial<ReportAppealReviewSqlExecutor> | undefined,
  inMemoryReviews: ReportAppealReviewRecord[],
  appealId: string
): ReportAppealReviewRecord[] {
  if (!hasExecutor(executor)) {
    return inMemoryReviews
      .filter((review) => review.appealId === appealId)
      .sort((left, right) => {
        const createdAtOrder = right.createdAt.localeCompare(left.createdAt);
        if (createdAtOrder !== 0) {
          return createdAtOrder;
        }

        return right.id.localeCompare(left.id);
      });
  }

  const rows = executor.query(
    `select
        id,
        appeal_id,
        report_id,
        reviewer_user_id,
        decision,
        action,
        note,
        evidence_urls,
        created_at
       from report_appeal_reviews
      where appeal_id = $1
      order by created_at desc, id desc`,
    [appealId]
  ) as Array<{
    id: string;
    appeal_id: string;
    report_id: string;
    reviewer_user_id: string;
    decision: ReportAppealReviewRecord['decision'];
    action: ReportAppealReviewRecord['action'];
    note: string;
    evidence_urls: string[] | string;
    created_at: string | Date;
  }>;

  return rows.map((row) => ({
    id: row.id,
    appealId: row.appeal_id,
    reportId: row.report_id,
    reviewerUserId: row.reviewer_user_id,
    decision: row.decision,
    action: row.action,
    note: row.note,
    evidenceUrls: normalizeEvidenceUrls(row.evidence_urls),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  }));
}
