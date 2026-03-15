import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Types ---

export type QueuePriority = 'low' | 'normal' | 'high' | 'urgent';

export type ReportAssignmentRecord = {
  id: string;
  reportId: string;
  assigneeUserId: string;
  assignedByUserId: string | null;
  queuePriority: QueuePriority;
  reason: string;
  unassignedAt: string | null;
  createdAt: string;
};

// --- DB row shape ---

type AssignmentRow = {
  id: string;
  report_id: string;
  assignee_user_id: string;
  assigned_by_user_id: string | null;
  queue_priority: string;
  reason: string;
  unassigned_at: string | null;
  created_at: string;
};

type CountRow = {
  count: string;
};

// --- Helpers ---

function rowToRecord(row: AssignmentRow): ReportAssignmentRecord {
  return {
    id: row.id,
    reportId: row.report_id,
    assigneeUserId: row.assignee_user_id,
    assignedByUserId: row.assigned_by_user_id,
    queuePriority: row.queue_priority as QueuePriority,
    reason: row.reason,
    unassignedAt: row.unassigned_at,
    createdAt: row.created_at,
  };
}

const RETURNING_COLS = `id, report_id, assignee_user_id, assigned_by_user_id,
                queue_priority, reason, unassigned_at, created_at`;

// --- SQL-backed report assignment store ---

export class SqlReportAssignmentStore {
  constructor(private readonly db: SqlExecutor) {}

  async assign(input: {
    reportId: string;
    assigneeUserId: string;
    assignedByUserId?: string;
    priority: QueuePriority;
    reason: string;
  }): Promise<
    | { ok: true; assignment: ReportAssignmentRecord }
    | { ok: false; code: 'ALREADY_ASSIGNED' }
  > {
    try {
      const row = await this.db.queryOne<AssignmentRow>(
        `INSERT INTO report_assignments
              (report_id, assignee_user_id, assigned_by_user_id, queue_priority, reason)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${RETURNING_COLS}`,
        [
          input.reportId,
          input.assigneeUserId,
          input.assignedByUserId ?? null,
          input.priority,
          input.reason,
        ],
      );

      return { ok: true, assignment: rowToRecord(row!) };
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        err.message.includes('unique') &&
        err.message.includes('uq_report_assignments_active')
      ) {
        return { ok: false, code: 'ALREADY_ASSIGNED' };
      }
      throw err;
    }
  }

  async getActiveByReport(
    reportId: string,
  ): Promise<ReportAssignmentRecord | null> {
    const row = await this.db.queryOne<AssignmentRow>(
      `SELECT ${RETURNING_COLS}
         FROM report_assignments
        WHERE report_id = $1
          AND unassigned_at IS NULL`,
      [reportId],
    );

    return row ? rowToRecord(row) : null;
  }

  async countActiveByAssignee(userId: string): Promise<number> {
    const row = await this.db.queryOne<CountRow>(
      `SELECT COUNT(*) AS count
         FROM report_assignments
        WHERE assignee_user_id = $1
          AND unassigned_at IS NULL`,
      [userId],
    );

    return Number(row?.count ?? 0);
  }

  async unassign(
    reportId: string,
  ): Promise<
    | { ok: true; assignment: ReportAssignmentRecord }
    | { ok: false; code: 'NOT_FOUND' }
  > {
    const row = await this.db.queryOne<AssignmentRow>(
      `UPDATE report_assignments
          SET unassigned_at = NOW()
        WHERE report_id = $1
          AND unassigned_at IS NULL
      RETURNING ${RETURNING_COLS}`,
      [reportId],
    );

    if (!row) {
      return { ok: false, code: 'NOT_FOUND' };
    }

    return { ok: true, assignment: rowToRecord(row) };
  }
}
