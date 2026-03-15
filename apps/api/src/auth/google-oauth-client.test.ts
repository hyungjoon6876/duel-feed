import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, generateKeyPairSync, sign as signPayload } from 'node:crypto';
import { GoogleOAuthError, HttpGoogleOAuthClient } from './google-oauth-client.js';

function makeUnsignedIdToken(payload: Record<string, unknown>) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${encodedPayload}.unit-signature`;
}

function makeSignedIdToken(payload: Record<string, unknown>, privateKeyPem: string, kid = 'test-key-1') {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const body = `${header}.${encodedPayload}`;
  const signature = signPayload('RSA-SHA256', Buffer.from(body, 'utf8'), createPrivateKey(privateKeyPem)).toString('base64url');
  return `${body}.${signature}`;
}

type MockResponse = { status: number; body: Record<string, unknown> };

function createClient(mock: { token: MockResponse; userInfo: MockResponse; jwks?: MockResponse; verifyIdTokenSignature?: boolean }) {
  const fetchMock: typeof fetch = async (input) => {
    const requestUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (requestUrl === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify(mock.token.body), {
        status: mock.token.status,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (requestUrl === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return new Response(JSON.stringify(mock.userInfo.body), {
        status: mock.userInfo.status,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (requestUrl === 'https://www.googleapis.com/oauth2/v3/certs' && mock.jwks) {
      return new Response(JSON.stringify(mock.jwks.body), {
        status: mock.jwks.status,
        headers: { 'content-type': 'application/json' }
      });
    }

    throw new Error(`Unexpected request URL: ${requestUrl}`);
  };

  return new HttpGoogleOAuthClient({
    clientId: 'integration-google-client',
    redirectUri: 'https://duel-api.example.com/api/v1/auth/google/callback',
    fetchImpl: fetchMock,
    verifyIdTokenSignature: mock.verifyIdTokenSignature ?? false
  });
}

test('exchangeCodeForProfile() resolves profile via token + userinfo', async () => {
  const client = createClient({
    token: {
      status: 200,
      body: {
        id_token: makeUnsignedIdToken({
          iss: 'https://accounts.google.com',
          aud: 'integration-google-client',
          sub: 'google-subject-1'
        }),
        access_token: 'google-access-token'
      }
    },
    userInfo: {
      status: 200,
      body: {
        sub: 'google-subject-1',
        email: 'oauth-user@example.com',
        name: 'OAuth User'
      }
    }
  });

  const profile = await client.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' });
  assert.deepEqual(profile, {
    subject: 'google-subject-1',
    email: 'oauth-user@example.com',
    displayName: 'OAuth User'
  });
});

test('exchangeCodeForProfile() rejects invalid aud', async () => {
  const client = createClient({
    token: {
      status: 200,
      body: {
        id_token: makeUnsignedIdToken({
          iss: 'https://accounts.google.com',
          aud: 'other-client-id',
          sub: 'google-subject-1',
          email: 'oauth-user@example.com'
        }),
        access_token: 'google-access-token'
      }
    },
    userInfo: { status: 200, body: {} }
  });

  await assert.rejects(
    client.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' }),
    (error: unknown) => error instanceof GoogleOAuthError && error.reason === 'google_id_token_invalid'
  );
});

test('exchangeCodeForProfile() accepts aud array when azp matches client id', async () => {
  const client = createClient({
    token: {
      status: 200,
      body: {
        id_token: makeUnsignedIdToken({
          iss: 'https://accounts.google.com',
          aud: ['other-client-id', 'integration-google-client'],
          azp: 'integration-google-client',
          sub: 'google-subject-1',
          email: 'oauth-user@example.com',
          name: 'OAuth User'
        }),
        access_token: 'google-access-token'
      }
    },
    userInfo: { status: 200, body: {} }
  });

  const profile = await client.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' });
  assert.deepEqual(profile, {
    subject: 'google-subject-1',
    email: 'oauth-user@example.com',
    displayName: 'OAuth User'
  });
});

test('exchangeCodeForProfile() rejects aud array when azp is missing or mismatched', async () => {
  const missingAzpClient = createClient({
    token: {
      status: 200,
      body: {
        id_token: makeUnsignedIdToken({
          iss: 'https://accounts.google.com',
          aud: ['other-client-id', 'integration-google-client'],
          sub: 'google-subject-1',
          email: 'oauth-user@example.com'
        }),
        access_token: 'google-access-token'
      }
    },
    userInfo: { status: 200, body: {} }
  });

  await assert.rejects(
    missingAzpClient.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' }),
    (error: unknown) => error instanceof GoogleOAuthError && error.reason === 'google_id_token_invalid'
  );

  const mismatchedAzpClient = createClient({
    token: {
      status: 200,
      body: {
        id_token: makeUnsignedIdToken({
          iss: 'https://accounts.google.com',
          aud: ['other-client-id', 'integration-google-client'],
          azp: 'other-client-id',
          sub: 'google-subject-1',
          email: 'oauth-user@example.com'
        }),
        access_token: 'google-access-token'
      }
    },
    userInfo: { status: 200, body: {} }
  });

  await assert.rejects(
    mismatchedAzpClient.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' }),
    (error: unknown) => error instanceof GoogleOAuthError && error.reason === 'google_id_token_invalid'
  );
});

test('exchangeCodeForProfile() rejects missing sub', async () => {
  const client = createClient({
    token: {
      status: 200,
      body: {
        id_token: makeUnsignedIdToken({
          iss: 'https://accounts.google.com',
          aud: 'integration-google-client',
          email: 'oauth-user@example.com'
        }),
        access_token: 'google-access-token'
      }
    },
    userInfo: { status: 200, body: {} }
  });

  await assert.rejects(
    client.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' }),
    (error: unknown) => error instanceof GoogleOAuthError && error.reason === 'google_id_token_invalid'
  );
});

test('exchangeCodeForProfile() rejects missing email in token + userinfo', async () => {
  const client = createClient({
    token: {
      status: 200,
      body: {
        id_token: makeUnsignedIdToken({
          iss: 'https://accounts.google.com',
          aud: 'integration-google-client',
          sub: 'google-subject-1'
        }),
        access_token: 'google-access-token'
      }
    },
    userInfo: {
      status: 200,
      body: {
        sub: 'google-subject-1',
        name: 'OAuth User'
      }
    }
  });

  await assert.rejects(
    client.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' }),
    (error: unknown) => error instanceof GoogleOAuthError && error.reason === 'google_profile_incomplete'
  );
});

test('exchangeCodeForProfile() handles token endpoint failure', async () => {
  const client = createClient({
    token: {
      status: 500,
      body: { error: 'server_error' }
    },
    userInfo: { status: 200, body: {} }
  });

  await assert.rejects(
    client.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' }),
    (error: unknown) => error instanceof GoogleOAuthError && error.reason === 'google_token_exchange_failed'
  );
});

test('exchangeCodeForProfile() verifies id_token signature with JWKS when enabled', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  const idToken = makeSignedIdToken(
    {
      iss: 'https://accounts.google.com',
      aud: 'integration-google-client',
      sub: 'google-subject-1',
      email: 'oauth-user@example.com',
      name: 'OAuth User'
    },
    privateKey.export({ format: 'pem', type: 'pkcs1' }).toString(),
    'test-key-1'
  );

  const client = createClient({
    token: {
      status: 200,
      body: {
        id_token: idToken,
        access_token: 'google-access-token'
      }
    },
    userInfo: { status: 200, body: {} },
    jwks: {
      status: 200,
      body: {
        keys: [
          {
            kty: publicJwk.kty,
            kid: 'test-key-1',
            use: 'sig',
            alg: 'RS256',
            n: publicJwk.n,
            e: publicJwk.e
          }
        ]
      }
    },
    verifyIdTokenSignature: true
  });

  const profile = await client.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' });
  assert.equal(profile.subject, 'google-subject-1');
});

test('exchangeCodeForProfile() rejects invalid id_token signature when verification is enabled', async () => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;

  const tamperedToken = makeUnsignedIdToken({
    iss: 'https://accounts.google.com',
    aud: 'integration-google-client',
    sub: 'google-subject-1',
    email: 'oauth-user@example.com'
  });

  const client = createClient({
    token: {
      status: 200,
      body: {
        id_token: tamperedToken,
        access_token: 'google-access-token'
      }
    },
    userInfo: { status: 200, body: {} },
    jwks: {
      status: 200,
      body: {
        keys: [
          {
            kty: publicJwk.kty,
            kid: 'test-key-1',
            use: 'sig',
            alg: 'RS256',
            n: publicJwk.n,
            e: publicJwk.e
          }
        ]
      }
    },
    verifyIdTokenSignature: true
  });

  await assert.rejects(
    client.exchangeCodeForProfile({ code: 'auth-code', pkceVerifier: 'pkce-verifier' }),
    (error: unknown) => error instanceof GoogleOAuthError && error.reason === 'google_id_token_invalid'
  );
});
