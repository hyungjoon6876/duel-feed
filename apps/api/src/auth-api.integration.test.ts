import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpGoogleOAuthClient } from './auth/google-oauth-client.js';
import type { OAuthStateSqlExecutor } from './auth/oauth-state-db-adapter.js';
import type { UserStoreSqlExecutor } from './auth/user-store-db-adapter.js';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = 'c'.repeat(32);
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
process.env.OAUTH_STATE_TTL_MS = '200';
process.env.OAUTH_STATE_STORE_BACKEND = 'db';
process.env.OAUTH_STATE_ALLOW_IN_MEMORY_FALLBACK = '0';
process.env.USER_STORE_BACKEND = 'db';
process.env.USER_STORE_ALLOW_IN_MEMORY_FALLBACK = '0';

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
        sub: 'google-subject-1'
      }),
      access_token: 'integration-google-access-token'
    }
  };
  googleMock.userInfo = {
    status: 200,
    body: {
      sub: 'google-subject-1',
      email: 'oauth-user@example.com',
      name: 'OAuth Integration User'
    }
  };
  googleMock.tokenCalls = 0;
  googleMock.userInfoCalls = 0;
}

resetGoogleMock();

type OAuthStateRow = {
  id: string;
  stateHash: string;
  pkceVerifierHash: string;
  redirectUri: string;
  expiresAt: string;
  consumedAt: string | null;
};

const oauthRows = new Map<string, OAuthStateRow>();

type UserRow = {
  id: string;
  email: string;
  display_name: string;
  oauth_subject: string;
  role: string;
  status: string;
  is_privacy_officer: boolean;
};

const userRows = new Map<string, UserRow>();

const sharedSqlExecutor: OAuthStateSqlExecutor & UserStoreSqlExecutor = {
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
    if (sql.includes('select state_hash')) {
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

    if (sql.includes('from users')) {
      if (sql.includes('where id = $1')) {
        return userRows.get(String(params[0]));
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
    }

    return undefined;
  }
};

(globalThis as { __DUEL_SQL_EXECUTOR?: OAuthStateSqlExecutor & UserStoreSqlExecutor }).__DUEL_SQL_EXECUTOR = sharedSqlExecutor;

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

beforeEach(() => {
  resetGoogleMock();
  oauthRows.clear();
  userRows.clear();
});

test('GET /api/v1/auth/google/start fails closed when oauth state persistence fails', async () => {
  const originalExecute = sharedSqlExecutor.execute.bind(sharedSqlExecutor);
  sharedSqlExecutor.execute = (sql, params) => {
    if (sql.includes('insert into oauth_states')) {
      throw new Error('oauth_state_insert_failed');
    }
    return originalExecute(sql, params);
  };

  try {
    const response = await fetch(`${baseUrl}/api/v1/auth/google/start`, { redirect: 'manual' });
    assert.equal(response.status, 500);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'INTERNAL_ERROR');
    assert.equal(body.error.details?.reason, 'oauth_state_init_failed');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(oauthRows.size, 0);
  } finally {
    sharedSqlExecutor.execute = originalExecute;
  }
});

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

  return { response, redirect, state, pkceCookie };
}

async function callback(state: string, cookie: string) {
  return fetch(`${baseUrl}/api/v1/auth/google/callback?code=test-auth-code&state=${encodeURIComponent(state)}`, {
    redirect: 'manual',
    headers: { cookie }
  });
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  delete (globalThis as { __DUEL_SQL_EXECUTOR?: OAuthStateSqlExecutor & UserStoreSqlExecutor }).__DUEL_SQL_EXECUTOR;
});

test('GET /api/v1/auth/google/start returns Google redirect and PKCE cookie', async () => {
  const { response, redirect, state } = await startGoogleAuth();

  assert.equal(oauthRows.size, 1);

  const persisted = [...oauthRows.values()][0];
  assert.match(persisted.id, /^[0-9a-f-]{36}$/i);
  assert.equal(persisted.redirectUri, 'https://duel-api.example.com/api/v1/auth/google/callback');
  assert.equal(persisted.consumedAt, null);


  assert.equal(redirect.origin, 'https://accounts.google.com');
  assert.equal(redirect.pathname, '/o/oauth2/v2/auth');
  assert.equal(redirect.searchParams.get('client_id'), 'integration-google-client');
  assert.equal(redirect.searchParams.get('redirect_uri'), 'https://duel-api.example.com/api/v1/auth/google/callback');
  assert.equal(redirect.searchParams.get('response_type'), 'code');
  assert.equal(redirect.searchParams.get('scope'), 'openid email profile');
  assert.equal(redirect.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(redirect.searchParams.get('code_challenge'));
  assert.ok(state.length >= 32);

  const setCookie = response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^duel_oauth_pkce=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, /Path=\/api\/v1\/auth/i);
  assert.match(setCookie, /Max-Age=1/i);
});

test('GET /api/v1/auth/google/callback rejects invalid state and clears PKCE cookie', async () => {
  const response = await callback('invalid-state', 'duel_oauth_pkce=invalid-verifier');
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'oauth_state_invalid');

  const setCookie = response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^duel_oauth_pkce=/);
  assert.match(setCookie, /Max-Age=0/i);
});

test('GET /api/v1/auth/google/callback rejects missing PKCE cookie before Google exchange', async () => {
  const { state } = await startGoogleAuth();

  const response = await callback(state, '');
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'oauth_state_invalid');
  assert.equal(googleMock.tokenCalls, 0);
  assert.equal(googleMock.userInfoCalls, 0);

  const persisted = [...oauthRows.values()][0];
  assert.equal(persisted?.consumedAt, null);

  const setCookie = response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^duel_oauth_pkce=/);
  assert.match(setCookie, /Max-Age=0/i);
});

test('GET /api/v1/auth/google/callback rejects missing code without consuming oauth state', async () => {
  const { state, pkceCookie } = await startGoogleAuth();

  const response = await fetch(`${baseUrl}/api/v1/auth/google/callback?state=${encodeURIComponent(state)}`, {
    redirect: 'manual',
    headers: { cookie: pkceCookie }
  });
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'google_token_exchange_failed');
  assert.equal(googleMock.tokenCalls, 0);
  assert.equal(googleMock.userInfoCalls, 0);

  const persisted = [...oauthRows.values()][0];
  assert.equal(persisted?.consumedAt, null);

  const setCookie = response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^duel_oauth_pkce=/);
  assert.match(setCookie, /Max-Age=0/i);
});

test('GET /api/v1/auth/google/callback rejects expired state', async () => {
  const { state, pkceCookie } = await startGoogleAuth();

  await new Promise((resolve) => setTimeout(resolve, 250));

  const response = await callback(state, pkceCookie);
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'oauth_state_expired');
});

test('GET /api/v1/auth/google/callback rejects reused state', async () => {
  const { state, pkceCookie } = await startGoogleAuth();

  const first = await callback(state, pkceCookie);
  assert.equal(first.status, 302);

  const persisted = [...oauthRows.values()][0];
  assert.ok(persisted?.consumedAt);

  const second = await callback(state, pkceCookie);
  assert.equal(second.status, 401);

  const body = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'oauth_state_invalid');
});

test('GET /api/v1/auth/google/callback rejects PKCE mismatch', async () => {
  const { state } = await startGoogleAuth();

  const response = await callback(state, 'duel_oauth_pkce=wrong-verifier');
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'pkce_verification_failed');
});

test('GET /api/v1/auth/google/callback rejects state when persisted redirect URI mismatches runtime callback', async () => {
  const { state, pkceCookie } = await startGoogleAuth();
  const persisted = [...oauthRows.values()][0];
  assert.ok(persisted);
  persisted.redirectUri = 'https://duel-api.example.com/api/v1/auth/google/other-callback';

  const response = await callback(state, pkceCookie);
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'oauth_state_invalid');
});

test('GET /api/v1/auth/google/callback success sets refresh cookie and redirects', async () => {
  const { state, pkceCookie } = await startGoogleAuth();

  const response = await callback(state, pkceCookie);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/');

  const setCookies = getSetCookies(response);
  assert.equal(setCookies.length, 2);
  assert.match(setCookies[0] ?? '', /^duel_refresh=/);
  assert.match(setCookies[0] ?? '', /HttpOnly/i);
  assert.match(setCookies[0] ?? '', /Secure/i);
  assert.match(setCookies[0] ?? '', /SameSite=Lax/i);
  assert.match(setCookies[0] ?? '', /Path=\/api\/v1\/auth/i);
  assert.match(setCookies[1] ?? '', /^duel_oauth_pkce=/);
  assert.match(setCookies[1] ?? '', /Max-Age=0/i);

  const accessToken = response.headers.get('x-access-token');
  assert.ok(accessToken);
  const payload = JSON.parse(Buffer.from(accessToken, 'base64url').toString('utf8')) as {
    sessionId?: string;
    userId?: string;
  };
  assert.ok(payload.sessionId);
  assert.ok(payload.userId);

  assert.equal(googleMock.tokenCalls, 1);
  assert.equal(googleMock.userInfoCalls, 1);
});

test('GET /api/v1/auth/google/callback upserts user by Google subject', async () => {
  const first = await startGoogleAuth();
  const firstResponse = await callback(first.state, first.pkceCookie);
  assert.equal(firstResponse.status, 302);
  const firstAccessToken = firstResponse.headers.get('x-access-token');
  assert.ok(firstAccessToken);
  const firstPayload = JSON.parse(Buffer.from(firstAccessToken, 'base64url').toString('utf8')) as {
    userId?: string;
  };

  const second = await startGoogleAuth();
  const secondResponse = await callback(second.state, second.pkceCookie);
  assert.equal(secondResponse.status, 302);
  const secondAccessToken = secondResponse.headers.get('x-access-token');
  assert.ok(secondAccessToken);
  const secondPayload = JSON.parse(Buffer.from(secondAccessToken, 'base64url').toString('utf8')) as {
    userId?: string;
  };

  assert.ok(firstPayload.userId);
  assert.equal(secondPayload.userId, firstPayload.userId);
});

test('GET /api/v1/auth/google/callback reuses existing user when email matches with different Google subject', async () => {
  userRows.set('existing-user-1', {
    id: 'existing-user-1',
    email: 'oauth-user@example.com',
    display_name: 'Legacy OAuth User',
    oauth_subject: 'legacy-google-subject',
    role: 'USER',
    status: 'active',
    is_privacy_officer: false
  });

  googleMock.token.body = {
    id_token: makeIdToken({
      iss: 'https://accounts.google.com',
      aud: 'integration-google-client',
      sub: 'google-subject-2'
    }),
    access_token: 'integration-google-access-token-2'
  };
  googleMock.userInfo.body = {
    sub: 'google-subject-2',
    email: 'OAuth-User@Example.com',
    name: 'Updated OAuth User'
  };

  const auth = await startGoogleAuth();
  const response = await callback(auth.state, auth.pkceCookie);
  assert.equal(response.status, 302);

  const accessToken = response.headers.get('x-access-token');
  assert.ok(accessToken);
  const payload = JSON.parse(Buffer.from(accessToken, 'base64url').toString('utf8')) as {
    userId?: string;
  };

  assert.equal(payload.userId, 'existing-user-1');
  assert.equal(userRows.size, 1);
  assert.deepEqual(userRows.get('existing-user-1'), {
    id: 'existing-user-1',
    email: 'oauth-user@example.com',
    display_name: 'Updated OAuth User',
    oauth_subject: 'google-subject-2',
    role: 'USER',
    status: 'active',
    is_privacy_officer: false
  });
});

test('GET /api/v1/auth/google/callback rejects invalid Google aud', async () => {
  googleMock.token.body = {
    id_token: makeIdToken({
      iss: 'https://accounts.google.com',
      aud: 'wrong-client-id',
      sub: 'google-subject-1',
      email: 'oauth-user@example.com'
    }),
    access_token: 'integration-google-access-token'
  };

  const { state, pkceCookie } = await startGoogleAuth();
  const response = await callback(state, pkceCookie);
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'google_id_token_invalid');
});

test('GET /api/v1/auth/google/callback rejects multi-audience Google token when azp mismatches client', async () => {
  googleMock.token.body = {
    id_token: makeIdToken({
      iss: 'https://accounts.google.com',
      aud: ['wrong-client-id', 'integration-google-client'],
      azp: 'wrong-client-id',
      sub: 'google-subject-1',
      email: 'oauth-user@example.com'
    }),
    access_token: 'integration-google-access-token'
  };

  const { state, pkceCookie } = await startGoogleAuth();
  const response = await callback(state, pkceCookie);
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'google_id_token_invalid');
});

test('GET /api/v1/auth/google/callback rejects missing Google sub claim', async () => {
  googleMock.token.body = {
    id_token: makeIdToken({
      iss: 'https://accounts.google.com',
      aud: 'integration-google-client',
      email: 'oauth-user@example.com'
    }),
    access_token: 'integration-google-access-token'
  };

  const { state, pkceCookie } = await startGoogleAuth();
  const response = await callback(state, pkceCookie);
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'google_id_token_invalid');
});

test('GET /api/v1/auth/google/callback rejects missing Google email', async () => {
  googleMock.token.body = {
    id_token: makeIdToken({
      iss: 'https://accounts.google.com',
      aud: 'integration-google-client',
      sub: 'google-subject-1'
    }),
    access_token: 'integration-google-access-token'
  };
  googleMock.userInfo.body = {
    sub: 'google-subject-1',
    name: 'OAuth Integration User'
  };

  const { state, pkceCookie } = await startGoogleAuth();
  const response = await callback(state, pkceCookie);
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'google_profile_incomplete');
});

test('POST /api/v1/auth/refresh rotates refresh cookie and returns a new access token', async () => {
  const { state, pkceCookie } = await startGoogleAuth();
  const loginResponse = await callback(state, pkceCookie);
  assert.equal(loginResponse.status, 302);

  const loginCookies = getSetCookies(loginResponse);
  const refreshCookie = loginCookies[0]?.split(';')[0];
  assert.ok(refreshCookie);

  const refreshResponse = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { cookie: refreshCookie }
  });
  assert.equal(refreshResponse.status, 200);

  const body = (await refreshResponse.json()) as {
    data: { accessToken?: string; expiresInSec?: number };
  };
  assert.ok(body.data.accessToken);
  assert.equal(body.data.expiresInSec, 60 * 15);

  const rotatedCookie = refreshResponse.headers.get('set-cookie') ?? '';
  assert.match(rotatedCookie, /^duel_refresh=/);
  assert.match(rotatedCookie, /HttpOnly/i);
  assert.match(rotatedCookie, /Secure/i);
  assert.match(rotatedCookie, /SameSite=Lax/i);
  assert.match(rotatedCookie, /Path=\/api\/v1\/auth/i);
  assert.doesNotMatch(rotatedCookie, /Max-Age=0/i);
});

test('POST /api/v1/auth/refresh clears cookie when a revoked refresh token is replayed', async () => {
  const { state, pkceCookie } = await startGoogleAuth();
  const loginResponse = await callback(state, pkceCookie);
  assert.equal(loginResponse.status, 302);

  const originalRefreshCookie = getSetCookies(loginResponse)[0]?.split(';')[0];
  assert.ok(originalRefreshCookie);

  const firstRefresh = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { cookie: originalRefreshCookie }
  });
  assert.equal(firstRefresh.status, 200);

  const replayedRefresh = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { cookie: originalRefreshCookie }
  });
  assert.equal(replayedRefresh.status, 401);

  const body = (await replayedRefresh.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'REFRESH_TOKEN_REUSED');

  const clearedCookie = replayedRefresh.headers.get('set-cookie') ?? '';
  assert.match(clearedCookie, /^duel_refresh=;/);
  assert.match(clearedCookie, /Max-Age=0/i);
});

test('POST /api/v1/auth/logout clears refresh cookie and revokes the active session', async () => {
  const { state, pkceCookie } = await startGoogleAuth();
  const loginResponse = await callback(state, pkceCookie);
  assert.equal(loginResponse.status, 302);

  const refreshCookie = getSetCookies(loginResponse)[0]?.split(';')[0];
  assert.ok(refreshCookie);

  const logoutResponse = await fetch(`${baseUrl}/api/v1/auth/logout`, {
    method: 'POST',
    headers: { cookie: refreshCookie }
  });
  assert.equal(logoutResponse.status, 204);

  const clearedCookie = logoutResponse.headers.get('set-cookie') ?? '';
  assert.match(clearedCookie, /^duel_refresh=;/);
  assert.match(clearedCookie, /Max-Age=0/i);

  const refreshAfterLogout = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { cookie: refreshCookie }
  });
  assert.equal(refreshAfterLogout.status, 401);

  const body = (await refreshAfterLogout.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'UNAUTHORIZED');

  const refreshClearedCookie = refreshAfterLogout.headers.get('set-cookie') ?? '';
  assert.match(refreshClearedCookie, /^duel_refresh=;/);
  assert.match(refreshClearedCookie, /Max-Age=0/i);
});

test('POST /api/v1/auth/logout stays idempotent without refresh cookie', async () => {
  const logoutResponse = await fetch(`${baseUrl}/api/v1/auth/logout`, {
    method: 'POST'
  });
  assert.equal(logoutResponse.status, 204);

  const clearedCookie = logoutResponse.headers.get('set-cookie') ?? '';
  assert.match(clearedCookie, /^duel_refresh=;/);
  assert.match(clearedCookie, /Max-Age=0/i);
});

test('GET /api/v1/auth/google/callback handles token endpoint failure', async () => {
  googleMock.token = {
    status: 500,
    body: { error: 'server_error' }
  };

  const { state, pkceCookie } = await startGoogleAuth();
  const response = await callback(state, pkceCookie);
  assert.equal(response.status, 401);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'google_token_exchange_failed');
});
