import type { ReportTriageJob } from '@duel-feed/types';

// --- Dependency contracts ---

export type ReportStatus = 'open' | 'in_review' | 'dismissed' | 'action_taken' | 'escalated';

export type ModeratorCandidate = {
  userId: string;
  role: 'MODERATOR' | 'ADMIN';
  activeCaseCount: number;
};

export type AssignmentRecord = {
  assignmentId: string;
  reportId: string;
  assigneeUserId: string;
  priority: 'high' | 'normal' | 'low';
  assignedAt: string;
};

export interface ReportStateAdapter {
  getReportStatus(reportId: string): Promise<ReportStatus | null>;
}

export interface ModeratorPoolAdapter {
  /** Returns active MODERATOR/ADMIN users with their current open|in_review case counts. */
  getAvailableModerators(): Promise<ModeratorCandidate[]>;
}

export interface ReportAssignmentAdapter {
  /** Creates a new assignment record. Returns the assignment or failure. */
  createAssignment(input: {
    reportId: string;
    assigneeUserId: string;
    priority: 'high' | 'normal' | 'low';
    reason: string;
    assignedByUserId: null; // auto-assignment
  }): Promise<{ ok: true; assignment: AssignmentRecord } | { ok: false; code: string }>;
}

// --- Failure codes per PLAN 9.11 ---

export type TriageFailureCode =
  | 'assign_lock_timeout'
  | 'db_conflict'
  | 'assign_no_capacity'
  | 'invalid_report_state'
  | 'assignee_inactive'
  | 'payload_schema_error';

const RETRYABLE_CODES = new Set<TriageFailureCode>(['assign_lock_timeout', 'db_conflict', 'assign_no_capacity']);

const MAX_ACTIVE_CASES = 50;

// --- Handler result ---

export type TriageHandlerResult =
  | { outcome: 'assigned'; reportId: string; assigneeUserId: string; priority: string; latencyMs: number }
  | { outcome: 'noop'; reportId: string; reason: string }
  | { outcome: 'retry'; reportId: string; failureCode: TriageFailureCode; retryable: true }
  | { outcome: 'failed'; reportId: string; failureCode: TriageFailureCode; retryable: false };

export type TriageHandlerDeps = {
  reportState: ReportStateAdapter;
  moderatorPool: ModeratorPoolAdapter;
  assignments: ReportAssignmentAdapter;
};

/**
 * Report triage worker handler.
 *
 * Selects the least-loaded moderator and auto-assigns the report.
 * Follows PLAN 9.11 assignment rules exactly.
 */
export async function handleReportTriage(
  job: ReportTriageJob,
  deps: TriageHandlerDeps
): Promise<TriageHandlerResult> {
  const { reportId, reportType } = job;
  const startedAt = Date.now();

  // 1. Check report is still assignable (open|in_review)
  const status = await deps.reportState.getReportStatus(reportId);

  if (status === null) {
    return { outcome: 'noop', reportId, reason: 'report_not_found' };
  }

  // Terminal states → no-op (don't retry)
  if (status === 'dismissed' || status === 'action_taken' || status === 'escalated') {
    return { outcome: 'noop', reportId, reason: `report_terminal_${status}` };
  }

  // 2. Determine priority per PLAN 9.11 rule 2
  const priority: 'high' | 'normal' | 'low' = reportType === 'copyright' ? 'high' : 'normal';

  // 3. Find least-loaded moderator (PLAN 9.11 rule 1)
  const candidates = await deps.moderatorPool.getAvailableModerators();

  if (candidates.length === 0) {
    return { outcome: 'retry', reportId, failureCode: 'assign_no_capacity', retryable: true };
  }

  // Sort by active case count ascending to find least loaded
  const sorted = [...candidates].sort((a, b) => a.activeCaseCount - b.activeCaseCount);
  const leastLoaded = sorted[0];

  // PLAN 9.11 rule 3: all at or above 50 → no capacity
  if (leastLoaded.activeCaseCount >= MAX_ACTIVE_CASES) {
    return { outcome: 'retry', reportId, failureCode: 'assign_no_capacity', retryable: true };
  }

  // 4. Create assignment (PLAN 9.11 rule 4)
  const assignResult = await deps.assignments.createAssignment({
    reportId,
    assigneeUserId: leastLoaded.userId,
    priority,
    reason: 'auto_triage',
    assignedByUserId: null
  });

  if (!assignResult.ok) {
    // Map DB errors to retryable/non-retryable
    const failureCode = assignResult.code === 'db_conflict' ? 'db_conflict' as const : 'assign_lock_timeout' as const;
    return {
      outcome: RETRYABLE_CODES.has(failureCode) ? 'retry' : 'failed',
      reportId,
      failureCode,
      retryable: RETRYABLE_CODES.has(failureCode)
    } as TriageHandlerResult;
  }

  const latencyMs = Date.now() - startedAt;

  return {
    outcome: 'assigned',
    reportId,
    assigneeUserId: leastLoaded.userId,
    priority,
    latencyMs
  };
}
