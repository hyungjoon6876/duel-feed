import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpGoogleOAuthClient } from './auth/google-oauth-client.js';
import type { OAuthStateSqlExecutor } from './auth/oauth-state-db-adapter.js';
import type { UserStoreSqlExecutor } from './auth/user-store-db-adapter.js';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = process.env.CURSOR_SIGNING_SECRET ?? 'c'.repeat(32);
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? 'integration-google-client';
process.env.GOOGLE_CALLBACK_URL =
  process.env.GOOGLE_CALLBACK_URL ?? 'https://duel-api.example.com/api/v1/auth/google/callback';
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://integration';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://integration';
process.env.QUEUE_PREFIX = process.env.QUEUE_PREFIX ?? 'duel';
process.env.QUEUE_ENV_SUFFIX = process.env.QUEUE_ENV_SUFFIX ?? 'dev';
process.env.AI_API_KEY = process.env.AI_API_KEY ?? 'integration-ai-key';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'x'.repeat(32);
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'y'.repeat(32);
process.env.OAUTH_STATE_TTL_MS = '5000';
process.env.OAUTH_STATE_STORE_BACKEND = 'db';
process.env.OAUTH_STATE_ALLOW_IN_MEMORY_FALLBACK = '0';
process.env.USER_STORE_BACKEND = 'db';
process.env.USER_STORE_ALLOW_IN_MEMORY_FALLBACK = '0';

type SharedSqlExecutor = OAuthStateSqlExecutor & UserStoreSqlExecutor;
type AuthExecutorGlobals = typeof globalThis & {
  __DUEL_SQL_EXECUTOR?: SharedSqlExecutor;
  __DUEL_OAUTH_SQL_EXECUTOR?: OAuthStateSqlExecutor;
  __DUEL_USER_SQL_EXECUTOR?: UserStoreSqlExecutor;
};

type OAuthStateRow = {
  stateHash: string;
  pkceVerifierHash: string;
  redirectUri: string;
  expiresAt: string;
  consumedAt: string | null;
};

type UserRow = {
  id: string;
  oauthSubject: string;
  email: string;
  displayName: string;
  role: string;
  status: string;
  isPrivacyOfficer: boolean;
};

function makeIdToken(payload: Record<string, unknown>) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${encodedPayload}.integration-signature`;
}

function clearSqlExecutorGlobals() {
  delete (globalThis as AuthExecutorGlobals).__DUEL_SQL_EXECUTOR;
  delete (globalThis as AuthExecutorGlobals).__DUEL_OAUTH_SQL_EXECUTOR;
  delete (globalThis as AuthExecutorGlobals).__DUEL_USER_SQL_EXECUTOR;
}

function getSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }

  const joined = response.headers.get('set-cookie');
  return joined ? [joined] : [];
}

afterEach(() => {
  clearSqlExecutorGlobals();
});

test('auth flow can mix dedicated oauth executor with shared user executor fallback', async () => {
  const oauthRows = new Map<string, OAuthStateRow>();
  const userRows = new Map<string, UserRow>();
  let sharedOauthCalls = 0;
  let sharedUserCalls = 0;

  const sharedSqlExecutor: SharedSqlExecutor = {
    execute(sql, params) {
      if (sql.includes('oauth_states')) {
        sharedOauthCalls += 1;
        throw new Error('shared_oauth_executor_should_not_be_used');
      }

      if (sql.includes('insert into users')) {
        sharedUserCalls += 1;
        const row: UserRow = {
          id: String(params[0]),
          oauthSubject: String(params[1]),
          email: String(params[2]),
          displayName: String(params[3]),
          role: String(params[4]),
          status: String(params[5]),
          isPrivacyOfficer: Boolean(params[6])
        };
        userRows.set(row.id, row);
        return 1;
      }

      if (sql.includes('update users')) {
        sharedUserCalls += 1;
        const row = userRows.get(String(params[0]));
        if (!row) {
          return 0;
        }
        row.oauthSubject = String(params[1]);
        row.email = String(params[2]);
        row.displayName = String(params[3]);
        row.role = String(params[4]);
        row.status = String(params[5]);
        row.isPrivacyOfficer = Boolean(params[6]);
        return 1;
      }

      return 0;
    },
    queryOne(sql, params) {
      if (sql.includes('from oauth_states')) {
        sharedOauthCalls += 1;
        throw new Error('shared_oauth_executor_should_not_be_used');
      }

      if (!sql.includes('from users')) {
        return undefined;
      }

      sharedUserCalls += 1;
      if (sql.includes("where oauth_provider = 'google'")) {
        const subject = String(params[0]);
        return [...userRows.values()].find((row) => row.oauthSubject === subject);
      }

      if (sql.includes('lower(email) = lower($1)')) {
        const email = String(params[0]).toLowerCase();
        return [...userRows.values()].find((row) => row.email.toLowerCase() === email);
      }

      if (sql.includes('where id = $1')) {
        return userRows.get(String(params[0]));
      }

      return undefined;
    }
  };

  const dedicatedOauthExecutor: OAuthStateSqlExecutor = {
    execute(sql, params) {
      if (sql.includes('insert into oauth_states')) {
        oauthRows.set(String(params[1]), {
          stateHash: String(params[1]),
          pkceVerifierHash: String(params[2]),
          redirectUri: String(params[3]),
          expiresAt: String(params[4]),
          consumedAt: null
        });
        return 1;
      }

      if (sql.includes('update oauth_states')) {
        const row = oauthRows.get(String(params[0]));
        if (!row || row.consumedAt !== null) {
          return 0;
        }
        if (row.pkceVerifierHash !== String(params[2]) || row.redirectUri !== String(params[3])) {
          return 0;
        }
        if (Date.parse(row.expiresAt) < Date.parse(String(params[1]))) {
          return 0;
        }
        row.consumedAt = String(params[1]);
        return 1;
      }

      return 0;
    },
    queryOne(sql, params) {
      if (!sql.includes('from oauth_states')) {
        return undefined;
      }

      const row = oauthRows.get(String(params[0]));
      if (!row || row.redirectUri !== String(params[1])) {
        return undefined;
      }

      return {
        state_hash: row.stateHash,
        pkce_verifier_hash: row.pkceVerifierHash,
        redirect_uri: row.redirectUri,
        expires_at: row.expiresAt,
        consumed_at: row.consumedAt
      };
    }
  };

  (globalThis as AuthExecutorGlobals).__DUEL_SQL_EXECUTOR = sharedSqlExecutor;
  (globalThis as AuthExecutorGlobals).__DUEL_OAUTH_SQL_EXECUTOR = dedicatedOauthExecutor;

  const googleFetchMock: typeof fetch = async (input) => {
    const requestUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (requestUrl === 'https://oauth2.googleapis.com/token') {
      return new Response(
        JSON.stringify({
          id_token: makeIdToken({
            iss: 'https://accounts.google.com',
            aud: 'integration-google-client',
            sub: 'mixed-executor-google-subject-1'
          }),
          access_token: 'mixed-executor-google-access-token'
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (requestUrl === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return new Response(
        JSON.stringify({
          sub: 'mixed-executor-google-subject-1',
          email: 'mixed-executor-user@example.com',
          name: 'Mixed Executor User'
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    throw new Error(`Unexpected Google fetch URL in test: ${requestUrl}`);
  };

  const { createApiServer } = await import(`./main.js?mixed-executors=${Date.now()}`);
  const server = createApiServer({
    googleOAuthClient: new HttpGoogleOAuthClient({
      clientId: 'integration-google-client',
      redirectUri: 'https://duel-api.example.com/api/v1/auth/google/callback',
      fetchImpl: googleFetchMock
    })
  });

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind integration server');
    }

    const baseUrl = `http://127.0.0.1:${address.port}`;
    const startResponse = await fetch(`${baseUrl}/api/v1/auth/google/start`, { redirect: 'manual' });
    assert.equal(startResponse.status, 302);

    const redirectLocation = startResponse.headers.get('location');
    assert.ok(redirectLocation);
    const redirectUrl = new URL(redirectLocation);
    const state = redirectUrl.searchParams.get('state');
    assert.ok(state);

    const pkceCookie = getSetCookies(startResponse)[0]?.split(';')[0];
    assert.ok(pkceCookie);
    assert.equal(sharedOauthCalls, 0);
    assert.equal(oauthRows.size, 1);

    const callbackResponse = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?code=test-auth-code&state=${encodeURIComponent(state)}`,
      {
        redirect: 'manual',
        headers: { cookie: pkceCookie }
      }
    );

    assert.equal(callbackResponse.status, 302);
    assert.equal(callbackResponse.headers.get('location'), '/');
    assert.equal(sharedOauthCalls, 0);
    assert.ok(sharedUserCalls > 0);
    assert.equal(userRows.size, 1);

    const persistedUser = [...userRows.values()][0];
    assert.equal(persistedUser?.oauthSubject, 'mixed-executor-google-subject-1');
    assert.equal(persistedUser?.email, 'mixed-executor-user@example.com');

    const persistedOauthState = [...oauthRows.values()][0];
    assert.ok(persistedOauthState?.consumedAt);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error?: Error | null) => (error ? reject(error) : resolve()))
    );
  }
});
