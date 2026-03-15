import { after, beforeEach, test } from 'node:test';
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

type OAuthStateRow = {
  id: string;
  stateHash: string;
  pkceVerifierHash: string;
  redirectUri: string;
  expiresAt: string;
  consumedAt: string | null;
};

type UserRow = {
  id: string;
  email: string;
  display_name: string;
  oauth_subject: string;
  role: string;
  status: string;
  is_privacy_officer: boolean;
};

function makeIdToken(payload: Record<string, unknown>) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${encodedPayload}.integration-signature`;
}

type MockGoogleResponse = { status: number; body: Record<string, unknown> };

const googleMock = {
  token: {} as MockGoogleResponse,
  userInfo: {} as MockGoogleResponse,
  tokenCalls: 0,
  userInfoCalls: 0
};

function resetGoogleMock() {
  googleMock.token = {
    status: 200,
    body: {
      id_token: makeIdToken({
        iss: 'https://accounts.google.com',
        aud: 'integration-google-client',
        sub: 'dedicated-google-subject-1'
      }),
      access_token: 'dedicated-integration-google-access-token'
    }
  };
  googleMock.userInfo = {
    status: 200,
    body: {
      sub: 'dedicated-google-subject-1',
      email: 'dedicated-oauth-user@example.com',
      name: 'Dedicated OAuth User'
    }
  };
  googleMock.tokenCalls = 0;
  googleMock.userInfoCalls = 0;
}

resetGoogleMock();

const oauthRows = new Map<string, OAuthStateRow>();
const userRows = new Map<string, UserRow>();
let sharedExecutorCalls = 0;

const brokenSharedSqlExecutor: SharedSqlExecutor = {
  execute() {
    sharedExecutorCalls += 1;
    throw new Error('shared_executor_should_not_be_used');
  },
  queryOne() {
    sharedExecutorCalls += 1;
    throw new Error('shared_executor_should_not_be_used');
  }
};

const oauthSqlExecutor: OAuthStateSqlExecutor = {
  execute(sql, params) {
    if (sql.includes('insert into oauth_states')) {
      const stateHash = String(params[1]);
      oauthRows.set(stateHash, {
        id: String(params[0]),
        stateHash,
        pkceVerifierHash: String(params[2]),
        redirectUri: String(params[3]),
        expiresAt: String(params[4]),
        consumedAt: null
      });
      return 1;
    }

    if (sql.includes('update oauth_states')) {
      const stateHash = String(params[0]);
      const consumedAt = String(params[1]);
      const pkceVerifierHash = String(params[2]);
      const redirectUri = String(params[3]);
      const row = oauthRows.get(stateHash);
      if (!row || row.consumedAt !== null) {
        return 0;
      }
      if (row.pkceVerifierHash !== pkceVerifierHash || row.redirectUri !== redirectUri) {
        return 0;
      }
      if (Date.parse(row.expiresAt) < Date.parse(consumedAt)) {
        return 0;
      }
      row.consumedAt = consumedAt;
      return 1;
    }

    return 0;
  },
  queryOne(sql, params) {
    if (!sql.includes('from oauth_states')) {
      return undefined;
    }

    const stateHash = String(params[0]);
    const redirectUri = String(params[1]);
    const row = oauthRows.get(stateHash);
    if (!row || row.redirectUri !== redirectUri) {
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

const userSqlExecutor: UserStoreSqlExecutor = {
  execute(sql, params) {
    if (sql.includes('insert into users')) {
      const row: UserRow = {
        id: String(params[0]),
        oauth_subject: String(params[1]),
        email: String(params[2]),
        display_name: String(params[3]),
        role: String(params[4]),
        status: String(params[5]),
        is_privacy_officer: Boolean(params[6])
      };
      userRows.set(row.id, row);
      return 1;
    }

    if (sql.includes('update users')) {
      const id = String(params[0]);
      const row = userRows.get(id);
      if (!row) {
        return 0;
      }

      row.oauth_subject = String(params[1]);
      row.email = String(params[2]);
      row.display_name = String(params[3]);
      row.role = String(params[4]);
      row.status = String(params[5]);
      row.is_privacy_officer = Boolean(params[6]);
      return 1;
    }

    return 0;
  },
  queryOne(sql, params) {
    if (!sql.includes('from users')) {
      return undefined;
    }

    if (sql.includes("where oauth_provider = 'google'")) {
      const subject = String(params[0]);
      for (const row of userRows.values()) {
        if (row.oauth_subject === subject) {
          return row;
        }
      }
      return undefined;
    }

    if (sql.includes('lower(email) = lower($1)')) {
      const email = String(params[0]).toLowerCase();
      for (const row of userRows.values()) {
        if (row.email.toLowerCase() === email) {
          return row;
        }
      }
      return undefined;
    }

    if (sql.includes('where id = $1')) {
      return userRows.get(String(params[0]));
    }

    return undefined;
  }
};

(globalThis as {
  __DUEL_SQL_EXECUTOR?: SharedSqlExecutor;
  __DUEL_OAUTH_SQL_EXECUTOR?: OAuthStateSqlExecutor;
  __DUEL_USER_SQL_EXECUTOR?: UserStoreSqlExecutor;
}).__DUEL_SQL_EXECUTOR = brokenSharedSqlExecutor;
(globalThis as {
  __DUEL_OAUTH_SQL_EXECUTOR?: OAuthStateSqlExecutor;
}).__DUEL_OAUTH_SQL_EXECUTOR = oauthSqlExecutor;
(globalThis as {
  __DUEL_USER_SQL_EXECUTOR?: UserStoreSqlExecutor;
}).__DUEL_USER_SQL_EXECUTOR = userSqlExecutor;

const googleFetchMock: typeof fetch = async (input) => {
  const requestUrl =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

  if (requestUrl === 'https://oauth2.googleapis.com/token') {
    googleMock.tokenCalls += 1;
    return new Response(JSON.stringify(googleMock.token.body), {
      status: googleMock.token.status,
      headers: { 'content-type': 'application/json' }
    });
  }

  if (requestUrl === 'https://openidconnect.googleapis.com/v1/userinfo') {
    googleMock.userInfoCalls += 1;
    return new Response(JSON.stringify(googleMock.userInfo.body), {
      status: googleMock.userInfo.status,
      headers: { 'content-type': 'application/json' }
    });
  }

  throw new Error(`Unexpected Google fetch URL in test: ${requestUrl}`);
};

const { createApiServer } = await import('./main.js');
const server = createApiServer({
  googleOAuthClient: new HttpGoogleOAuthClient({
    clientId: 'integration-google-client',
    redirectUri: 'https://duel-api.example.com/api/v1/auth/google/callback',
    fetchImpl: googleFetchMock
  })
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;

function getSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }

  const joined = response.headers.get('set-cookie');
  return joined ? [joined] : [];
}

async function startGoogleAuth() {
  const response = await fetch(`${baseUrl}/api/v1/auth/google/start`, { redirect: 'manual' });
  assert.equal(response.status, 302);

  const location = response.headers.get('location');
  assert.ok(location);
  const redirect = new URL(location);

  const state = redirect.searchParams.get('state');
  assert.ok(state);

  const setCookies = getSetCookies(response);
  assert.ok(setCookies.length > 0);
  const pkceCookie = setCookies[0]!.split(';')[0]!;

  return { state, pkceCookie };
}

async function callback(state: string, cookie: string) {
  return fetch(`${baseUrl}/api/v1/auth/google/callback?code=test-auth-code&state=${encodeURIComponent(state)}`, {
    redirect: 'manual',
    headers: { cookie }
  });
}

beforeEach(() => {
  resetGoogleMock();
  oauthRows.clear();
  userRows.clear();
  sharedExecutorCalls = 0;
});

after(async () => {
  delete (globalThis as { __DUEL_SQL_EXECUTOR?: SharedSqlExecutor }).__DUEL_SQL_EXECUTOR;
  delete (globalThis as { __DUEL_OAUTH_SQL_EXECUTOR?: OAuthStateSqlExecutor }).__DUEL_OAUTH_SQL_EXECUTOR;
  delete (globalThis as { __DUEL_USER_SQL_EXECUTOR?: UserStoreSqlExecutor }).__DUEL_USER_SQL_EXECUTOR;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

test('auth flow uses dedicated oauth/user executors instead of broken shared executor', async () => {
  const { state, pkceCookie } = await startGoogleAuth();
  assert.equal(sharedExecutorCalls, 0);
  assert.equal(oauthRows.size, 1);

  const persistedOauthState = [...oauthRows.values()][0];
  assert.equal(persistedOauthState?.redirectUri, 'https://duel-api.example.com/api/v1/auth/google/callback');
  assert.equal(persistedOauthState?.consumedAt, null);

  const response = await callback(state, pkceCookie);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/');
  assert.equal(sharedExecutorCalls, 0);
  assert.equal(googleMock.tokenCalls, 1);
  assert.equal(googleMock.userInfoCalls, 1);

  const consumedOauthState = [...oauthRows.values()][0];
  assert.ok(consumedOauthState?.consumedAt);
  assert.equal(userRows.size, 1);

  const persistedUser = [...userRows.values()][0];
  assert.equal(persistedUser?.oauth_subject, 'dedicated-google-subject-1');
  assert.equal(persistedUser?.email, 'dedicated-oauth-user@example.com');
});
