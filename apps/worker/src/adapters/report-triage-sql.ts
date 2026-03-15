import type { SqlExecutor } from './sql-executor.ts';
import type {
  ReportStateAdapter,
  ModeratorPoolAdapter,
  ReportAssignmentAdapter,
  ModeratorCandidate,
  AssignmentRecord,
  ReportStatus,
} from '../handlers/report-triage-handler.ts';

// --- SqlReportStateAdapter ---

export class SqlReportStateAdapter implements ReportStateAdapter {
  constructor(private readonly db: SqlExecutor) {}

  async getReportStatus(reportId: string): Promise<ReportStatus | null> {
    const row = (await this.db.queryOne(
      'SELECT status FROM reports WHERE id = $1',
      [reportId],
    )) as { status: string } | null;

    return row ? (row.status as ReportStatus) : null;
  }
}

// --- SqlModeratorPoolAdapter ---

export class SqlModeratorPoolAdapter implements ModeratorPoolAdapter {
  constructor(private readonly db: SqlExecutor) {}

  async getAvailableModerators(): Promise<ModeratorCandidate[]> {
    const row = (await this.db.queryOne(
      `SELECT COALESCE(json_agg(t), '[]'::json) AS candidates FROM (
         SELECT u.id AS "userId", u.role,
                COUNT(ra.id) FILTER (
                  WHERE ra.unassigned_at IS NULL
                    AND EXISTS (SELECT 1 FROM reports r WHERE r.id = ra.report_id AND r.status IN ('open','in_review'))
                )::int AS "activeCaseCount"
           FROM users u
           LEFT JOIN report_assignments ra ON ra.assignee_user_id = u.id AND ra.unassigned_at IS NULL
          WHERE u.role IN ('MODERATOR','ADMIN')
            AND u.status = 'active'
          GROUP BY u.id, u.role
       ) t`,
      [],
    )) as { candidates: ModeratorCandidate[] } | null;

    return row?.candidates ?? [];
  }
}

// --- SqlReportAssignmentAdapter ---

export class SqlReportAssignmentAdapter implements ReportAssignmentAdapter {
  constructor(private readonly db: SqlExecutor) {}

  async createAssignment(input: {
    reportId: string;
    assigneeUserId: string;
    priority: 'high' | 'normal' | 'low';
    reason: string;
    assignedByUserId: null;
  }): Promise<{ ok: true; assignment: AssignmentRecord } | { ok: false; code: string }> {
    const row = (await this.db.queryOne(
      `INSERT INTO report_assignments (report_id, assignee_user_id, assigned_by_user_id, queue_priority, reason)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, created_at`,
      [input.reportId, input.assigneeUserId, input.assignedByUserId, input.priority, input.reason],
    )) as { id: string; created_at: string } | null;

    if (!row) {
      return { ok: false, code: 'db_conflict' };
    }

    return {
      ok: true,
      assignment: {
        assignmentId: row.id,
        reportId: input.reportId,
        assigneeUserId: input.assigneeUserId,
        priority: input.priority,
        assignedAt: row.created_at,
      },
    };
  }
}

// --- Factory ---

export function createTriageSqlAdapters(db: SqlExecutor): {
  reportState: ReportStateAdapter;
  moderatorPool: ModeratorPoolAdapter;
  assignments: ReportAssignmentAdapter;
} {
  return {
    reportState: new SqlReportStateAdapter(db),
    moderatorPool: new SqlModeratorPoolAdapter(db),
    assignments: new SqlReportAssignmentAdapter(db),
  };
}
