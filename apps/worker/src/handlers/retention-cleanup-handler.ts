import type { SqlExecutor } from '../adapters/sql-executor.ts';

// --- Dependency contracts ---

export interface RetentionCleanupDeps {
  db: SqlExecutor;
}

// --- Handler result ---

export interface RetentionCleanupResult {
  outcome: 'success' | 'error';
  deletedIdempotencyKeys: number;
  deletedSessions: number;
  deletedOAuthStates: number;
  deletedChangeApprovals: number;
}

// --- SQL statements ---

const DELETE_EXPIRED_IDEMPOTENCY_KEYS = `\
DELETE FROM idempotency_keys WHERE expires_at < NOW()`;

const DELETE_OLD_REVOKED_SESSIONS = `\
DELETE FROM auth_sessions WHERE revoked_at IS NOT NULL AND revoked_at < NOW() - INTERVAL '30 days'`;

const DELETE_EXPIRED_OAUTH_STATES = `\
DELETE FROM oauth_states WHERE expires_at < NOW() - INTERVAL '1 day'`;

const DELETE_EXPIRED_CHANGE_APPROVALS = `\
DELETE FROM admin_change_approvals WHERE expires_at < NOW() - INTERVAL '7 days'`;

/**
 * Retention cleanup handler (FR-18).
 *
 * Deletes expired or stale rows from four housekeeping tables.
 * Designed to run on a recurring schedule (e.g., daily cron job).
 */
export async function handleRetentionCleanup(
  deps: RetentionCleanupDeps
): Promise<RetentionCleanupResult> {
  try {
    const deletedIdempotencyKeys = await deps.db.execute(DELETE_EXPIRED_IDEMPOTENCY_KEYS, []);
    const deletedSessions = await deps.db.execute(DELETE_OLD_REVOKED_SESSIONS, []);
    const deletedOAuthStates = await deps.db.execute(DELETE_EXPIRED_OAUTH_STATES, []);
    const deletedChangeApprovals = await deps.db.execute(DELETE_EXPIRED_CHANGE_APPROVALS, []);

    console.log(
      '[retention-cleanup] completed:',
      `idempotency_keys=${deletedIdempotencyKeys}`,
      `sessions=${deletedSessions}`,
      `oauth_states=${deletedOAuthStates}`,
      `change_approvals=${deletedChangeApprovals}`
    );

    return {
      outcome: 'success',
      deletedIdempotencyKeys,
      deletedSessions,
      deletedOAuthStates,
      deletedChangeApprovals
    };
  } catch (err) {
    console.error('[retention-cleanup] error:', (err as Error).message);
    return {
      outcome: 'error',
      deletedIdempotencyKeys: 0,
      deletedSessions: 0,
      deletedOAuthStates: 0,
      deletedChangeApprovals: 0
    };
  }
}
