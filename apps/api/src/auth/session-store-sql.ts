import { randomBytes, createHash } from 'node:crypto';
import type { SqlExecutor } from '../db/sql-executor.js';
import type { SessionRevocationReason } from './session-store.js';

// -- Row shape returned by SELECT on auth_sessions --
type SessionRow = {
  id: string;
  user_id: string;
  refresh_token_hash: string;
  user_agent: string | null;
  ip_hash: string | null;
  expires_at: string | Date;
  revoked_at: string | Date | null;
  revoked_reason: string | null;
  created_at: string | Date;
};

export type IssueResult = { sessionId: string; refreshToken: string };

export type RotateResult =
  | { ok: true; sessionId: string; refreshToken: string; userId: string }
  | { ok: false; code: 'INVALID_TOKEN' | 'EXPIRED' | 'REFRESH_TOKEN_REUSED' };

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

function toMs(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

const MAX_SESSIONS = 5;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/**
 * SQL-backed auth session store.
 *
 * NOTE: queries reference a `revoked_reason` column on `auth_sessions` that
 * must be added via migration (text, nullable). The column is required to
 * distinguish rotation-revoked tokens from logout/limit/expired ones so that
 * refresh-token-reuse detection works correctly.
 */
export class SqlAuthSessionStore {
  constructor(
    private readonly db: SqlExecutor,
    private readonly maxSessions: number = MAX_SESSIONS,
    private readonly refreshTtlMs: number = REFRESH_TTL_MS
  ) {}

  async issue(
    userId: string,
    userAgent?: string,
    ipHash?: string,
    nowMs: number = Date.now()
  ): Promise<IssueResult> {
    // Revoke oldest active sessions if at or above limit
    await this.revokeOldestIfNeeded(userId, nowMs);

    const refreshToken = randomBytes(32).toString('hex');
    const tokenHash = sha256(refreshToken);
    const expiresAt = toIso(nowMs + this.refreshTtlMs);
    const now = toIso(nowMs);

    const row = await this.db.queryOne<{ id: string }>(
      `INSERT INTO auth_sessions (user_id, refresh_token_hash, user_agent, ip_hash, expires_at, updated_at)
       VALUES ($1::uuid, $2, $3, $4, $5::timestamptz, $6::timestamptz)
       RETURNING id`,
      [userId, tokenHash, userAgent ?? null, ipHash ?? null, expiresAt, now]
    );

    if (!row) {
      throw new Error('session_insert_failed');
    }

    return { sessionId: row.id, refreshToken };
  }

  async rotate(oldRefreshToken: string, nowMs: number = Date.now()): Promise<RotateResult> {
    const oldHash = sha256(oldRefreshToken);

    const session = await this.db.queryOne<SessionRow>(
      `SELECT id, user_id, refresh_token_hash, user_agent, ip_hash,
              expires_at, revoked_at, revoked_reason, created_at
         FROM auth_sessions
        WHERE refresh_token_hash = $1`,
      [oldHash]
    );

    if (!session) {
      return { ok: false, code: 'INVALID_TOKEN' };
    }

    // Expired check (before revocation check -- expired tokens are not reuse)
    if (toMs(session.expires_at) <= nowMs) {
      await this.db.execute(
        `UPDATE auth_sessions
            SET revoked_at = $2::timestamptz, revoked_reason = 'expired', updated_at = $2::timestamptz
          WHERE id = $1::uuid AND revoked_at IS NULL`,
        [session.id, toIso(nowMs)]
      );
      return { ok: false, code: 'EXPIRED' };
    }

    // Already revoked
    if (session.revoked_at !== null) {
      if (session.revoked_reason === 'rotation') {
        // Reuse detected -- revoke ALL sessions for this user
        await this.revokeAllForUser(session.user_id, nowMs, 'security_reuse');
        return { ok: false, code: 'REFRESH_TOKEN_REUSED' };
      }
      return { ok: false, code: 'INVALID_TOKEN' };
    }

    // Happy path: revoke old session with reason 'rotation', issue new one
    await this.db.execute(
      `UPDATE auth_sessions
          SET revoked_at = $2::timestamptz, revoked_reason = 'rotation', updated_at = $2::timestamptz
        WHERE id = $1::uuid`,
      [session.id, toIso(nowMs)]
    );

    const replacement = await this.issue(
      session.user_id,
      session.user_agent ?? undefined,
      session.ip_hash ?? undefined,
      nowMs
    );

    return {
      ok: true,
      sessionId: replacement.sessionId,
      refreshToken: replacement.refreshToken,
      userId: session.user_id
    };
  }

  async revokeByRefreshToken(
    refreshToken: string,
    reason: SessionRevocationReason = 'logout',
    nowMs: number = Date.now()
  ): Promise<void> {
    const tokenHash = sha256(refreshToken);
    await this.db.execute(
      `UPDATE auth_sessions
          SET revoked_at = $2::timestamptz, revoked_reason = $3, updated_at = $2::timestamptz
        WHERE refresh_token_hash = $1
          AND revoked_at IS NULL`,
      [tokenHash, toIso(nowMs), reason]
    );
  }

  async revokeAllForUser(
    userId: string,
    nowMs: number = Date.now(),
    reason: SessionRevocationReason = 'logout'
  ): Promise<void> {
    await this.db.execute(
      `UPDATE auth_sessions
          SET revoked_at = $2::timestamptz, revoked_reason = $3, updated_at = $2::timestamptz
        WHERE user_id = $1::uuid
          AND revoked_at IS NULL`,
      [userId, toIso(nowMs), reason]
    );
  }

  // ---- private helpers ----

  private async revokeOldestIfNeeded(userId: string, nowMs: number): Promise<void> {
    const activeSessions = await this.db.query<{ id: string }>(
      `SELECT id
         FROM auth_sessions
        WHERE user_id = $1::uuid
          AND revoked_at IS NULL
        ORDER BY created_at ASC`,
      [userId]
    );

    const excess = activeSessions.length - (this.maxSessions - 1); // -1 because we are about to insert
    if (excess <= 0) return;

    const idsToRevoke = activeSessions.slice(0, excess).map((r) => r.id);
    const now = toIso(nowMs);

    for (const id of idsToRevoke) {
      await this.db.execute(
        `UPDATE auth_sessions
            SET revoked_at = $2::timestamptz, revoked_reason = 'session_limit', updated_at = $2::timestamptz
          WHERE id = $1::uuid
            AND revoked_at IS NULL`,
        [id, now]
      );
    }
  }
}
