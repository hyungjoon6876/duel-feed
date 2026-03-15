import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SqlAuthSessionStore } from './session-store-sql.js';
import type { SqlExecutor } from '../db/sql-executor.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

type StoredRow = {
  id: string;
  user_id: string;
  refresh_token_hash: string;
  user_agent: string | null;
  ip_hash: string | null;
  expires_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
  created_at: string;
  updated_at: string;
};

let autoId = 0;

/**
 * Creates an in-memory mock SqlExecutor that simulates the auth_sessions table.
 */
function createMockExecutor() {
  const rows = new Map<string, StoredRow>();

  const executor: SqlExecutor = {
    async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      if (sql.includes('SELECT') && sql.includes('FROM auth_sessions') && sql.includes('ORDER BY created_at')) {
        const userId = String(params?.[0]);
        const results = [...rows.values()]
          .filter((r) => r.user_id === userId && r.revoked_at === null)
          .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
          .map((r) => ({ id: r.id }));
        return results as T[];
      }
      return [];
    },

    async queryOne<T>(sql: string, params?: unknown[]): Promise<T | null> {
      if (sql.includes('INSERT INTO auth_sessions')) {
        const id = `session-${++autoId}`;
        const row: StoredRow = {
          id,
          user_id: String(params?.[0]),
          refresh_token_hash: String(params?.[1]),
          user_agent: params?.[2] as string | null,
          ip_hash: params?.[3] as string | null,
          expires_at: String(params?.[4]),
          revoked_at: null,
          revoked_reason: null,
          created_at: String(params?.[5]),
          updated_at: String(params?.[5])
        };
        rows.set(id, row);
        return { id } as T;
      }

      if (sql.includes('SELECT') && sql.includes('FROM auth_sessions') && sql.includes('refresh_token_hash = $1')) {
        const hash = String(params?.[0]);
        const match = [...rows.values()].find((r) => r.refresh_token_hash === hash);
        return (match as T) ?? null;
      }

      return null;
    },

    async execute(sql: string, params?: unknown[]): Promise<number> {
      if (sql.includes('UPDATE auth_sessions') && sql.includes('WHERE id = $1')) {
        const id = String(params?.[0]);
        const row = rows.get(id);
        if (!row) return 0;
        if (sql.includes('AND revoked_at IS NULL') && row.revoked_at !== null) return 0;
        row.revoked_at = String(params?.[1]);
        row.updated_at = String(params?.[1]);
        // Extract reason from SQL or params
        if (params?.[2] !== undefined) {
          row.revoked_reason = String(params[2]);
        } else if (sql.includes("'expired'")) {
          row.revoked_reason = 'expired';
        } else if (sql.includes("'rotation'")) {
          row.revoked_reason = 'rotation';
        } else if (sql.includes("'session_limit'")) {
          row.revoked_reason = 'session_limit';
        }
        return 1;
      }

      if (sql.includes('UPDATE auth_sessions') && sql.includes('WHERE refresh_token_hash = $1')) {
        const hash = String(params?.[0]);
        let affected = 0;
        for (const row of rows.values()) {
          if (row.refresh_token_hash === hash && row.revoked_at === null) {
            row.revoked_at = String(params?.[1]);
            row.revoked_reason = String(params?.[2]);
            row.updated_at = String(params?.[1]);
            affected++;
          }
        }
        return affected;
      }

      if (sql.includes('UPDATE auth_sessions') && sql.includes('WHERE user_id = $1')) {
        const userId = String(params?.[0]);
        let affected = 0;
        for (const row of rows.values()) {
          if (row.user_id === userId && row.revoked_at === null) {
            row.revoked_at = String(params?.[1]);
            row.revoked_reason = String(params?.[2]);
            row.updated_at = String(params?.[1]);
            affected++;
          }
        }
        return affected;
      }

      return 0;
    }
  };

  return { executor, rows };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('issue inserts session and returns sessionId + refreshToken', async () => {
  const { executor, rows } = createMockExecutor();
  const store = new SqlAuthSessionStore(executor);
  const now = Date.parse('2026-03-15T12:00:00.000Z');

  const result = await store.issue('user-1', 'Mozilla/5.0', '127hash', now);

  assert.ok(result.sessionId, 'sessionId is present');
  assert.ok(result.refreshToken, 'refreshToken is present');
  assert.equal(result.refreshToken.length, 64, 'refreshToken is 32 bytes hex');

  const row = rows.get(result.sessionId);
  assert.ok(row, 'row inserted');
  assert.equal(row.user_id, 'user-1');
  assert.equal(row.user_agent, 'Mozilla/5.0');
  assert.equal(row.ip_hash, '127hash');
  assert.equal(row.refresh_token_hash, sha256(result.refreshToken));
  assert.equal(row.revoked_at, null);
});

test('issue revokes oldest session when at max limit', async () => {
  const { executor, rows } = createMockExecutor();
  const store = new SqlAuthSessionStore(executor, 2); // maxSessions = 2

  const s1 = await store.issue('user-1', undefined, undefined, 1000);
  const s2 = await store.issue('user-1', undefined, undefined, 2000);
  const s3 = await store.issue('user-1', undefined, undefined, 3000);

  const r1 = rows.get(s1.sessionId);
  const r2 = rows.get(s2.sessionId);
  const r3 = rows.get(s3.sessionId);

  assert.ok(r1?.revoked_at !== null, 'oldest session revoked');
  assert.equal(r1?.revoked_reason, 'session_limit');
  assert.equal(r2?.revoked_at, null, 'second session still active');
  assert.equal(r3?.revoked_at, null, 'newest session still active');
});

test('rotate with valid token returns new session', async () => {
  const { executor } = createMockExecutor();
  const store = new SqlAuthSessionStore(executor);
  const now = Date.parse('2026-03-15T12:00:00.000Z');

  const initial = await store.issue('user-1', undefined, undefined, now);
  const rotated = await store.rotate(initial.refreshToken, now + 1000);

  assert.equal(rotated.ok, true);
  if (!rotated.ok) return;
  assert.ok(rotated.sessionId);
  assert.ok(rotated.refreshToken);
  assert.equal(rotated.userId, 'user-1');
  assert.notEqual(rotated.refreshToken, initial.refreshToken, 'new token differs from old');
});

test('rotate with unknown token returns INVALID_TOKEN', async () => {
  const { executor } = createMockExecutor();
  const store = new SqlAuthSessionStore(executor);

  const result = await store.rotate('not-a-real-token');
  assert.deepEqual(result, { ok: false, code: 'INVALID_TOKEN' });
});

test('rotate with expired token returns EXPIRED', async () => {
  const { executor } = createMockExecutor();
  const store = new SqlAuthSessionStore(executor);
  const now = Date.parse('2026-03-15T12:00:00.000Z');
  const thirtyOneDaysLater = now + 31 * 24 * 60 * 60 * 1000;

  const initial = await store.issue('user-1', undefined, undefined, now);
  const result = await store.rotate(initial.refreshToken, thirtyOneDaysLater);

  assert.deepEqual(result, { ok: false, code: 'EXPIRED' });
});

test('rotate with revoked token (rotation reason) returns REFRESH_TOKEN_REUSED', async () => {
  const { executor, rows } = createMockExecutor();
  const store = new SqlAuthSessionStore(executor);
  const now = Date.parse('2026-03-15T12:00:00.000Z');

  const initial = await store.issue('user-1', undefined, undefined, now);

  // First rotation succeeds
  const rotated = await store.rotate(initial.refreshToken, now + 1000);
  assert.equal(rotated.ok, true);

  // Replay the OLD token (reuse attack)
  const replayed = await store.rotate(initial.refreshToken, now + 2000);
  assert.deepEqual(replayed, { ok: false, code: 'REFRESH_TOKEN_REUSED' });

  // Verify ALL sessions for this user are now revoked (security measure)
  const activeCount = [...rows.values()].filter(
    (r) => r.user_id === 'user-1' && r.revoked_at === null
  ).length;
  assert.equal(activeCount, 0, 'all sessions revoked after reuse detection');
});

test('rotate with revoked token (non-rotation reason) returns INVALID_TOKEN', async () => {
  const { executor } = createMockExecutor();
  const store = new SqlAuthSessionStore(executor);
  const now = Date.parse('2026-03-15T12:00:00.000Z');

  const initial = await store.issue('user-1', undefined, undefined, now);

  // Revoke via logout (non-rotation reason)
  await store.revokeByRefreshToken(initial.refreshToken, 'logout', now + 1000);

  const result = await store.rotate(initial.refreshToken, now + 2000);
  assert.deepEqual(result, { ok: false, code: 'INVALID_TOKEN' });
});

test('revokeByRefreshToken marks session revoked', async () => {
  const { executor, rows } = createMockExecutor();
  const store = new SqlAuthSessionStore(executor);
  const now = Date.parse('2026-03-15T12:00:00.000Z');

  const initial = await store.issue('user-1', undefined, undefined, now);
  await store.revokeByRefreshToken(initial.refreshToken, 'logout', now + 500);

  const row = rows.get(initial.sessionId);
  assert.ok(row?.revoked_at !== null, 'revoked_at is set');
  assert.equal(row?.revoked_reason, 'logout');
});

test('revokeAllForUser revokes all active sessions', async () => {
  const { executor, rows } = createMockExecutor();
  const store = new SqlAuthSessionStore(executor);
  const now = Date.parse('2026-03-15T12:00:00.000Z');

  await store.issue('user-1', undefined, undefined, now);
  await store.issue('user-1', undefined, undefined, now + 1000);
  await store.issue('user-2', undefined, undefined, now + 2000); // different user

  await store.revokeAllForUser('user-1', now + 3000);

  const user1Active = [...rows.values()].filter(
    (r) => r.user_id === 'user-1' && r.revoked_at === null
  ).length;
  const user2Active = [...rows.values()].filter(
    (r) => r.user_id === 'user-2' && r.revoked_at === null
  ).length;

  assert.equal(user1Active, 0, 'all user-1 sessions revoked');
  assert.equal(user2Active, 1, 'user-2 sessions untouched');
});
