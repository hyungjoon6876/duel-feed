import type { SqlExecutor } from '../adapters/sql-executor.ts';

// --- Dependency contracts ---

export interface UserDeleteDeps {
  db: SqlExecutor;
}

export interface UserDeletePayload {
  userId: string;
  requestedByUserId: string;
}

// --- Handler result ---

export interface UserDeleteResult {
  outcome: 'success' | 'blocked_legal_hold' | 'not_found' | 'error';
  userId?: string;
  errorMessage?: string;
}

// --- SQL statements ---

const SELECT_LEGAL_HOLD = `\
SELECT legal_hold, legal_hold_until, status FROM users WHERE id = $1`;

const ANONYMIZE_USER = `\
UPDATE users SET
  email = 'deleted_' || id || '@tombstone.local',
  display_name = 'Deleted User',
  oauth_subject = encode(sha256(oauth_subject::bytea), 'hex'),
  status = 'deleted',
  updated_at = NOW()
WHERE id = $1 AND status != 'deleted'`;

const REVOKE_ALL_SESSIONS = `\
UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`;

/**
 * User delete / PII anonymization handler (FR-14).
 *
 * Anonymizes a user's PII when their account is deleted.
 * Respects legal holds and is idempotent for already-deleted users.
 */
export async function handleUserDelete(
  deps: UserDeleteDeps,
  payload: UserDeletePayload
): Promise<UserDeleteResult> {
  const { userId } = payload;

  try {
    // 1. Check legal hold
    const row = await deps.db.queryOne(SELECT_LEGAL_HOLD, [userId]) as {
      legal_hold: boolean;
      legal_hold_until: string | null;
      status: string;
    } | null;

    if (!row) {
      console.log(`[user-delete] user ${userId} not found`);
      return { outcome: 'not_found', userId };
    }

    // Block if legal_hold is active AND hold_until is in the future
    if (row.legal_hold && row.legal_hold_until && new Date(row.legal_hold_until) > new Date()) {
      console.log(`[user-delete] user ${userId} blocked by legal hold until ${row.legal_hold_until}`);
      return { outcome: 'blocked_legal_hold', userId };
    }

    // 2. Anonymize user record (idempotent: WHERE status != 'deleted')
    const anonymizedCount = await deps.db.execute(ANONYMIZE_USER, [userId]);

    // 3. Revoke all active sessions
    const revokedCount = await deps.db.execute(REVOKE_ALL_SESSIONS, [userId]);

    console.log(
      `[user-delete] completed for user ${userId}:`,
      `anonymized=${anonymizedCount}`,
      `sessions_revoked=${revokedCount}`
    );

    return { outcome: 'success', userId };
  } catch (err) {
    const message = (err as Error).message;
    console.error(`[user-delete] error for user ${userId}:`, message);
    return { outcome: 'error', errorMessage: message };
  }
}
