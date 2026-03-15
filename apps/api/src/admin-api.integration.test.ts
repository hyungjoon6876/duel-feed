import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, generateKeyPairSync, sign as signPayload } from 'node:crypto';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = 'd'.repeat(32);
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? 'integration-google-client';
process.env.GOOGLE_CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL ?? 'https://duel-api.example.com/api/v1/auth/google/callback';
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://integration';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://integration';
process.env.QUEUE_PREFIX = process.env.QUEUE_PREFIX ?? 'duel';
process.env.QUEUE_ENV_SUFFIX = process.env.QUEUE_ENV_SUFFIX ?? 'dev';
process.env.AI_API_KEY = process.env.AI_API_KEY ?? 'integration-ai-key';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'x'.repeat(32);
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'y'.repeat(32);

const { createApiServer } = await import('./main.js');
const server = createApiServer();
await new Promise<void>((resolve) => server.listen(0, resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;

function makeToken(userId: string) {
  return Buffer.from(JSON.stringify({ sessionId: `sid-${userId}`, userId })).toString('base64url');
}

function makeCfAccessJwt(aud: string | string[], claims: Record<string, unknown> = {}) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ aud, ...claims })).toString('base64url');
  return `${header}.${payload}.signature`;
}

function makeSignedCfAccessJwt(
  aud: string | string[],
  privateKeyPem: string,
  claims: Record<string, unknown> = {},
  kid: string = 'cf-test-key'
) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ aud, ...claims })).toString('base64url');
  const body = `${header}.${payload}`;
  const signature = signPayload('RSA-SHA256', Buffer.from(body, 'utf8'), createPrivateKey(privateKeyPem)).toString('base64url');
  return `${body}.${signature}`;
}

function exportPublicJwk(publicKey: ReturnType<typeof generateKeyPairSync>['publicKey'], kid: string) {
  return {
    ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
    use: 'sig',
    alg: 'RS256',
    kid
  };
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('admin approval-request requires moderator/admin role', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/changes/chg-role-request/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('user-no-role')}`,
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ targetType: 'queue_replay', reason: 'needs manual replay due to incident' })
  });

  assert.equal(response.status, 403);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'FORBIDDEN');
});

test('admin approval-request requires X-Confirm-Action header', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/changes/chg-1/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ targetType: 'queue_replay', reason: 'needs manual replay due to incident' })
  });

  assert.equal(response.status, 412);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'PRECONDITION_REQUIRED');
  assert.equal(body.error.details?.reason, 'confirm_action_required');
});

test('admin change approve requires moderator/admin role', async () => {
  const requested = await fetch(`${baseUrl}/api/v1/admin/changes/chg-role-approve/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ targetType: 'queue_replay', reason: 'seed approval request for role gate check' })
  });
  assert.equal(requested.status, 201);

  const response = await fetch(`${baseUrl}/api/v1/admin/changes/chg-role-approve/approve`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('user-no-role')}`,
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'approve should require moderator or admin role' })
  });

  assert.equal(response.status, 403);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'FORBIDDEN');
});

test('admin change approve rejects empty reason after trim', async () => {
  const requested = await fetch(`${baseUrl}/api/v1/admin/changes/chg-trim/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ targetType: 'queue_replay', reason: 'seed approval request for trim check' })
  });
  assert.equal(requested.status, 201);

  const response = await fetch(`${baseUrl}/api/v1/admin/changes/chg-trim/approve`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user-2')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: '   ' })
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
});

test('admin reports endpoint enforces moderator role', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports`, {
    headers: {
      authorization: `Bearer ${makeToken('user-1')}`
    }
  });

  assert.equal(response.status, 403);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'FORBIDDEN');
});

test('admin routes require Cloudflare Access assertion when audience is configured', async () => {
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-admin';
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    const missingHeader = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-missing')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(missingHeader.status, 403);
    const missingHeaderBody = (await missingHeader.json()) as { error: { details?: { reason?: string } } };
    assert.equal(missingHeaderBody.error.details?.reason, 'cloudflare_access_token_required');

    const wrongAudience = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-wrong')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('different-aud', { exp: nowSec + 60 })
      }
    });

    assert.equal(wrongAudience.status, 403);
    const wrongAudienceBody = (await wrongAudience.json()) as { error: { details?: { reason?: string } } };
    assert.equal(wrongAudienceBody.error.details?.reason, 'cloudflare_access_audience_mismatch');

    const expired = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-expired')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('cf-aud-admin', { exp: nowSec - 1 })
      }
    });

    assert.equal(expired.status, 403);
    const expiredBody = (await expired.json()) as { error: { details?: { reason?: string } } };
    assert.equal(expiredBody.error.details?.reason, 'cloudflare_access_token_expired');

    const notYetValid = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-future')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('cf-aud-admin', { nbf: nowSec + 60, exp: nowSec + 120 })
      }
    });

    assert.equal(notYetValid.status, 403);
    const notYetValidBody = (await notYetValid.json()) as { error: { details?: { reason?: string } } };
    assert.equal(notYetValidBody.error.details?.reason, 'cloudflare_access_token_not_yet_valid');

    const issuedInFuture = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-issued-future')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('cf-aud-admin', { iat: nowSec + 60, exp: nowSec + 120 })
      }
    });

    assert.equal(issuedInFuture.status, 403);
    const issuedInFutureBody = (await issuedInFuture.json()) as { error: { details?: { reason?: string } } };
    assert.equal(issuedInFutureBody.error.details?.reason, 'cloudflare_access_token_issued_in_future');

    const allowed = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-ok')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt(['cf-aud-admin', 'secondary-aud'], { exp: nowSec + 60, nbf: nowSec - 60 })
      }
    });

    assert.equal(allowed.status, 200);
  } finally {
    delete process.env.CLOUDFLARE_ACCESS_AUD;
  }
});

test('admin routes accept any configured Cloudflare Access audience from comma-separated env', async () => {
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-primary, cf-aud-secondary';
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    const allowed = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-multi-aud-ok')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('cf-aud-secondary', { exp: nowSec + 60, nbf: nowSec - 60 })
      }
    });

    assert.equal(allowed.status, 200);

    const denied = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-multi-aud-denied')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('cf-aud-other', { exp: nowSec + 60, nbf: nowSec - 60 })
      }
    });

    assert.equal(denied.status, 403);
    const deniedBody = (await denied.json()) as { error: { details?: { reason?: string } } };
    assert.equal(deniedBody.error.details?.reason, 'cloudflare_access_audience_mismatch');
  } finally {
    delete process.env.CLOUDFLARE_ACCESS_AUD;
  }
});

test('admin routes reject Cloudflare Access issuer mismatch when issuer is configured', async () => {
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-admin';
  process.env.CLOUDFLARE_ACCESS_ISSUER = 'https://team.cloudflareaccess.com';
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    const mismatchedIssuer = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-issuer-mismatch')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('cf-aud-admin', {
          iss: 'https://attacker.example.com',
          exp: nowSec + 60,
          nbf: nowSec - 60
        })
      }
    });

    assert.equal(mismatchedIssuer.status, 403);
    const mismatchedIssuerBody = (await mismatchedIssuer.json()) as { error: { details?: { reason?: string } } };
    assert.equal(mismatchedIssuerBody.error.details?.reason, 'cloudflare_access_issuer_mismatch');

    const allowed = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-issuer-ok')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('cf-aud-admin', {
          iss: 'https://team.cloudflareaccess.com',
          exp: nowSec + 60,
          nbf: nowSec - 60
        })
      }
    });

    assert.equal(allowed.status, 200);
  } finally {
    delete process.env.CLOUDFLARE_ACCESS_AUD;
    delete process.env.CLOUDFLARE_ACCESS_ISSUER;
  }
});

test('admin routes verify Cloudflare Access JWT signature when public key is configured', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-admin';
  process.env.CLOUDFLARE_ACCESS_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    const invalidSignature = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-invalid-signature')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('cf-aud-admin', { exp: nowSec + 60, nbf: nowSec - 60 })
      }
    });

    assert.equal(invalidSignature.status, 403);
    const invalidSignatureBody = (await invalidSignature.json()) as { error: { details?: { reason?: string } } };
    assert.equal(invalidSignatureBody.error.details?.reason, 'cloudflare_access_token_invalid_signature');

    const allowed = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-signed-ok')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeSignedCfAccessJwt(
          ['cf-aud-admin', 'secondary-aud'],
          privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { exp: nowSec + 60, nbf: nowSec - 60 }
        )
      }
    });

    assert.equal(allowed.status, 200);
  } finally {
    delete process.env.CLOUDFLARE_ACCESS_AUD;
    delete process.env.CLOUDFLARE_ACCESS_PUBLIC_KEY;
  }
});

test('admin routes verify Cloudflare Access JWT signature against kid-mapped public keys', async () => {
  const { privateKey: allowedPrivateKey, publicKey: allowedPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { publicKey: otherPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-admin';
  process.env.CLOUDFLARE_ACCESS_PUBLIC_KEYS = JSON.stringify({
    'cf-test-key': allowedPublicKey.export({ type: 'spki', format: 'pem' }).toString(),
    'other-key': otherPublicKey.export({ type: 'spki', format: 'pem' }).toString()
  });
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    const allowed = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-kid-signed-ok')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeSignedCfAccessJwt(
          'cf-aud-admin',
          allowedPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { exp: nowSec + 60, nbf: nowSec - 60 }
        )
      }
    });

    assert.equal(allowed.status, 200);

    const missingKid = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-kid-missing')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeCfAccessJwt('cf-aud-admin', { exp: nowSec + 60, nbf: nowSec - 60 })
      }
    });

    assert.equal(missingKid.status, 403);
    const missingKidBody = (await missingKid.json()) as { error: { details?: { reason?: string } } };
    assert.equal(missingKidBody.error.details?.reason, 'cloudflare_access_token_invalid_signature');
  } finally {
    delete process.env.CLOUDFLARE_ACCESS_AUD;
    delete process.env.CLOUDFLARE_ACCESS_PUBLIC_KEYS;
  }
});

test('admin routes verify Cloudflare Access JWT signature against JWKS and cache the fetch result', async () => {
  const { privateKey: allowedPrivateKey, publicKey: allowedPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-admin';
  process.env.CLOUDFLARE_ACCESS_JWKS_URL = 'https://team.cloudflareaccess.com/cdn-cgi/access/certs?case=cache';
  process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS = '60000';
  const nowSec = Math.floor(Date.now() / 1000);
  const originalFetch = globalThis.fetch;
  let jwksFetchCount = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === process.env.CLOUDFLARE_ACCESS_JWKS_URL) {
      jwksFetchCount += 1;
      return new Response(JSON.stringify({ keys: [exportPublicJwk(allowedPublicKey, 'cf-jwks-key')] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return originalFetch(input as never, init);
  }) as typeof fetch;

  try {
    const first = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-jwks-first')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeSignedCfAccessJwt(
          'cf-aud-admin',
          allowedPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { exp: nowSec + 60, nbf: nowSec - 60 },
          'cf-jwks-key'
        )
      }
    });
    assert.equal(first.status, 200);

    const second = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-jwks-second')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeSignedCfAccessJwt(
          'cf-aud-admin',
          allowedPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { exp: nowSec + 60, nbf: nowSec - 60 },
          'cf-jwks-key'
        )
      }
    });
    assert.equal(second.status, 200);
    assert.equal(jwksFetchCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.CLOUDFLARE_ACCESS_AUD;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_URL;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS;
  }
});

test('admin routes refresh Cloudflare Access JWKS cache on kid miss during key rotation', async () => {
  const { privateKey: oldPrivateKey, publicKey: oldPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { privateKey: newPrivateKey, publicKey: newPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-admin';
  process.env.CLOUDFLARE_ACCESS_JWKS_URL = 'https://team.cloudflareaccess.com/cdn-cgi/access/certs?case=rotation';
  process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS = '60000';
  const nowSec = Math.floor(Date.now() / 1000);
  const originalFetch = globalThis.fetch;
  let jwksFetchCount = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === process.env.CLOUDFLARE_ACCESS_JWKS_URL) {
      jwksFetchCount += 1;
      const keys = jwksFetchCount === 1
        ? [exportPublicJwk(oldPublicKey, 'cf-jwks-old-key')]
        : [exportPublicJwk(newPublicKey, 'cf-jwks-new-key')];
      return new Response(JSON.stringify({ keys }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return originalFetch(input as never, init);
  }) as typeof fetch;

  try {
    const first = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-jwks-rotation-old')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeSignedCfAccessJwt(
          'cf-aud-admin',
          oldPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { exp: nowSec + 60, nbf: nowSec - 60 },
          'cf-jwks-old-key'
        )
      }
    });
    assert.equal(first.status, 200);

    const rotated = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-jwks-rotation-new')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeSignedCfAccessJwt(
          'cf-aud-admin',
          newPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { exp: nowSec + 60, nbf: nowSec - 60 },
          'cf-jwks-new-key'
        )
      }
    });
    assert.equal(rotated.status, 200);
    assert.equal(jwksFetchCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.CLOUDFLARE_ACCESS_AUD;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_URL;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS;
  }
});

test('admin routes fail closed when Cloudflare Access JWKS fetch fails', async () => {
  const { privateKey: allowedPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-admin';
  process.env.CLOUDFLARE_ACCESS_JWKS_URL = 'https://team.cloudflareaccess.com/cdn-cgi/access/certs?case=down';
  process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS = '1';
  const nowSec = Math.floor(Date.now() / 1000);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === process.env.CLOUDFLARE_ACCESS_JWKS_URL) {
      return new Response('upstream unavailable', { status: 503 });
    }

    return originalFetch(input as never, init);
  }) as typeof fetch;

  try {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-jwks-down')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeSignedCfAccessJwt(
          'cf-aud-admin',
          allowedPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { exp: nowSec + 60, nbf: nowSec - 60 },
          'cf-jwks-key'
        )
      }
    });

    assert.equal(response.status, 403);
    const body = (await response.json()) as { error: { details?: { reason?: string } } };
    assert.equal(body.error.details?.reason, 'cloudflare_access_jwks_unavailable');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.CLOUDFLARE_ACCESS_AUD;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_URL;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS;
  }
});

test('admin routes fail closed when Cloudflare Access JWKS response has no usable keys', async () => {
  const { privateKey: allowedPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-admin';
  process.env.CLOUDFLARE_ACCESS_JWKS_URL = 'https://team.cloudflareaccess.com/cdn-cgi/access/certs?case=empty';
  process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS = '1';
  const nowSec = Math.floor(Date.now() / 1000);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === process.env.CLOUDFLARE_ACCESS_JWKS_URL) {
      return new Response(JSON.stringify({ keys: [{ kty: 'RSA' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return originalFetch(input as never, init);
  }) as typeof fetch;

  try {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-jwks-empty')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeSignedCfAccessJwt(
          'cf-aud-admin',
          allowedPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { exp: nowSec + 60, nbf: nowSec - 60 },
          'cf-jwks-key'
        )
      }
    });

    assert.equal(response.status, 403);
    const body = (await response.json()) as { error: { details?: { reason?: string } } };
    assert.equal(body.error.details?.reason, 'cloudflare_access_jwks_unavailable');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.CLOUDFLARE_ACCESS_AUD;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_URL;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS;
  }
});

test('admin routes fail closed when Cloudflare Access JWKS fetch times out', async () => {
  const { privateKey: allowedPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.CLOUDFLARE_ACCESS_AUD = 'cf-aud-admin';
  process.env.CLOUDFLARE_ACCESS_JWKS_URL = 'https://team.cloudflareaccess.com/cdn-cgi/access/certs?case=timeout';
  process.env.CLOUDFLARE_ACCESS_JWKS_TIMEOUT_MS = '5';
  process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS = '1';
  const nowSec = Math.floor(Date.now() / 1000);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === process.env.CLOUDFLARE_ACCESS_JWKS_URL) {
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        if (!signal) {
          return;
        }

        if (signal.aborted) {
          reject(new Error('aborted'));
          return;
        }

        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }

    return originalFetch(input as never, init);
  }) as typeof fetch;

  try {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-cf-jwks-timeout')}`,
        'x-actor-role': 'MODERATOR',
        'cf-access-jwt-assertion': makeSignedCfAccessJwt(
          'cf-aud-admin',
          allowedPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { exp: nowSec + 60, nbf: nowSec - 60 },
          'cf-jwks-key'
        )
      }
    });

    assert.equal(response.status, 403);
    const body = (await response.json()) as { error: { details?: { reason?: string } } };
    assert.equal(body.error.details?.reason, 'cloudflare_access_jwks_unavailable');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.CLOUDFLARE_ACCESS_AUD;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_URL;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_TIMEOUT_MS;
    delete process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS;
  }
});

test('admin reports cursor rejects filter mismatch on status changes', async () => {
  await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('user-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '11111111-1111-4111-8111-111111111111',
      type: 'spam',
      reason: 'this is a valid report reason text for queue list'
    })
  });

  const first = await fetch(`${baseUrl}/api/v1/admin/reports?status=open&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-1')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(first.status, 200);

  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=in_review&cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );

  assert.equal(second.status, 400);
  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports cursor rejects filter mismatch on createdAt range changes', async () => {
  const created = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('user-created-range-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '33333333-3333-4333-8333-333333333333',
      type: 'spam',
      reason: 'createdAt range cursor mismatch coverage needs a seeded report item.'
    })
  });
  assert.equal(created.status, 201);

  const createdBody = (await created.json()) as { data: { createdAt: string } };

  const first = await fetch(
    `${baseUrl}/api/v1/admin/reports?createdFrom=${encodeURIComponent(createdBody.data.createdAt)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-created-range-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(first.status, 200);

  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(
    `${baseUrl}/api/v1/admin/reports?createdTo=${encodeURIComponent(createdBody.data.createdAt)}&cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-created-range-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );

  assert.equal(second.status, 400);
  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports cursor rejects endpoint mismatch when reused on legal requests', async () => {
  await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('user-endpoint-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '22222222-2222-4222-8222-222222222222',
      type: 'spam',
      reason: 'seed report so endpoint mismatch cursor regression stays covered'
    })
  });

  const first = await fetch(`${baseUrl}/api/v1/admin/reports?status=open&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-endpoint-1')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(first.status, 200);

  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(
    `${baseUrl}/api/v1/admin/legal-requests?cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('admin-user')}`,
        'x-actor-role': 'ADMIN',
        'x-privacy-officer': 'true'
      }
    }
  );

  assert.equal(second.status, 400);
  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_endpoint_mismatch');
});

test('admin reports list exposes latest review summary and active assignment per report', async () => {
  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('reporter-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '11111111-1111-4111-8111-111111111111',
      type: 'other',
      reason: 'review summary visibility check needs enough descriptive context.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const assigned = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-2')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'admin-user',
      priority: 'high',
      reason: 'Queue ownership should be visible from the admin reports list.'
    })
  });
  assert.equal(assigned.status, 200);

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-2')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Applied action after policy review with reproducible evidence.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/latest-review']
    })
  });
  assert.equal(reviewed.status, 200);

  const list = await fetch(`${baseUrl}/api/v1/admin/reports?status=action_taken&targetType=match&limit=50`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-2')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(list.status, 200);

  const listBody = (await list.json()) as {
    data: {
      items: Array<{
        id: string;
        latestReview: null | {
          id: string;
          decision: string;
          action: string | null;
          note: string;
          evidenceUrls: string[];
          reviewerUserId: string;
          reviewedAt: string;
        };
        activeAssignment: null | {
          assignmentId: string;
          id: string;
          auditId: string;
          assignmentAuditId: string;
          assigneeUserId: string;
          assigneeId: string;
          assignee: { userId: string; displayName: string; role: string; status: string } | null;
          assignedByUserId: string | null;
          assignedById: string | null;
          assignedBy: { userId: string; displayName: string; role: string; status: string } | null;
          priority: string;
          reason: string;
          assignedAt: string;
        };
      }>;
    };
  };
  const target = listBody.data.items.find((item) => item.id === reportBody.data.id);
  assert.ok(target);
  assert.deepEqual(target.latestReview, {
    id: target.latestReview?.id ?? '',
    decision: 'action_taken',
    action: 'limit',
    note: 'Applied action after policy review with reproducible evidence.',
    evidenceUrls: ['https://evidence.duel-feed.local/report/latest-review'],
    reviewerUserId: 'moderator-2',
    reviewedAt: target.latestReview?.reviewedAt ?? ''
  });
  assert.ok(target.latestReview?.reviewedAt);
  assert.equal(target.activeAssignment?.assigneeUserId, 'admin-user');
  assert.equal(target.activeAssignment?.assigneeId, 'admin-user');
  assert.equal(target.activeAssignment?.priority, 'high');
  assert.equal(target.activeAssignment?.assignedByUserId, 'moderator-2');
  assert.equal(target.activeAssignment?.assignedById, 'moderator-2');
  assert.deepEqual(target.activeAssignment?.assignee, {
    userId: 'admin-user',
    displayName: 'Admin User',
    role: 'ADMIN',
    status: 'active'
  });
  assert.equal(target.activeAssignment?.assignedBy, null);
  assert.ok(target.activeAssignment?.assignmentId);
  assert.equal(target.activeAssignment?.id, target.activeAssignment?.assignmentId);
  assert.equal(target.activeAssignment?.auditId, target.activeAssignment?.assignmentId);
  assert.equal(target.activeAssignment?.assignmentAuditId, target.activeAssignment?.assignmentId);
  assert.ok(target.activeAssignment?.assignedAt);
});

test('admin reports accepts reportStatus/reportState/reportDecision aliases for status filtering', async () => {
  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('alias-status-reporter')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '5f5f5f5f-5f5f-4f5f-8f5f-5f5f5f5f5f5f',
      type: 'spam',
      reason: 'report status aliases should keep action-taken report visible.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-report-status-alias')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'Alias status filter regression coverage.',
      evidenceUrls: ['https://evidence.duel-feed.local/report-status-alias']
    })
  });
  assert.equal(reviewed.status, 200);

  for (const query of ['reportStatus=action_taken', 'reportState=action_taken', 'reportDecision=action_taken']) {
    const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?${query}&limit=50`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-status-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(filtered.status, 200);

    const filteredBody = (await filtered.json()) as {
      data: { items: Array<{ id: string; status: string }> };
    };
    assert.ok(filteredBody.data.items.some((item) => item.id === reportBody.data.id && item.status === 'action_taken'));
  }
});

test('admin reports rejects invalid reportState/reportDecision aliases with the report status validation reason', async () => {
  for (const query of ['reportState=queued', 'reportDecision=queued']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-status-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { details?: { reason?: string } } };
    assert.equal(body.error.details?.reason, 'invalid_report_status_filter');
  }
});

test('admin reports supports activeAssignedByUserId filter and cursor hash includes it', async () => {
  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('reporter-active-assigned-by')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '44444444-4444-4444-8444-444444444444',
      type: 'harassment',
      reason: 'active assigned-by filter needs a dedicated seeded report for queue search coverage.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const assigned = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-assigned-by-owner')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'admin-user',
      priority: 'normal',
      reason: 'active assigned-by filter should narrow queue results by assignment actor.'
    })
  });
  assert.equal(assigned.status, 200);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?activeAssignedByUserId=moderator-assigned-by-owner&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-assigned-by-owner')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string }> };
    meta: { nextCursor: string | null };
  };
  assert.ok(filteredBody.data.items.some((item) => item.id === reportBody.data.id));
  assert.ok(filteredBody.meta.nextCursor);

  const mismatch = await fetch(
    `${baseUrl}/api/v1/admin/reports?activeAssignedByUserId=someone-else&cursor=${encodeURIComponent(filteredBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-assigned-by-owner')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatch.status, 400);
  const mismatchBody = (await mismatch.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports rejects invalid targetId filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports?targetId=not-a-uuid`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-invalid-target-id')}`,
      'x-actor-role': 'MODERATOR'
    }
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_report_target_id_filter');
});

test('admin reports supports targetId filtering and cursor hash includes it', async () => {
  const included = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('target-id-filter-include')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '49494949-4949-4949-8494-494949494949',
      type: 'other',
      reason: 'targetId filter should include this report in the admin queue response.'
    })
  });
  assert.equal(included.status, 201);
  const includedBody = (await included.json()) as { data: { id: string } };

  const excluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('target-id-filter-exclude')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '59595959-5959-4959-8595-595959595959',
      type: 'other',
      reason: 'targetId filter should exclude this report from the narrowed admin queue response.'
    })
  });
  assert.equal(excluded.status, 201);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?targetId=49494949-4949-4949-8494-494949494949&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-target-id-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; targetId: string }> };
    meta: { nextCursor: string | null };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) => item.id === includedBody.data.id && item.targetId === '49494949-4949-4949-8494-494949494949'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.targetId !== '49494949-4949-4949-8494-494949494949'));
  assert.ok(filteredBody.meta.nextCursor);

  const mismatchedCursor = await fetch(
    `${baseUrl}/api/v1/admin/reports?targetId=59595959-5959-4959-8595-595959595959&cursor=${encodeURIComponent(filteredBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-target-id-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );

  assert.equal(mismatchedCursor.status, 400);
  const mismatchedCursorBody = (await mismatchedCursor.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchedCursorBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchedCursorBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports rejects invalid reportId/id filter', async () => {
  for (const query of ['reportId=not-a-uuid', 'id=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-id-filter-invalid')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400, query);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_report_id_filter');
  }
});

test('admin reports supports reportId/id filtering and cursor hash includes it', async () => {
  const included = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-id-filter-target')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '44444444-4444-4444-8444-444444444444',
      type: 'other',
      reason: 'report id filter should include this exact report only.'
    })
  });
  assert.equal(included.status, 201);
  const includedBody = (await included.json()) as { data: { id: string } };

  const excluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-id-filter-other')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '55555555-5555-4555-8555-555555555555',
      type: 'other',
      reason: 'report id filter should exclude this other report.'
    })
  });
  assert.equal(excluded.status, 201);

  for (const query of [`reportId=${includedBody.data.id}`, `id=${includedBody.data.id}`]) {
    const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?${query}&limit=1`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-id-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(filtered.status, 200, query);
    const filteredBody = (await filtered.json()) as {
      data: { items: Array<{ id: string }> };
      meta: { nextCursor: string | null };
    };

    assert.deepEqual(filteredBody.data.items.map((item) => item.id), [includedBody.data.id], query);
    assert.ok(filteredBody.meta.nextCursor, query);

    const mismatched = await fetch(
      `${baseUrl}/api/v1/admin/reports?reportId=00000000-0000-0000-0000-000000000999&cursor=${encodeURIComponent(filteredBody.meta.nextCursor!)}`,
      {
        headers: {
          authorization: `Bearer ${makeToken('moderator-report-id-filter')}`,
          'x-actor-role': 'MODERATOR'
        }
      }
    );
    assert.equal(mismatched.status, 400, query);
    const mismatchedBody = (await mismatched.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(mismatchedBody.error.code, 'VALIDATION_ERROR');
    assert.equal(mismatchedBody.error.details?.reason, 'cursor_filter_mismatch');
  }
});

test('admin reports rejects invalid subjectUserId/subjectId filter aliases', async () => {
  for (const query of ['subjectUserId=not-a-uuid', 'subjectId=not-a-uuid', 'reportSubjectId=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-subject-filter-invalid')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400, query);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_report_subject_user_id_filter');
  }
});

test('admin reports rejects invalid reporterUserId/reporterId filter aliases', async () => {
  for (const query of ['reporterUserId=not-a-uuid', 'reporterId=not-a-uuid', 'reportReporterId=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reporter-filter-invalid')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400, query);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_report_reporter_user_id_filter');
  }
});

test('admin reports supports subjectUserId filtering and cursor hash includes it', async () => {
  const included = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '45454545-4545-4545-8454-454545454545',
      type: 'other',
      reason: 'subject user filter should include this seeded self-owned report in admin queue search.'
    })
  });
  assert.equal(included.status, 201);
  const includedBody = (await included.json()) as { data: { id: string } };

  const excluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('reporter-subject-filter-other')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '46464646-4646-4646-8464-464646464646',
      type: 'other',
      reason: 'subject user filter should exclude this seeded report from a different subject user.'
    })
  });
  assert.equal(excluded.status, 201);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?subjectUserId=00000000-0000-0000-0000-000000000001&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-subject-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; subjectUserId: string | null }> };
    meta: { nextCursor: string | null };
  };
  assert.ok(
    filteredBody.data.items.some(
      (item) => item.id === includedBody.data.id && item.subjectUserId === '00000000-0000-0000-0000-000000000001'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.subjectUserId !== '00000000-0000-0000-0000-000000000001'));
  assert.ok(filteredBody.meta.nextCursor);

  const mismatch = await fetch(
    `${baseUrl}/api/v1/admin/reports?subjectUserId=someone-else&cursor=${encodeURIComponent(filteredBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-subject-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatch.status, 400);
  const mismatchBody = (await mismatch.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports resolves subjectUserId for character targets', async () => {
  const created = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('character-report-subject-check')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'character',
      targetId: '11111111-aaaa-4a7f-b6ef-f3db6af7ba20',
      type: 'other',
      reason: 'Character reports should carry the creator as subjectUserId for admin filtering.'
    })
  });
  assert.equal(created.status, 201);
  const createdBody = (await created.json()) as { data: { id: string } };

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?subjectUserId=00000000-0000-0000-0000-000000000001&targetType=character&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-character-subject-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; targetType: string; subjectUserId: string | null }> };
  };
  assert.ok(
    filteredBody.data.items.some(
      (item) =>
        item.id === createdBody.data.id &&
        item.targetType === 'character' &&
        item.subjectUserId === '00000000-0000-0000-0000-000000000001'
    )
  );
});

test('admin reports supports type filtering and cursor hash includes it', async () => {
  const included = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-type-filter-include')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '67676767-6767-4767-8767-676767676767',
      type: 'copyright',
      reason: 'report type filter should include this copyright report in the admin queue.'
    })
  });
  assert.equal(included.status, 201);
  const includedBody = (await included.json()) as { data: { id: string } };

  const excluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-type-filter-exclude')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '68686868-6868-4868-8868-686868686868',
      type: 'spam',
      reason: 'report type filter should exclude this spam report from the narrowed admin queue.'
    })
  });
  assert.equal(excluded.status, 201);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?type=copyright&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-report-type-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; type: string }> };
    meta: { nextCursor: string | null };
  };
  assert.ok(filteredBody.data.items.some((item) => item.id === includedBody.data.id && item.type === 'copyright'));
  assert.ok(!filteredBody.data.items.some((item) => item.type !== 'copyright'));
  assert.ok(filteredBody.meta.nextCursor);

  const mismatch = await fetch(
    `${baseUrl}/api/v1/admin/reports?type=spam&cursor=${encodeURIComponent(filteredBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-type-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatch.status, 400);
  const mismatchBody = (await mismatch.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports rejects invalid type filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports?type=phishing`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-report-type-invalid')}`,
      'x-actor-role': 'MODERATOR'
    }
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_report_type_filter');
});

test('admin reports accepts reportTargetType/reportTargetId/reportType aliases', async () => {
  const included = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-type-alias-include')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '69696969-6969-4969-8969-696969696969',
      type: 'copyright',
      reason: 'reportTargetType/reportTargetId/reportType aliases should include this copyright match report.'
    })
  });
  assert.equal(included.status, 201);
  const includedBody = (await included.json()) as { data: { id: string } };

  const excluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-type-alias-exclude')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '79797979-7979-4979-8979-797979797979',
      type: 'spam',
      reason: 'reportTargetType/reportTargetId/reportType aliases should exclude this spam comment report.'
    })
  });
  assert.equal(excluded.status, 201);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?reportTargetType=match&reportTargetId=69696969-6969-4969-8969-696969696969&reportType=copyright&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-type-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; targetType: string; targetId: string; type: string }> };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) =>
        item.id === includedBody.data.id &&
        item.targetType === 'match' &&
        item.targetId === '69696969-6969-4969-8969-696969696969' &&
        item.type === 'copyright'
    )
  );
  assert.ok(
    !filteredBody.data.items.some(
      (item) =>
        item.targetType !== 'match' || item.targetId !== '69696969-6969-4969-8969-696969696969' || item.type !== 'copyright'
    )
  );
});

test('admin reports supports reportReasonContains/reportReason aliases', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-report-reason-alias-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a',
      type: 'spam',
      reason: 'Unique alias breadcrumb for reportReasonContains regression coverage on admin report search'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  for (const query of ['reportReasonContains', 'reportReason']) {
    const filtered = await fetch(
      `${baseUrl}/api/v1/admin/reports?${query}=${encodeURIComponent('alias breadcrumb')}&limit=50`,
      {
        headers: {
          authorization: `Bearer ${makeToken('moderator-report-reason-alias-seed')}`,
          'x-actor-role': 'MODERATOR'
        }
      }
    );
    assert.equal(filtered.status, 200);
    const filteredBody = (await filtered.json()) as {
      data: { items: Array<{ id: string; reason: string }> };
    };
    assert.ok(
      filteredBody.data.items.some(
        (item) => item.id === seededBody.data.id && item.reason.includes('Unique alias breadcrumb')
      ),
      query
    );
    assert.ok(filteredBody.data.items.every((item) => item.reason.toLowerCase().includes('alias breadcrumb')), query);
  }
});

test('admin reports rejects empty reportReasonContains/reportReason alias filters', async () => {
  for (const query of ['reportReasonContains', 'reportReason']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}=%20%20`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-reason-alias-invalid')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400, query);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_report_reason_filter');
  }
});

test('admin reports supports reporterUserId filtering and cursor hash includes it', async () => {
  const included = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('reporter-filter-include')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '47474747-4747-4747-8474-474747474747',
      type: 'other',
      reason: 'reporter user filter should include this reporter in admin queue search.'
    })
  });
  assert.equal(included.status, 201);
  const includedBody = (await included.json()) as { data: { id: string } };

  const includedSecond = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('reporter-filter-include')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '47474747-4747-4747-8474-474747474748',
      type: 'spam',
      reason: 'reporter user filter should keep pagination active for the same reporter.'
    })
  });
  assert.equal(includedSecond.status, 201);

  const excluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('reporter-filter-exclude')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '48484848-4848-4848-8484-484848484848',
      type: 'other',
      reason: 'reporter user filter should exclude this reporter from the filtered admin queue.'
    })
  });
  assert.equal(excluded.status, 201);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?reporterUserId=reporter-filter-include&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-reporter-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; reporterUserId: string }> };
    meta: { nextCursor: string | null };
  };
  assert.ok(filteredBody.data.items.some((item) => item.id === includedBody.data.id && item.reporterUserId === 'reporter-filter-include'));
  assert.ok(!filteredBody.data.items.some((item) => item.reporterUserId !== 'reporter-filter-include'));
  assert.ok(filteredBody.meta.nextCursor);

  const mismatch = await fetch(
    `${baseUrl}/api/v1/admin/reports?reporterUserId=reporter-filter-exclude&cursor=${encodeURIComponent(filteredBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reporter-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatch.status, 400);
  const mismatchBody = (await mismatch.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports accepts reportSubjectUserId/reportSubjectId/reportReporterUserId/reportReporterId and subjectId/reporterId aliases for subject/reporter filters', async () => {
  const subjectIncluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-0000000000aa')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '47474747-4747-4747-8474-474747474749',
      type: 'other',
      reason: 'subjectId alias should match this seeded self-owned report.'
    })
  });
  assert.equal(subjectIncluded.status, 201);
  const subjectIncludedBody = (await subjectIncluded.json()) as { data: { id: string } };

  const reporterIncluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('reporter-id-alias-include')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '47474747-4747-4747-8474-474747474750',
      type: 'spam',
      reason: 'reporterId alias should match this seeded report row.'
    })
  });
  assert.equal(reporterIncluded.status, 201);
  const reporterIncludedBody = (await reporterIncluded.json()) as { data: { id: string } };

  const subjectFiltered = await fetch(
    `${baseUrl}/api/v1/admin/reports?subjectId=00000000-0000-0000-0000-0000000000aa&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-subject-id-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(subjectFiltered.status, 200);
  const subjectFilteredBody = (await subjectFiltered.json()) as {
    data: { items: Array<{ id: string; subjectUserId: string | null }> };
  };
  assert.ok(
    subjectFilteredBody.data.items.some(
      (item) => item.id === subjectIncludedBody.data.id && item.subjectUserId === '00000000-0000-0000-0000-0000000000aa'
    )
  );

  const reporterFiltered = await fetch(`${baseUrl}/api/v1/admin/reports?reporterId=reporter-id-alias-include&limit=50`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-reporter-id-alias')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(reporterFiltered.status, 200);
  const reporterFilteredBody = (await reporterFiltered.json()) as {
    data: { items: Array<{ id: string; reporterUserId: string }> };
  };
  assert.ok(
    reporterFilteredBody.data.items.some(
      (item) => item.id === reporterIncludedBody.data.id && item.reporterUserId === 'reporter-id-alias-include'
    )
  );

  const explicitSubjectFiltered = await fetch(
    `${baseUrl}/api/v1/admin/reports?reportSubjectUserId=00000000-0000-0000-0000-0000000000aa&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-subject-user-id-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(explicitSubjectFiltered.status, 200);
  const explicitSubjectFilteredBody = (await explicitSubjectFiltered.json()) as {
    data: { items: Array<{ id: string; subjectUserId: string | null }> };
  };
  assert.ok(
    explicitSubjectFilteredBody.data.items.some(
      (item) => item.id === subjectIncludedBody.data.id && item.subjectUserId === '00000000-0000-0000-0000-0000000000aa'
    )
  );

  const explicitReporterFiltered = await fetch(
    `${baseUrl}/api/v1/admin/reports?reportReporterUserId=reporter-id-alias-include&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-reporter-user-id-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(explicitReporterFiltered.status, 200);
  const explicitReporterFilteredBody = (await explicitReporterFiltered.json()) as {
    data: { items: Array<{ id: string; reporterUserId: string }> };
  };
  assert.ok(
    explicitReporterFilteredBody.data.items.some(
      (item) => item.id === reporterIncludedBody.data.id && item.reporterUserId === 'reporter-id-alias-include'
    )
  );

  const explicitSubjectIdFiltered = await fetch(
    `${baseUrl}/api/v1/admin/reports?reportSubjectId=00000000-0000-0000-0000-0000000000aa&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-subject-id-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(explicitSubjectIdFiltered.status, 200);
  const explicitSubjectIdFilteredBody = (await explicitSubjectIdFiltered.json()) as {
    data: { items: Array<{ id: string; subjectUserId: string | null }> };
  };
  assert.ok(
    explicitSubjectIdFilteredBody.data.items.some(
      (item) => item.id === subjectIncludedBody.data.id && item.subjectUserId === '00000000-0000-0000-0000-0000000000aa'
    )
  );

  const explicitReporterIdFiltered = await fetch(
    `${baseUrl}/api/v1/admin/reports?reportReporterId=reporter-id-alias-include&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-reporter-id-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(explicitReporterIdFiltered.status, 200);
  const explicitReporterIdFilteredBody = (await explicitReporterIdFiltered.json()) as {
    data: { items: Array<{ id: string; reporterUserId: string }> };
  };
  assert.ok(
    explicitReporterIdFilteredBody.data.items.some(
      (item) => item.id === reporterIncludedBody.data.id && item.reporterUserId === 'reporter-id-alias-include'
    )
  );
});

test('admin reports list supports active assignee + priority filtering', async () => {
  const firstReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-assignee-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '44444444-4444-4444-8444-444444444444',
      type: 'other',
      reason: 'active assignment assignee filter should include this seeded report.'
    })
  });
  assert.equal(firstReport.status, 201);
  const firstReportBody = (await firstReport.json()) as { data: { id: string } };

  const secondReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-assignee-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '55555555-5555-4555-8555-555555555555',
      type: 'other',
      reason: 'active assignment assignee filter should exclude this other seeded report.'
    })
  });
  assert.equal(secondReport.status, 201);
  const secondReportBody = (await secondReport.json()) as { data: { id: string } };

  const assignFirst = await fetch(`${baseUrl}/api/v1/admin/reports/${firstReportBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-assignee-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'admin-user',
      priority: 'high',
      reason: 'Seed assignment for admin-user assignee filtering regression.'
    })
  });
  assert.equal(assignFirst.status, 200);

  const assignSecond = await fetch(`${baseUrl}/api/v1/admin/reports/${secondReportBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-assignee-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'normal',
      reason: 'Seed assignment for moderator-user assignee filtering regression.'
    })
  });
  assert.equal(assignSecond.status, 200);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=open&targetType=match&activeAssigneeUserId=admin-user&activePriority=high&limit=50`,
    {
    headers: {
      authorization: `Bearer ${makeToken('moderator-assignee-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; activeAssignment: null | { assigneeUserId: string; priority: string } }> };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.activeAssignment?.assigneeUserId === 'admin-user' &&
        item.activeAssignment?.priority === 'high'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.id === secondReportBody.data.id));
});

test('admin reports accepts active assignment aliases for assignee/assigner shorthand ids/priority/reason filters', async () => {
  const included = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-active-assignment-alias-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '67676767-6767-4676-8676-676767676767',
      type: 'other',
      reason: 'active assignment alias filter should include this seeded report in the admin queue.'
    })
  });
  assert.equal(included.status, 201);
  const includedBody = (await included.json()) as { data: { id: string } };

  const excluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-active-assignment-alias-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '68686868-6868-4868-8868-686868686868',
      type: 'other',
      reason: 'active assignment alias filter should exclude this differently assigned seeded report.'
    })
  });
  assert.equal(excluded.status, 201);
  const excludedBody = (await excluded.json()) as { data: { id: string } };

  const assignIncluded = await fetch(`${baseUrl}/api/v1/admin/reports/${includedBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-active-assignment-alias')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'alias-assignee-user',
      priority: 'high',
      reason: 'Alias queue breadcrumb for assignment search.'
    })
  });
  assert.equal(assignIncluded.status, 200);

  const assignExcluded = await fetch(`${baseUrl}/api/v1/admin/reports/${excludedBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-active-assignment-alias-other')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'other-assignee-user',
      priority: 'normal',
      reason: 'Different assignment breadcrumb for alias exclusion coverage.'
    })
  });
  assert.equal(assignExcluded.status, 200);

  for (const query of ['assignmentReasonContains', 'activeAssignmentReason', 'assignmentReason']) {
    const filtered = await fetch(
      `${baseUrl}/api/v1/admin/reports?assigneeId=alias-assignee-user&assignedById=moderator-active-assignment-alias&priority=high&${query}=${encodeURIComponent('queue breadcrumb')}&limit=50`,
      {
        headers: {
          authorization: `Bearer ${makeToken('moderator-active-assignment-alias')}`,
          'x-actor-role': 'MODERATOR'
        }
      }
    );
    assert.equal(filtered.status, 200, query);
    const filteredBody = (await filtered.json()) as {
      data: {
        items: Array<{
          id: string;
          activeAssignment: null | { assigneeUserId: string; assignedByUserId: string; priority: string; reason: string };
        }>;
      };
    };

    assert.ok(
      filteredBody.data.items.some(
        (item) =>
          item.id === includedBody.data.id &&
          item.activeAssignment?.assigneeUserId === 'alias-assignee-user' &&
          item.activeAssignment?.assignedByUserId === 'moderator-active-assignment-alias' &&
          item.activeAssignment?.priority === 'high' &&
          item.activeAssignment?.reason === 'Alias queue breadcrumb for assignment search.'
      ),
      query
    );
    assert.ok(!filteredBody.data.items.some((item) => item.id === excludedBody.data.id), query);
  }
});

test('admin reports supports active assignment reason filtering and cursor hash includes it', async () => {
  const included = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-active-assignment-reason-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '76767676-7676-4676-8676-767676767676',
      type: 'other',
      reason: 'active assignment reason filter should include this seeded report in the admin queue.'
    })
  });
  assert.equal(included.status, 201);
  const includedBody = (await included.json()) as { data: { id: string } };

  const excluded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-active-assignment-reason-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '86868686-8686-4868-8868-868686868686',
      type: 'other',
      reason: 'active assignment reason filter should exclude this differently assigned seeded report.'
    })
  });
  assert.equal(excluded.status, 201);
  const excludedBody = (await excluded.json()) as { data: { id: string } };

  const assignIncluded = await fetch(`${baseUrl}/api/v1/admin/reports/${includedBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-active-assignment-reason')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'admin-user',
      priority: 'high',
      reason: 'Fraud ring escalation breadcrumb for reason-based queue narrowing.'
    })
  });
  assert.equal(assignIncluded.status, 200);

  const assignExcluded = await fetch(`${baseUrl}/api/v1/admin/reports/${excludedBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-active-assignment-reason')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'admin-user',
      priority: 'high',
      reason: 'Completely different queue breadcrumb for exclusion coverage.'
    })
  });
  assert.equal(assignExcluded.status, 200);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?activeAssignmentReasonContains=${encodeURIComponent('escalation breadcrumb')}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-active-assignment-reason')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; activeAssignment: null | { reason: string } }> };
    meta: { nextCursor: string | null };
  };
  assert.ok(
    filteredBody.data.items.some(
      (item) =>
        item.id === includedBody.data.id &&
        item.activeAssignment?.reason === 'Fraud ring escalation breadcrumb for reason-based queue narrowing.'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.id === excludedBody.data.id));
  assert.ok(filteredBody.meta.nextCursor);

  const mismatch = await fetch(
    `${baseUrl}/api/v1/admin/reports?activeAssignmentReasonContains=${encodeURIComponent('different queue breadcrumb')}&cursor=${encodeURIComponent(filteredBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-active-assignment-reason')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatch.status, 400);
  const mismatchBody = (await mismatch.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports rejects empty active assignment reason aliases', async () => {
  for (const query of ['activeAssignmentReasonContains', 'activeAssignmentReason', 'assignmentReason']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}=%20%20`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-active-assignment-reason-invalid')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400, query);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_report_active_assignment_reason_filter');
  }
});

test('admin reports rejects invalid active priority filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports?activePriority=urgent`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-priority-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_report_active_priority_filter');
});

test('admin reports list supports latest review decision filtering', async () => {
  const dismissedReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-filter-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '66666666-6666-4666-8666-666666666666',
      type: 'other',
      reason: 'latest review decision filter should include this dismissed review seed.'
    })
  });
  assert.equal(dismissedReport.status, 201);
  const dismissedReportBody = (await dismissedReport.json()) as { data: { id: string } };

  const escalatedReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-filter-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '77777777-7777-4777-8777-777777777777',
      type: 'other',
      reason: 'latest review decision filter should exclude this escalated review seed.'
    })
  });
  assert.equal(escalatedReport.status, 201);
  const escalatedReportBody = (await escalatedReport.json()) as { data: { id: string } };

  const dismissedReview = await fetch(`${baseUrl}/api/v1/admin/reports/${dismissedReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Dismissed after manual moderator review for latest decision filtering coverage.'
    })
  });
  assert.equal(dismissedReview.status, 200);

  const escalatedReview = await fetch(`${baseUrl}/api/v1/admin/reports/${escalatedReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'escalated',
      note: 'Escalated after manual moderator review for latest decision filtering coverage.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/review-filter/escalated']
    })
  });
  assert.equal(escalatedReview.status, 200);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&limit=50`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { decision: string } }> };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) => item.id === dismissedReportBody.data.id && item.latestReview?.decision === 'dismissed'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.id === escalatedReportBody.data.id));
});

test('admin reports supports latest review action filtering', async () => {
  const limitedReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-action-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '99999999-9999-4999-8999-999999999991',
      type: 'other',
      reason: 'latest review action filter should include this limited report seed.'
    })
  });
  assert.equal(limitedReport.status, 201);
  const limitedReportBody = (await limitedReport.json()) as { data: { id: string } };

  const hiddenReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-action-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '99999999-9999-4999-8999-999999999992',
      type: 'other',
      reason: 'latest review action filter should exclude this hidden report seed.'
    })
  });
  assert.equal(hiddenReport.status, 201);
  const hiddenReportBody = (await hiddenReport.json()) as { data: { id: string } };

  const limitedReview = await fetch(`${baseUrl}/api/v1/admin/reports/${limitedReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-action-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Limited after moderator review so latest review action filtering has a target.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/review-action/limit']
    })
  });
  assert.equal(limitedReview.status, 200);

  const hiddenReview = await fetch(`${baseUrl}/api/v1/admin/reports/${hiddenReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-action-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'Hidden after moderator review so latest review action filtering excludes it.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/review-action/hide']
    })
  });
  assert.equal(hiddenReview.status, 200);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?latestReviewAction=limit&limit=50`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-action-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { decision: string; action: string | null } }> };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) => item.id === limitedReportBody.data.id && item.latestReview?.decision === 'action_taken' && item.latestReview?.action === 'limit'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.id === hiddenReportBody.data.id));
});

test('admin reports latestReview summary exposes review/action/reviewer/time aliases', async () => {
  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-latest-review-summary-alias-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: 'abababab-1111-4aba-8aba-abababababab',
      type: 'harassment',
      reason: 'latestReview summary should expose review field aliases for admin queue consumers.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-report-latest-review-summary-alias')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'Expose latestReview review aliases in admin reports summary.',
      evidenceUrls: ['https://cdn.duel-feed.test/evidence/report-latest-review-summary-alias.png']
    })
  });
  assert.equal(reviewed.status, 200);

  const response = await fetch(`${baseUrl}/api/v1/admin/reports?reportId=${reportBody.data.id}&limit=50`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-report-latest-review-summary-alias')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    data: {
      items: Array<{
        id: string;
        latestReview:
          | null
          | {
              id: string;
              reviewId: string;
              latestReviewId: string;
              auditId: string;
              reviewAuditId: string;
              reviewAudit: string;
              latestReviewAuditId: string;
              latestReviewAudit: string;
              latestAuditId: string;
              latestAudit: string;
              decision: string;
              reviewDecision: string;
              reviewStatus: string;
              reviewState: string;
              latestDecision: string;
              latestStatus: string;
              latestState: string;
              action: string | null;
              reviewAction: string | null;
              latestAction: string | null;
              reviewerUserId: string;
              reviewerId: string;
              reviewerUser: string;
              reviewer: string;
              reviewedByUserId: string;
              reviewedById: string;
              reviewedByUser: string;
              reviewedBy: string;
              createdAt: string;
              reviewCreatedAt: string;
              reviewCreated: string;
              latestReviewCreatedAt: string;
              latestReviewCreated: string;
              latestCreatedAt: string;
              latestCreated: string;
              reviewedAt: string;
              reviewReviewedAt: string;
              reviewReviewed: string;
              latestReviewedAt: string;
              latestReviewed: string;
              latestReviewAt: string;
              latestReviewReviewedAt: string;
              latestReviewReviewed: string;
            };
      }>;
    };
  };

  const item = body.data.items.find((entry) => entry.id === reportBody.data.id);
  assert.ok(item?.latestReview);
  assert.equal(item?.latestReview?.reviewId, item?.latestReview?.id);
  assert.equal(item?.latestReview?.latestReviewId, item?.latestReview?.id);
  assert.equal(item?.latestReview?.auditId, item?.latestReview?.id);
  assert.equal(item?.latestReview?.reviewAuditId, item?.latestReview?.id);
  assert.equal(item?.latestReview?.reviewAudit, item?.latestReview?.id);
  assert.equal(item?.latestReview?.latestReviewAuditId, item?.latestReview?.id);
  assert.equal(item?.latestReview?.latestReviewAudit, item?.latestReview?.id);
  assert.equal(item?.latestReview?.latestAuditId, item?.latestReview?.id);
  assert.equal(item?.latestReview?.latestAudit, item?.latestReview?.id);
  assert.equal(item?.latestReview?.decision, 'action_taken');
  assert.equal(item?.latestReview?.reviewDecision, 'action_taken');
  assert.equal(item?.latestReview?.reviewStatus, 'action_taken');
  assert.equal(item?.latestReview?.reviewState, 'action_taken');
  assert.equal(item?.latestReview?.latestDecision, 'action_taken');
  assert.equal(item?.latestReview?.latestStatus, 'action_taken');
  assert.equal(item?.latestReview?.latestState, 'action_taken');
  assert.equal(item?.latestReview?.action, 'hide');
  assert.equal(item?.latestReview?.reviewAction, 'hide');
  assert.equal(item?.latestReview?.latestAction, 'hide');
  assert.equal(item?.latestReview?.reviewerUserId, 'moderator-report-latest-review-summary-alias');
  assert.equal(item?.latestReview?.reviewerId, 'moderator-report-latest-review-summary-alias');
  assert.equal(item?.latestReview?.reviewerUser, 'moderator-report-latest-review-summary-alias');
  assert.equal(item?.latestReview?.reviewer, 'moderator-report-latest-review-summary-alias');
  assert.equal(item?.latestReview?.reviewedByUserId, 'moderator-report-latest-review-summary-alias');
  assert.equal(item?.latestReview?.reviewedById, 'moderator-report-latest-review-summary-alias');
  assert.equal(item?.latestReview?.reviewedByUser, 'moderator-report-latest-review-summary-alias');
  assert.equal(item?.latestReview?.reviewedBy, 'moderator-report-latest-review-summary-alias');
  assert.equal(item?.latestReview?.reviewCreatedAt, item?.latestReview?.createdAt);
  assert.equal(item?.latestReview?.reviewCreated, item?.latestReview?.createdAt);
  assert.equal(item?.latestReview?.latestReviewCreatedAt, item?.latestReview?.createdAt);
  assert.equal(item?.latestReview?.latestReviewCreated, item?.latestReview?.createdAt);
  assert.equal(item?.latestReview?.latestCreatedAt, item?.latestReview?.createdAt);
  assert.equal(item?.latestReview?.latestCreated, item?.latestReview?.createdAt);
  assert.equal(item?.latestReview?.reviewReviewedAt, item?.latestReview?.reviewedAt);
  assert.equal(item?.latestReview?.reviewReviewed, item?.latestReview?.reviewedAt);
  assert.equal(item?.latestReview?.latestReviewedAt, item?.latestReview?.reviewedAt);
  assert.equal(item?.latestReview?.latestReviewed, item?.latestReview?.reviewedAt);
  assert.equal(item?.latestReview?.latestReviewAt, item?.latestReview?.reviewedAt);
  assert.equal(item?.latestReview?.latestReviewReviewedAt, item?.latestReview?.reviewedAt);
  assert.equal(item?.latestReview?.latestReviewReviewed, item?.latestReview?.reviewedAt);
});

test('admin reports accepts latestDecision/latestStatus/latestState/latestReviewStatus/latestReviewState/reviewStatus/reviewState aliases for latest review decision filtering', async () => {
  const dismissedReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-decision-alias-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaa1',
      type: 'harassment',
      reason: 'reviewDecision alias should include this dismissed report seed.'
    })
  });
  assert.equal(dismissedReport.status, 201);
  const dismissedReportBody = (await dismissedReport.json()) as { data: { id: string } };

  const escalatedReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-decision-alias-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaa2',
      type: 'harassment',
      reason: 'reviewDecision alias should exclude this escalated report seed.'
    })
  });
  assert.equal(escalatedReport.status, 201);
  const escalatedReportBody = (await escalatedReport.json()) as { data: { id: string } };

  const dismissedReview = await fetch(`${baseUrl}/api/v1/admin/reports/${dismissedReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-decision-alias')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'reviewDecision alias breadcrumb for dismissed latest review filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/review-decision-alias/dismissed']
    })
  });
  assert.equal(dismissedReview.status, 200);

  const escalatedReview = await fetch(`${baseUrl}/api/v1/admin/reports/${escalatedReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-decision-alias')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'escalated',
      note: 'reviewDecision alias exclusion breadcrumb for escalated latest review filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/review-decision-alias/escalated']
    })
  });
  assert.equal(escalatedReview.status, 200);

  for (const query of [
    'reviewDecision=dismissed',
    'reviewStatus=dismissed',
    'reviewState=dismissed',
    'latestDecision=dismissed',
    'latestStatus=dismissed',
    'latestState=dismissed',
    'latestReviewStatus=dismissed',
    'latestReviewState=dismissed'
  ]) {
    const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?${query}&limit=50`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-decision-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(filtered.status, 200);
    const filteredBody = (await filtered.json()) as {
      data: { items: Array<{ id: string; latestReview: null | { decision: string } }> };
    };

    assert.ok(
      filteredBody.data.items.some(
        (item) => item.id === dismissedReportBody.data.id && item.latestReview?.decision === 'dismissed'
      )
    );
    assert.ok(!filteredBody.data.items.some((item) => item.id === escalatedReportBody.data.id));
  }
});

test('admin reports rejects invalid latest review decision filter aliases', async () => {
  for (const query of [
    'reviewDecision=queued',
    'reviewStatus=queued',
    'reviewState=queued',
    'latestDecision=queued',
    'latestStatus=queued',
    'latestState=queued',
    'latestReviewStatus=queued',
    'latestReviewState=queued'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-filter-invalid')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_report_latest_review_decision_filter');
  }
});


test('admin reports rejects invalid latest review id filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports?latestReviewId=not-a-uuid`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-invalid-review-id')}`,
      'x-actor-role': 'MODERATOR'
    }
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_report_latest_review_id_filter');
});

test('admin reports accepts latestReview/reviewId aliases for latestReviewId filtering', async () => {
  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-id-alias-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '6a6a6a6a-6a6a-4a6a-8a6a-6a6a6a6a6a6a',
      type: 'other',
      reason: 'reviewId alias should match the latest moderator review for admin report list.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const review = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-id-alias')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Seed reviewId alias coverage for admin report queue filtering.'
    })
  });
  assert.equal(review.status, 200);

  const reviews = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/reviews`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-id-alias')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(reviews.status, 200);
  const reviewsBody = (await reviews.json()) as { data: { items: Array<{ reviewId: string }> } };
  const reviewId = reviewsBody.data.items.at(-1)?.reviewId;
  assert.ok(reviewId);

  for (const query of [`latestReview=${reviewId}`, `reviewId=${reviewId}`]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-id-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      data: { items: Array<{ id: string; latestReview: null | { id: string } }> };
    };
    assert.ok(body.data.items.some((item) => item.id === reportBody.data.id && item.latestReview?.id === reviewId));
  }
});

test('admin reports rejects invalid latestReview/reviewId alias filters', async () => {
  for (const query of ['latestReview=not-a-uuid', 'reviewId=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-id-alias-invalid')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_report_latest_review_id_filter');
  }
});

test('admin reports rejects invalid latest review audit id filters and aliases', async () => {
  for (const query of [
    'latestReviewAuditId=not-a-uuid',
    'latestReviewAudit=not-a-uuid',
    'latestAuditId=not-a-uuid',
    'latestAudit=not-a-uuid',
    'reviewAuditId=not-a-uuid'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-invalid-review-audit-id')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400, query);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_report_latest_review_audit_id_filter');
  }
});

test('admin reports accepts reviewAction/latestAction aliases for latest review action filtering', async () => {
  const hiddenReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-action-alias-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbb1',
      type: 'other',
      reason: 'reviewAction alias should include this hidden report seed.'
    })
  });
  assert.equal(hiddenReport.status, 201);
  const hiddenReportBody = (await hiddenReport.json()) as { data: { id: string } };

  const limitedReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-action-alias-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbb2',
      type: 'other',
      reason: 'reviewAction alias should exclude this limited report seed.'
    })
  });
  assert.equal(limitedReport.status, 201);
  const limitedReportBody = (await limitedReport.json()) as { data: { id: string } };

  const hiddenReview = await fetch(`${baseUrl}/api/v1/admin/reports/${hiddenReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-action-alias')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'reviewAction alias breadcrumb for hidden latest review filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/review-action-alias/hide']
    })
  });
  assert.equal(hiddenReview.status, 200);

  const limitedReview = await fetch(`${baseUrl}/api/v1/admin/reports/${limitedReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-action-alias')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'reviewAction alias exclusion breadcrumb for limited latest review filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/review-action-alias/limit']
    })
  });
  assert.equal(limitedReview.status, 200);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?latestAction=hide&limit=50`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-action-alias')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { decision: string; action: string | null } }> };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) => item.id === hiddenReportBody.data.id && item.latestReview?.decision === 'action_taken' && item.latestReview?.action === 'hide'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.id === limitedReportBody.data.id));

  const reviewActionAlias = await fetch(`${baseUrl}/api/v1/admin/reports?reviewAction=hide&limit=50`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-action-alias')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(reviewActionAlias.status, 200);
  const reviewActionAliasBody = (await reviewActionAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { decision: string; action: string | null } }> };
  };

  assert.ok(
    reviewActionAliasBody.data.items.some(
      (item) => item.id === hiddenReportBody.data.id && item.latestReview?.decision === 'action_taken' && item.latestReview?.action === 'hide'
    )
  );
  assert.ok(!reviewActionAliasBody.data.items.some((item) => item.id === limitedReportBody.data.id));
});

test('admin reports rejects invalid latest review action filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports?reviewAction=ban`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-action-filter-invalid')}`,
      'x-actor-role': 'MODERATOR'
    }
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_report_latest_review_action_filter');
});

test('admin reports supports latest review reviewer filtering', async () => {
  const firstReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-reviewer-filter-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '12121212-1212-4212-8212-121212121212',
      type: 'other',
      reason: 'latest review reviewer filter should include this moderator-owned review seed.'
    })
  });
  assert.equal(firstReport.status, 201);
  const firstReportBody = (await firstReport.json()) as { data: { id: string } };

  const secondReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-reviewer-filter-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '34343434-3434-4434-8434-343434343434',
      type: 'other',
      reason: 'latest review reviewer filter should exclude this second moderator review seed.'
    })
  });
  assert.equal(secondReport.status, 201);
  const secondReportBody = (await secondReport.json()) as { data: { id: string } };

  const firstReview = await fetch(`${baseUrl}/api/v1/admin/reports/${firstReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-reviewer-filter-1')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'First moderator review seeds reviewer filter coverage for admin reports list.'
    })
  });
  assert.equal(firstReview.status, 200);

  const secondReview = await fetch(`${baseUrl}/api/v1/admin/reports/${secondReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-reviewer-filter-2')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Second moderator review seeds reviewer filter exclusion coverage for admin reports list.'
    })
  });
  assert.equal(secondReview.status, 200);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewReviewerUserId=moderator-reviewer-filter-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reviewer-filter-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-reviewer-filter-1'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.id === secondReportBody.data.id));
});

test('admin reports accepts reviewedByUserId alias for latest review reviewer filtering', async () => {
  const firstReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-reviewed-by-alias-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '12341234-1234-4234-8234-123412341234',
      type: 'other',
      reason: 'reviewedByUserId alias should include this moderator-owned latest review seed.'
    })
  });
  assert.equal(firstReport.status, 201);
  const firstReportBody = (await firstReport.json()) as { data: { id: string } };

  const secondReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-reviewed-by-alias-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '56785678-5678-4678-8678-567856785678',
      type: 'other',
      reason: 'reviewedByUserId alias should exclude this second moderator latest review seed.'
    })
  });
  assert.equal(secondReport.status, 201);
  const secondReportBody = (await secondReport.json()) as { data: { id: string } };

  const firstReview = await fetch(`${baseUrl}/api/v1/admin/reports/${firstReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-reviewed-by-alias-1')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'reviewedByUserId alias coverage for admin report queue filtering.'
    })
  });
  assert.equal(firstReview.status, 200);

  const secondReview = await fetch(`${baseUrl}/api/v1/admin/reports/${secondReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-reviewed-by-alias-2')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'reviewedByUserId alias exclusion coverage for admin report queue filtering.'
    })
  });
  assert.equal(secondReview.status, 200);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&reviewedByUserId=moderator-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.id === secondReportBody.data.id));
});

test('admin reports accepts reviewReviewer*/reviewReviewedBy* aliases for latest review reviewer filtering', async () => {
  const firstReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-reviewer-alias-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '19191919-1919-4919-8919-191919191919',
      type: 'other',
      reason: 'reviewReviewer* aliases should include this moderator-owned latest review seed.'
    })
  });
  assert.equal(firstReport.status, 201);
  const firstReportBody = (await firstReport.json()) as { data: { id: string } };

  const secondReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-reviewer-alias-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '29292929-2929-4929-8929-292929292929',
      type: 'other',
      reason: 'reviewReviewedBy* aliases should exclude this second moderator latest review seed.'
    })
  });
  assert.equal(secondReport.status, 201);
  const secondReportBody = (await secondReport.json()) as { data: { id: string } };

  const firstReview = await fetch(`${baseUrl}/api/v1/admin/reports/${firstReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-reviewer-alias-1')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'reviewReviewer* alias coverage for admin report queue filtering.'
    })
  });
  assert.equal(firstReview.status, 200);

  const secondReview = await fetch(`${baseUrl}/api/v1/admin/reports/${secondReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-reviewer-alias-2')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'reviewReviewedBy* alias exclusion coverage for admin report queue filtering.'
    })
  });
  assert.equal(secondReview.status, 200);

  for (const query of [
    'reviewReviewerUserId=moderator-review-reviewer-alias-1',
    'reviewReviewerUser=moderator-review-reviewer-alias-1',
    'reviewReviewerId=moderator-review-reviewer-alias-1',
    'reviewReviewer=moderator-review-reviewer-alias-1',
    'reviewReviewedByUserId=moderator-review-reviewer-alias-1',
    'reviewReviewedByUser=moderator-review-reviewer-alias-1',
    'reviewReviewedById=moderator-review-reviewer-alias-1',
    'reviewReviewedBy=moderator-review-reviewer-alias-1',
    'latestReviewUserId=moderator-review-reviewer-alias-1',
    'latestReviewUser=moderator-review-reviewer-alias-1',
    'latestReviewReviewedUserId=moderator-review-reviewer-alias-1',
    'latestReviewReviewedUser=moderator-review-reviewer-alias-1',
    'latestUserId=moderator-review-reviewer-alias-1',
    'latestUser=moderator-review-reviewer-alias-1',
    'latestReviewedUserId=moderator-review-reviewer-alias-1',
    'latestReviewedUser=moderator-review-reviewer-alias-1',
    'reviewUserId=moderator-review-reviewer-alias-1',
    'reviewUser=moderator-review-reviewer-alias-1'
  ]) {
    const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&${query}&limit=50`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-reviewer-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(filtered.status, 200);
    const filteredBody = (await filtered.json()) as {
      data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
    };

    assert.ok(
      filteredBody.data.items.some(
        (item) =>
          item.id === firstReportBody.data.id &&
          item.latestReview?.decision === 'dismissed' &&
          item.latestReview?.reviewerUserId === 'moderator-review-reviewer-alias-1'
      ),
      `expected ${query} to include the seeded report`
    );
    assert.ok(
      !filteredBody.data.items.some((item) => item.id === secondReportBody.data.id),
      `expected ${query} to exclude the non-matching report`
    );
  }
});

test('admin reports accepts latestReviewReviewer*/latestReviewReviewedBy*/latestReviewer*/latestReviewedBy* aliases (including *User shorthands) for latest review reviewer filtering', async () => {
  const firstReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-latest-reviewed-by-alias-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '76127612-7612-4761-8761-761276127612',
      type: 'other',
      reason: 'latestReviewedBy* aliases should include this moderator-owned latest review seed.'
    })
  });
  assert.equal(firstReport.status, 201);
  const firstReportBody = (await firstReport.json()) as { data: { id: string } };

  const secondReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-latest-reviewed-by-alias-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '86238623-8623-4862-8862-862386238623',
      type: 'other',
      reason: 'latestReviewedBy* aliases should exclude this second moderator latest review seed.'
    })
  });
  assert.equal(secondReport.status, 201);
  const secondReportBody = (await secondReport.json()) as { data: { id: string } };

  const firstReview = await fetch(`${baseUrl}/api/v1/admin/reports/${firstReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'latestReviewedByUserId alias coverage for admin report queue filtering.'
    })
  });
  assert.equal(firstReview.status, 200);

  const secondReview = await fetch(`${baseUrl}/api/v1/admin/reports/${secondReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-2')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'latestReviewedById alias exclusion coverage for admin report queue filtering.'
    })
  });
  assert.equal(secondReview.status, 200);

  const filteredByUserIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewedByUserId=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByUserIdAlias.status, 200);
  const filteredByUserIdAliasBody = (await filteredByUserIdAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  assert.ok(
    filteredByUserIdAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByUserIdAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  const filteredByLatestReviewReviewerIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewReviewerId=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewReviewerIdAlias.status, 200);
  const filteredByLatestReviewReviewerIdAliasBody = (await filteredByLatestReviewReviewerIdAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewReviewerAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewReviewer=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewReviewerAlias.status, 200);
  const filteredByLatestReviewReviewerAliasBody = (await filteredByLatestReviewReviewerAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewReviewedByUserIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewReviewedByUserId=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewReviewedByUserIdAlias.status, 200);
  const filteredByLatestReviewReviewedByUserIdAliasBody = (await filteredByLatestReviewReviewedByUserIdAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewReviewedByIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewReviewedById=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewReviewedByIdAlias.status, 200);
  const filteredByLatestReviewReviewedByIdAliasBody = (await filteredByLatestReviewReviewedByIdAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewReviewedByUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewReviewedByUser=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewReviewedByUserAlias.status, 200);
  const filteredByLatestReviewReviewedByUserAliasBody = (await filteredByLatestReviewReviewedByUserAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewReviewedByAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewReviewedBy=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewReviewedByAlias.status, 200);
  const filteredByLatestReviewReviewedByAliasBody = (await filteredByLatestReviewReviewedByAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewerUserIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewerUserId=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewerUserIdAlias.status, 200);
  const filteredByLatestReviewerUserIdAliasBody = (await filteredByLatestReviewerUserIdAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewerIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewerId=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewerIdAlias.status, 200);
  const filteredByLatestReviewerIdAliasBody = (await filteredByLatestReviewerIdAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewerUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewerUser=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewerUserAlias.status, 200);
  const filteredByLatestReviewerUserAliasBody = (await filteredByLatestReviewerUserAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewerAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewer=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewerAlias.status, 200);
  const filteredByLatestReviewerAliasBody = (await filteredByLatestReviewerAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewedById=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByIdAlias.status, 200);
  const filteredByIdAliasBody = (await filteredByIdAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  const filteredByLatestReviewedByAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewedBy=moderator-latest-reviewed-by-alias-1&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-by-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filteredByLatestReviewedByAlias.status, 200);
  const filteredByLatestReviewedByAliasBody = (await filteredByLatestReviewedByAlias.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewerUserId: string; decision: string } }> };
  };

  assert.ok(
    filteredByLatestReviewReviewerIdAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewReviewerIdAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByLatestReviewReviewerAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewReviewerAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByLatestReviewReviewedByUserIdAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewReviewedByUserIdAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByLatestReviewReviewedByIdAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewReviewedByIdAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByLatestReviewReviewedByUserAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewReviewedByUserAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByLatestReviewReviewedByAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewReviewedByAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByLatestReviewerUserIdAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewerUserIdAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByLatestReviewerIdAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewerIdAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByLatestReviewerUserAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewerUserAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByLatestReviewerAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewerAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));

  assert.ok(
    filteredByIdAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByIdAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));
  assert.ok(
    filteredByLatestReviewedByAliasBody.data.items.some(
      (item) =>
        item.id === firstReportBody.data.id &&
        item.latestReview?.decision === 'dismissed' &&
        item.latestReview?.reviewerUserId === 'moderator-latest-reviewed-by-alias-1'
    )
  );
  assert.ok(!filteredByLatestReviewedByAliasBody.data.items.some((item) => item.id === secondReportBody.data.id));
});

test('admin reports accepts reviewedFrom/reviewedTo aliases for latest review date-range filtering', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-reviewed-at-alias-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '91019101-9101-4910-8910-910191019101',
      type: 'other',
      reason: 'reviewedFrom/reviewedTo aliases should match the latest moderator review timestamp.'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-reviewed-at-alias')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'reviewedFrom/reviewedTo alias coverage for latest review date windows.'
    })
  });
  assert.equal(reviewed.status, 200);
  const reviewedBody = (await reviewed.json()) as { data: { updatedAt: string } };

  const reviewedFrom = new Date(new Date(reviewedBody.data.updatedAt).getTime() - 1_000).toISOString();
  const reviewedTo = new Date(new Date(reviewedBody.data.updatedAt).getTime() + 1_000).toISOString();

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=dismissed&reviewedFrom=${encodeURIComponent(reviewedFrom)}&reviewedTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reviewed-at-alias')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewedAt: string } }> };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) =>
        item.id === seededBody.data.id &&
        item.latestReview !== null &&
        item.latestReview.reviewedAt >= reviewedFrom &&
        item.latestReview.reviewedAt <= reviewedTo
    )
  );
});

test('admin reports cursor rejects filter mismatch on latest review decision changes', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-cursor-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '88888888-8888-4888-8888-888888888888',
      type: 'other',
      reason: 'cursor mismatch coverage for latest review decision filter needs a seeded report.'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-cursor')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Cursor mismatch regression for latest review decision filter should remain fail closed.'
    })
  });
  assert.equal(reviewed.status, 200);

  const first = await fetch(`${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-cursor')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=escalated&cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-cursor')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );

  assert.equal(second.status, 400);
  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports supports latestReviewId filtering and cursor hash includes it', async () => {
  const firstReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-id-seed-1')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '57575757-5757-4757-8757-575757575757',
      type: 'other',
      reason: 'latest review id filter should include exactly this reviewed report.'
    })
  });
  assert.equal(firstReport.status, 201);
  const firstReportBody = (await firstReport.json()) as { data: { id: string } };

  const secondReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-id-seed-2')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '58585858-5858-4858-8858-585858585858',
      type: 'other',
      reason: 'latest review id filter should exclude this second reviewed report.'
    })
  });
  assert.equal(secondReport.status, 201);
  const secondReportBody = (await secondReport.json()) as { data: { id: string } };

  const firstReview = await fetch(`${baseUrl}/api/v1/admin/reports/${firstReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-id-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Seed first latest review id filter target.'
    })
  });
  assert.equal(firstReview.status, 200);

  const secondReview = await fetch(`${baseUrl}/api/v1/admin/reports/${secondReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-id-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Seed second latest review id filter exclusion target.'
    })
  });
  assert.equal(secondReview.status, 200);

  const firstReviews = await fetch(`${baseUrl}/api/v1/admin/reports/${firstReportBody.data.id}/reviews`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-id-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(firstReviews.status, 200);
  const firstReviewsBody = (await firstReviews.json()) as { data: { items: Array<{ reviewId: string }> } };
  const latestReviewId = firstReviewsBody.data.items.at(-1)?.reviewId;
  assert.ok(latestReviewId);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?latestReviewId=${latestReviewId}&limit=50`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-id-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { id: string; decision: string } }> };
  };

  assert.ok(
    filteredBody.data.items.some(
      (item) => item.id === firstReportBody.data.id && item.latestReview?.id === latestReviewId && item.latestReview?.decision === 'dismissed'
    )
  );
  assert.ok(!filteredBody.data.items.some((item) => item.id === secondReportBody.data.id));

  const paged = await fetch(`${baseUrl}/api/v1/admin/reports?latestReviewId=${latestReviewId}&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-id-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(paged.status, 200);
  const pagedBody = (await paged.json()) as { meta: { nextCursor: string | null } };
  assert.ok(pagedBody.meta.nextCursor);

  const mismatched = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewId=00000000-0000-0000-0000-000000000099&cursor=${encodeURIComponent(pagedBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-id-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatched.status, 400);
  const mismatchedBody = (await mismatched.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchedBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchedBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports supports latestReviewAuditId/latestReviewAudit/latestAuditId/latestAudit/reviewAuditId/reviewAudit filtering and exposes review aliases in latestReview summary', async () => {
  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-audit-id-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '68686868-6868-4868-8868-686868686868',
      type: 'other',
      reason: 'latest review audit id filter should target this reviewed report exactly.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-audit-id-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Seed latest review audit id filter target.'
    })
  });
  assert.equal(reviewed.status, 200);

  const reviews = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/reviews`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-audit-id-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(reviews.status, 200);
  const reviewsBody = (await reviews.json()) as { data: { items: Array<{ auditId: string; createdAt: string }> } };
  const latestReview = reviewsBody.data.items.at(-1);
  const latestReviewAuditId = latestReview?.auditId;
  const latestReviewCreatedAt = latestReview?.createdAt;
  assert.ok(latestReviewAuditId);
  assert.ok(latestReviewCreatedAt);

  for (const query of [
    `latestReviewAuditId=${latestReviewAuditId}`,
    `latestReviewAudit=${latestReviewAuditId}`,
    `latestAuditId=${latestReviewAuditId}`,
    `latestAudit=${latestReviewAuditId}`,
    `reviewAuditId=${latestReviewAuditId}`,
    `reviewAudit=${latestReviewAuditId}`
  ]) {
    const filtered = await fetch(`${baseUrl}/api/v1/admin/reports?${query}&limit=50`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-audit-id-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(filtered.status, 200, query);
    const filteredBody = (await filtered.json()) as {
      data: {
        items: Array<{
          id: string;
          latestReview: null | {
            id: string;
            reviewId: string;
            auditId: string;
            reviewAuditId: string;
            reviewerUserId: string;
            reviewedByUserId: string;
            reviewUserId: string;
            latestReviewReviewerUserId: string;
            latestReviewReviewedByUserId: string;
            latestReviewUserId: string;
            latestReviewReviewedUserId: string;
            latestReviewerUserId: string;
            latestReviewedByUserId: string;
            latestUserId: string;
            latestReviewedUserId: string;
            note: string | null;
            reviewNote: string | null;
            latestReviewNote: string | null;
            latestReason: string | null;
            evidenceUrls: string[];
            reviewEvidenceUrls: string[];
            latestReviewEvidenceUrls: string[];
            latestEvidenceUrls: string[];
            createdAt: string;
            reviewedAt: string;
            decision: string;
          };
        }>;
      };
    };

    assert.ok(
      filteredBody.data.items.some(
        (item) =>
          item.id === reportBody.data.id &&
          item.latestReview?.id === latestReviewAuditId &&
          item.latestReview?.reviewId === latestReviewAuditId &&
          item.latestReview?.auditId === latestReviewAuditId &&
          item.latestReview?.reviewAuditId === latestReviewAuditId &&
          item.latestReview?.reviewerUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.reviewedByUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.reviewUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.latestReviewReviewerUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.latestReviewReviewedByUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.latestReviewUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.latestReviewReviewedUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.latestReviewerUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.latestReviewedByUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.latestUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.latestReviewedUserId === 'moderator-review-audit-id-filter' &&
          item.latestReview?.note === 'Seed latest review audit id filter target.' &&
          item.latestReview?.reviewNote === 'Seed latest review audit id filter target.' &&
          item.latestReview?.latestReviewNote === 'Seed latest review audit id filter target.' &&
          item.latestReview?.latestReason === 'Seed latest review audit id filter target.' &&
          JSON.stringify(item.latestReview?.evidenceUrls) === JSON.stringify([]) &&
          JSON.stringify(item.latestReview?.reviewEvidenceUrls) === JSON.stringify([]) &&
          JSON.stringify(item.latestReview?.latestReviewEvidenceUrls) === JSON.stringify([]) &&
          JSON.stringify(item.latestReview?.latestEvidenceUrls) === JSON.stringify([]) &&
          item.latestReview?.createdAt === latestReviewCreatedAt &&
          item.latestReview?.reviewedAt === latestReviewCreatedAt &&
          item.latestReview?.decision === 'dismissed'
      ),
      query
    );
  }
});

test('admin reports accepts report review history style reviewer aliases for latest review filters', async () => {
  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-alias-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '68686868-6868-4868-8868-686868686868',
      type: 'other',
      reason: 'admin report list should accept report review history aliases for latest review filters.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reviewerUserId = '11111111-2222-4333-8444-555555555555';
  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken(reviewerUserId)}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'Alias breadcrumb for admin report latest review filters.',
      evidenceUrls: ['https://cdn.duel-feed.test/evidence/report-alias-breadcrumb.png']
    })
  });
  assert.equal(reviewed.status, 200);
  const reviewedBody = (await reviewed.json()) as { data: { reviewId: string; auditId: string } };

  const reviewsResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/reviews`, {
    headers: {
      authorization: `Bearer ${makeToken(reviewerUserId)}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(reviewsResponse.status, 200);
  const reviewsBody = (await reviewsResponse.json()) as { data: { items: Array<{ createdAt: string }> } };
  const reviewedAt = reviewsBody.data.items[0]?.createdAt;
  assert.ok(reviewedAt);

  const reviewerQueries = [
    `reviewerId=${reviewerUserId}`,
    `reviewerUser=${reviewerUserId}`,
    `reviewer=${reviewerUserId}`,
    `reviewedByUser=${reviewerUserId}`,
    `reviewedById=${reviewerUserId}`,
    `reviewedBy=${reviewerUserId}`
  ];

  for (const reviewerQuery of reviewerQueries) {
    const filtered = await fetch(
      `${baseUrl}/api/v1/admin/reports?decision=action_taken&action=hide&${reviewerQuery}&reviewNoteContains=${encodeURIComponent('breadcrumb')}&reviewEvidenceUrlContains=${encodeURIComponent('report-alias-breadcrumb')}&auditId=${reviewedBody.data.auditId}&reviewedAtFrom=${encodeURIComponent(reviewedAt!)}&reviewedAtTo=${encodeURIComponent(reviewedAt!)}&limit=50`,
      {
        headers: {
          authorization: `Bearer ${makeToken(reviewerUserId)}`,
          'x-actor-role': 'MODERATOR'
        }
      }
    );
    assert.equal(filtered.status, 200, reviewerQuery);
    const filteredBody = (await filtered.json()) as {
      data: {
        items: Array<{
          id: string;
          latestReview: null | { action: string | null; reviewerUserId: string; note: string; auditId: string; reviewedAt: string };
        }>;
      };
    };

    assert.ok(
      filteredBody.data.items.some(
        (item) =>
          item.id === reportBody.data.id &&
          item.latestReview?.action === 'hide' &&
          item.latestReview?.reviewerUserId === reviewerUserId &&
          item.latestReview?.note.includes('Alias breadcrumb') &&
          item.latestReview?.auditId === reviewedBody.data.auditId &&
          item.latestReview?.reviewedAt === reviewedAt
      ),
      reviewerQuery
    );
    assert.equal(filteredBody.data.items[0]?.latestReview?.auditId, reviewedBody.data.auditId, reviewerQuery);
    assert.equal(filteredBody.data.items[0]?.latestReview?.action, 'hide', reviewerQuery);
    assert.equal(filteredBody.data.items[0]?.latestReview?.reviewerUserId, reviewerUserId, reviewerQuery);
  }
  assert.equal(reviewedBody.data.reviewId, reviewedBody.data.auditId);
});

test('admin reports rejects invalid report review history style aliases for latest review filters', async () => {
  for (const query of [
    'auditId=not-a-uuid',
    'decision=queued',
    'action=ban',
    'reviewerId=not-a-uuid',
    'reviewerUser=not-a-uuid',
    'reviewer=not-a-uuid',
    'reviewedByUser=not-a-uuid',
    'reviewedById=not-a-uuid',
    'reviewedBy=not-a-uuid',
    'latestReviewUserId=not-a-uuid',
    'latestReviewUser=not-a-uuid',
    'latestReviewReviewedUserId=not-a-uuid',
    'latestReviewReviewedUser=not-a-uuid',
    'latestUserId=not-a-uuid',
    'latestUser=not-a-uuid',
    'latestReviewedUserId=not-a-uuid',
    'latestReviewedUser=not-a-uuid',
    'reviewUserId=not-a-uuid',
    'reviewUser=not-a-uuid',
    'reviewNoteContains=%20%20',
    'reviewEvidenceUrlContains=%20%20',
    'reviewedAtFrom=not-a-date'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-review-alias-invalid')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400, query);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
  }
});

test('admin reports supports latestReviewNoteContains/latestReviewReasonContains/latestReasonContains/latestReviewReason/latestReason/latestReviewNote/latestNote/reviewNote/reviewReasonContains/reviewReason/noteContains/note/reasonContains/reason filtering and cursor hash includes it', async () => {
  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-note-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '69696969-6969-4969-8969-696969696969',
      type: 'other',
      reason: 'latest review note filter should find this reviewed report by note text.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-note-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Unique moderation breadcrumb for latest review note filter coverage.'
    })
  });
  assert.equal(reviewed.status, 200);

  for (const query of [
    'latestReviewReasonContains',
    'latestReasonContains',
    'latestReviewReason',
    'latestReason',
    'reviewNote',
    'reviewReasonContains',
    'reviewReason',
    'noteContains',
    'note',
    'reasonContains',
    'reason'
  ]) {
    const filtered = await fetch(
      `${baseUrl}/api/v1/admin/reports?${query}=${encodeURIComponent('breadcrumb')}&limit=50`,
      {
        headers: {
          authorization: `Bearer ${makeToken('moderator-review-note-filter')}`,
          'x-actor-role': 'MODERATOR'
        }
      }
    );
    assert.equal(filtered.status, 200, query);
    const filteredBody = (await filtered.json()) as {
      data: { items: Array<{ id: string; latestReview: null | { note: string } }> };
      meta: { nextCursor: string | null };
    };

    assert.ok(
      filteredBody.data.items.some(
        (item) => item.id === reportBody.data.id && item.latestReview?.note.includes('Unique moderation breadcrumb')
      ),
      query
    );
  }

  const firstPage = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewReasonContains=${encodeURIComponent('breadcrumb')}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-note-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(firstPage.status, 200);
  const firstPageBody = (await firstPage.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstPageBody.meta.nextCursor);

  const mismatched = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewNoteContains=${encodeURIComponent('different')}&cursor=${encodeURIComponent(firstPageBody.meta.nextCursor!)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-note-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatched.status, 400);
  const mismatchedBody = (await mismatched.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchedBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchedBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports rejects empty latest review note filter aliases', async () => {
  for (const query of [
    'latestReviewNoteContains=%20%20',
    'latestReviewReasonContains=%20%20',
    'latestReasonContains=%20%20',
    'latestReviewReason=%20%20',
    'latestReason=%20%20',
    'latestNote=%20%20',
    'reviewNote=%20%20',
    'reviewReasonContains=%20%20',
    'reviewReason=%20%20',
    'noteContains=%20%20',
    'note=%20%20',
    'reasonContains=%20%20',
    'reason=%20%20'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-empty-review-note-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400, query);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR', query);
    assert.equal(body.error.details?.reason, 'invalid_report_latest_review_note_filter', query);
  }
});

test('admin reports supports latestReviewEvidenceUrlContains/latestReviewEvidenceContains/latestReviewEvidenceUrl/latestEvidenceUrlContains/latestEvidenceContains/latestEvidenceUrl/reviewEvidenceContains/reviewEvidenceUrl/reviewEvidence/evidenceContains/evidenceUrl/evidence filtering and cursor hash includes it', async () => {
  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-evidence-url-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '79797979-7979-4979-8979-797979797979',
      type: 'other',
      reason: 'latest review evidence url filter should find this reviewed report by artifact url text.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-review-evidence-url-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'Unique moderation artifact for latest review evidence url filter coverage.',
      evidenceUrls: ['https://cdn.duel-feed.test/evidence/mod-crumb-asset.png']
    })
  });
  assert.equal(reviewed.status, 200);

  for (const query of [
    'latestReviewEvidenceUrlContains',
    'latestReviewEvidenceContains',
    'latestReviewEvidenceUrl',
    'latestReviewEvidence',
    'latestEvidenceUrlContains',
    'latestEvidenceContains',
    'latestEvidenceUrl',
    'latestEvidence',
    'reviewEvidenceContains',
    'reviewEvidenceUrl',
    'reviewEvidence',
    'evidenceContains',
    'evidenceUrl',
    'evidence'
  ]) {
    const filtered = await fetch(
      `${baseUrl}/api/v1/admin/reports?${query}=${encodeURIComponent('mod-crumb')}&limit=50`,
      {
        headers: {
          authorization: `Bearer ${makeToken('moderator-review-evidence-url-filter')}`,
          'x-actor-role': 'MODERATOR'
        }
      }
    );
    assert.equal(filtered.status, 200, query);
    const filteredBody = (await filtered.json()) as {
      data: { items: Array<{ id: string; latestReview: null | { evidenceUrls: string[] } }> };
      meta: { nextCursor: string | null };
    };

    assert.ok(
      filteredBody.data.items.some(
        (item) =>
          item.id === reportBody.data.id &&
          item.latestReview?.evidenceUrls.some((evidenceUrl) => evidenceUrl.includes('mod-crumb-asset'))
      ),
      query
    );
  }

  const firstPage = await fetch(
    `${baseUrl}/api/v1/admin/reports?reviewEvidenceContains=${encodeURIComponent('mod-crumb')}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-evidence-url-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(firstPage.status, 200);
  const firstPageBody = (await firstPage.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstPageBody.meta.nextCursor);

  const mismatched = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewEvidenceUrlContains=${encodeURIComponent('different')}&cursor=${encodeURIComponent(firstPageBody.meta.nextCursor!)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-review-evidence-url-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatched.status, 400);
  const mismatchedBody = (await mismatched.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchedBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchedBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports rejects empty latest review evidence url filter aliases', async () => {
  for (const query of [
    'latestReviewEvidenceUrlContains=%20%20',
    'latestReviewEvidenceContains=%20%20',
    'latestReviewEvidenceUrl=%20%20',
    'latestReviewEvidence=%20%20',
    'latestEvidenceUrlContains=%20%20',
    'latestEvidenceContains=%20%20',
    'latestEvidenceUrl=%20%20',
    'latestEvidence=%20%20',
    'reviewEvidenceContains=%20%20',
    'reviewEvidenceUrl=%20%20',
    'reviewEvidence=%20%20',
    'evidenceContains=%20%20',
    'evidenceUrl=%20%20',
    'evidence=%20%20'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-empty-review-evidence-url-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    });

    assert.equal(response.status, 400, query);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR', query);
    assert.equal(body.error.details?.reason, 'invalid_report_latest_review_evidence_url_filter', query);
  }
});

test('admin reports cursor rejects filter mismatch on latest review reviewer changes', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-reviewer-cursor-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '56565656-5656-4656-8656-565656565656',
      type: 'other',
      reason: 'cursor mismatch coverage for latest review reviewer filter needs a seeded report.'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-reviewer-cursor-1')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Cursor mismatch regression for latest review reviewer filter should remain fail closed.'
    })
  });
  assert.equal(reviewed.status, 200);

  const first = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewReviewerUserId=moderator-reviewer-cursor-1&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reviewer-cursor-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewReviewerUserId=moderator-reviewer-cursor-2&cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reviewer-cursor-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );

  assert.equal(second.status, 400);
  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports supports latest reviewedAt range filtering plus reviewAt/latestReviewedAt/latestReviewAt/latestReviewCreatedAt/latestCreatedAt/reviewCreatedAt/reviewCreated/reviewReviewedAt/reviewReviewed range aliases', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-reviewed-at-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '67676767-6767-4676-8676-676767676767',
      type: 'other',
      reason: 'latest reviewedAt range filter needs a seeded reviewed report for queue search coverage.'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-reviewed-at-filter')}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: 'Latest reviewedAt range filter should include this reviewed report in queue search.'
    })
  });
  assert.equal(reviewed.status, 200);

  const reviewsResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/reviews`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-reviewed-at-filter')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(reviewsResponse.status, 200);
  const reviewsBody = (await reviewsResponse.json()) as { data: { items: Array<{ createdAt: string }> } };
  const reviewedAt = reviewsBody.data.items[0]?.createdAt;
  assert.ok(reviewedAt);

  const reviewedAtMs = new Date(reviewedAt).getTime();
  const reviewedFrom = new Date(reviewedAtMs - 1_000).toISOString();
  const reviewedTo = new Date(reviewedAtMs + 1_000).toISOString();

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewedAtFrom=${encodeURIComponent(reviewedFrom)}&latestReviewedAtTo=${encodeURIComponent(reviewedTo)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reviewed-at-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ id: string; latestReview: null | { reviewedAt: string; decision: string } }> };
    meta: { nextCursor: string | null };
  };
  assert.ok(
    filteredBody.data.items.some(
      (item) => item.id === seededBody.data.id && item.latestReview?.decision === 'dismissed' && item.latestReview?.reviewedAt === reviewedAt
    )
  );
  assert.ok(filteredBody.meta.nextCursor);

  for (const query of [
    `latestReviewDecision=dismissed&reviewAtFrom=${encodeURIComponent(reviewedFrom)}&reviewAtTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&latestReviewReviewedAtFrom=${encodeURIComponent(reviewedFrom)}&latestReviewReviewedAtTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&latestReviewReviewedFrom=${encodeURIComponent(reviewedFrom)}&latestReviewReviewedTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&latestReviewAtFrom=${encodeURIComponent(reviewedFrom)}&latestReviewAtTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&latestReviewCreatedAtFrom=${encodeURIComponent(reviewedFrom)}&latestReviewCreatedAtTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&latestReviewCreatedFrom=${encodeURIComponent(reviewedFrom)}&latestReviewCreatedTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&latestCreatedAtFrom=${encodeURIComponent(reviewedFrom)}&latestCreatedAtTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&latestCreatedFrom=${encodeURIComponent(reviewedFrom)}&latestCreatedTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&reviewCreatedAtFrom=${encodeURIComponent(reviewedFrom)}&reviewCreatedAtTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&reviewCreatedFrom=${encodeURIComponent(reviewedFrom)}&reviewCreatedTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&reviewReviewedAtFrom=${encodeURIComponent(reviewedFrom)}&reviewReviewedAtTo=${encodeURIComponent(reviewedTo)}&limit=50`,
    `latestReviewDecision=dismissed&reviewReviewedFrom=${encodeURIComponent(reviewedFrom)}&reviewReviewedTo=${encodeURIComponent(reviewedTo)}&limit=50`
  ]) {
    const aliasFiltered = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reviewed-at-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(aliasFiltered.status, 200);
    const aliasFilteredBody = (await aliasFiltered.json()) as {
      data: { items: Array<{ id: string; latestReview: null | { reviewedAt: string; decision: string } }> };
    };
    assert.ok(
      aliasFilteredBody.data.items.some(
        (item) => item.id === seededBody.data.id && item.latestReview?.decision === 'dismissed' && item.latestReview?.reviewedAt === reviewedAt
      ),
      `query ${query} should include the reviewed report`
    );
  }

  const mismatch = await fetch(
    `${baseUrl}/api/v1/admin/reports?latestReviewDecision=dismissed&latestReviewedAtFrom=${encodeURIComponent(new Date(reviewedAtMs + 60_000).toISOString())}&cursor=${encodeURIComponent(filteredBody.meta.nextCursor!)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reviewed-at-filter')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatch.status, 400);
  const mismatchBody = (await mismatch.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(mismatchBody.error.code, 'VALIDATION_ERROR');
  assert.equal(mismatchBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin report review history supports action + reviewerUserId filtering', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-review-history-filter-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '23232323-2323-4232-8232-232323232323',
      type: 'harassment',
      reason: 'report review history action and reviewer filters need a seeded actionable report.'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewerUserId = '94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1';

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken(reviewerUserId)}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'restore',
      note: 'Report review history filter regression should keep this restore action queryable by reviewer.',
      evidenceUrls: ['https://evidence.example.com/report-review-history-filter']
    })
  });
  assert.equal(reviewed.status, 200);

  const actionFiltered = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/reviews?action=restore`, {
    headers: {
      authorization: `Bearer ${makeToken(reviewerUserId)}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(actionFiltered.status, 200);
  const actionBody = (await actionFiltered.json()) as {
    data: { items: Array<{ action: string | null; reviewerUserId: string }>; total: number };
  };
  assert.equal(actionBody.data.total, 1);
  assert.ok(actionBody.data.items.every((item) => item.action === 'restore'));
  assert.ok(actionBody.data.items.every((item) => item.reviewerUserId === reviewerUserId));

  const reviewerFiltered = await fetch(
    `${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/reviews?reviewerUserId=${reviewerUserId}`,
    {
      headers: {
        authorization: `Bearer ${makeToken(reviewerUserId)}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(reviewerFiltered.status, 200);
  const reviewerBody = (await reviewerFiltered.json()) as {
    data: { items: Array<{ action: string | null; reviewerUserId: string }>; total: number };
  };
  assert.equal(reviewerBody.data.total, 1);
  assert.ok(reviewerBody.data.items.every((item) => item.action === 'restore'));
  assert.ok(reviewerBody.data.items.every((item) => item.reviewerUserId === reviewerUserId));

  const reviewerMiss = await fetch(
    `${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/reviews?reviewerUserId=94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a2`,
    {
      headers: {
        authorization: `Bearer ${makeToken(reviewerUserId)}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(reviewerMiss.status, 200);
  const reviewerMissBody = (await reviewerMiss.json()) as { data: { items: unknown[]; total: number } };
  assert.equal(reviewerMissBody.data.total, 0);
  assert.deepEqual(reviewerMissBody.data.items, []);

  const actionInvalid = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/reviews?action=ban`, {
    headers: {
      authorization: `Bearer ${makeToken(reviewerUserId)}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(actionInvalid.status, 400);
  const actionInvalidBody = (await actionInvalid.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(actionInvalidBody.error.code, 'VALIDATION_ERROR');
  assert.equal(actionInvalidBody.error.details?.reason, 'invalid_report_review_action_filter');

  const reviewerInvalid = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/reviews?reviewerUserId=not-a-uuid`, {
    headers: {
      authorization: `Bearer ${makeToken(reviewerUserId)}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(reviewerInvalid.status, 400);
  const reviewerInvalidBody = (await reviewerInvalid.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(reviewerInvalidBody.error.code, 'VALIDATION_ERROR');
  assert.equal(reviewerInvalidBody.error.details?.reason, 'invalid_report_review_reviewer_user_id_filter');
});

test('admin reports list supports createdAt date-range filters', async () => {
  const seed = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-date-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '33333333-3333-4333-8333-333333333333',
      type: 'spam',
      reason: 'date range filter regression seed with enough descriptive context'
    })
  });
  assert.equal(seed.status, 201);

  const seededAt = new Date().toISOString();
  const createdFrom = new Date(Date.now() - 60_000).toISOString();
  const createdTo = new Date(Date.now() + 60_000).toISOString();

  const included = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=open&targetType=match&createdFrom=${encodeURIComponent(createdFrom)}&createdTo=${encodeURIComponent(createdTo)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-date-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(included.status, 200);
  const includedBody = (await included.json()) as { data: { items: Array<{ createdAt: string; targetId: string }> } };
  assert.ok(includedBody.data.items.some((item) => item.targetId === '33333333-3333-4333-8333-333333333333' && item.createdAt <= createdTo));

  const excludedFrom = new Date(new Date(seededAt).getTime() + 1_000).toISOString();
  const excluded = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=open&targetType=match&createdFrom=${encodeURIComponent(excludedFrom)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-date-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(excluded.status, 200);
  const excludedBody = (await excluded.json()) as { data: { items: Array<{ targetId: string }> } };
  assert.ok(!excludedBody.data.items.some((item) => item.targetId === '33333333-3333-4333-8333-333333333333'));
});

test('admin reports accepts createdAtFrom/createdAtTo aliases for created date-range filtering', async () => {
  const seed = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-created-at-alias-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '66666666-6666-4666-8666-666666666666',
      type: 'spam',
      reason: 'createdAt alias regression seed for admin report queue filtering'
    })
  });
  assert.equal(seed.status, 201);

  const createdAt = new Date().toISOString();
  const createdAtFrom = new Date(Date.now() - 60_000).toISOString();
  const createdAtTo = new Date(Date.now() + 60_000).toISOString();

  const included = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=open&targetType=match&createdAtFrom=${encodeURIComponent(createdAtFrom)}&createdAtTo=${encodeURIComponent(createdAtTo)}&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-date-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(included.status, 200);
  const includedBody = (await included.json()) as { data: { items: Array<{ targetId: string; createdAt: string }> } };
  assert.ok(
    includedBody.data.items.some(
      (item) => item.targetId === '66666666-6666-4666-8666-666666666666' && item.createdAt >= createdAtFrom && item.createdAt <= createdAtTo
    )
  );

  const paged = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=open&targetType=match&createdAtFrom=${encodeURIComponent(createdAtFrom)}&createdAtTo=${encodeURIComponent(createdAtTo)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-date-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(paged.status, 200);
  const pagedBody = (await paged.json()) as { meta: { nextCursor: string | null } };
  assert.ok(pagedBody.meta.nextCursor);

  const mismatchedCursor = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=open&targetType=match&createdAtFrom=${encodeURIComponent(new Date(new Date(createdAt).getTime() + 2_000).toISOString())}&createdAtTo=${encodeURIComponent(createdAtTo)}&cursor=${encodeURIComponent(pagedBody.meta.nextCursor!)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-date-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatchedCursor.status, 400);
  const mismatchedCursorBody = (await mismatchedCursor.json()) as { error: { details?: { reason?: string } } };
  assert.equal(mismatchedCursorBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports accepts createdAt shorthand for exact created timestamp filtering', async () => {
  const seed = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-created-at-exact-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '66666666-6666-4666-8666-666666666667',
      type: 'spam',
      reason: 'createdAt exact shorthand regression seed for admin report queue filtering'
    })
  });
  assert.equal(seed.status, 201);

  const exactCreatedAt = new Date().toISOString();

  const included = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=open&targetType=match&createdAt=${encodeURIComponent(exactCreatedAt)}&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-date-exact-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(included.status, 200);
  const includedBody = (await included.json()) as { data: { items: Array<{ targetId: string; createdAt: string }> } };
  assert.ok(includedBody.data.items.some((item) => item.targetId === '66666666-6666-4666-8666-666666666667' && item.createdAt === exactCreatedAt));
});

test('admin reports accepts reportCreatedAt/reportCreated/reportCreatedAtFrom/reportCreatedFrom/reportCreatedAtTo/reportCreatedTo aliases for created timestamp filtering', async () => {
  const seed = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-created-at-report-alias-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '66666666-6666-4666-8666-666666666668',
      type: 'spam',
      reason: 'reportCreatedAt alias regression seed for admin report queue filtering'
    })
  });
  assert.equal(seed.status, 201);

  const exactCreatedAt = new Date().toISOString();
  const reportCreatedAtFrom = new Date(new Date(exactCreatedAt).getTime() - 1_000).toISOString();
  const reportCreatedAtTo = new Date(new Date(exactCreatedAt).getTime() + 1_000).toISOString();

  for (const query of [
    `status=open&targetType=match&reportCreatedAt=${encodeURIComponent(exactCreatedAt)}&limit=50`,
    `status=open&targetType=match&reportCreated=${encodeURIComponent(exactCreatedAt)}&limit=50`
  ]) {
    const exactIncluded = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-date-report-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(exactIncluded.status, 200);
    const exactIncludedBody = (await exactIncluded.json()) as { data: { items: Array<{ targetId: string; createdAt: string }> } };
    assert.ok(
      exactIncludedBody.data.items.some(
        (item) => item.targetId === '66666666-6666-4666-8666-666666666668' && item.createdAt === exactCreatedAt
      ),
      query
    );
  }

  for (const query of [
    `status=open&targetType=match&reportCreatedAtFrom=${encodeURIComponent(reportCreatedAtFrom)}&reportCreatedAtTo=${encodeURIComponent(reportCreatedAtTo)}&limit=1`,
    `status=open&targetType=match&reportCreatedFrom=${encodeURIComponent(reportCreatedAtFrom)}&reportCreatedTo=${encodeURIComponent(reportCreatedAtTo)}&limit=1`
  ]) {
    const rangeIncluded = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-date-report-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(rangeIncluded.status, 200);
    const rangeIncludedBody = (await rangeIncluded.json()) as {
      meta: { nextCursor: string | null };
      data: { items: Array<{ targetId: string; createdAt: string }> };
    };
    assert.ok(
      rangeIncludedBody.data.items.some(
        (item) =>
          item.targetId === '66666666-6666-4666-8666-666666666668' &&
          item.createdAt >= reportCreatedAtFrom &&
          item.createdAt <= reportCreatedAtTo
      ),
      query
    );
    assert.ok(rangeIncludedBody.meta.nextCursor, query);

    const mismatchedCursor = await fetch(
      `${baseUrl}/api/v1/admin/reports?status=open&targetType=match&reportCreatedFrom=${encodeURIComponent(new Date(new Date(exactCreatedAt).getTime() + 2_000).toISOString())}&reportCreatedTo=${encodeURIComponent(reportCreatedAtTo)}&cursor=${encodeURIComponent(rangeIncludedBody.meta.nextCursor!)}&limit=1`,
      {
        headers: {
          authorization: `Bearer ${makeToken('moderator-date-report-alias-1')}`,
          'x-actor-role': 'MODERATOR'
        }
      }
    );
    assert.equal(mismatchedCursor.status, 400);
    const mismatchedCursorBody = (await mismatchedCursor.json()) as { error: { details?: { reason?: string } } };
    assert.equal(mismatchedCursorBody.error.details?.reason, 'cursor_filter_mismatch', query);
  }
});

test('admin reports rejects invalid createdAt date-range filters', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports?createdAtFrom=not-a-date`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-date-2')}`,
      'x-actor-role': 'MODERATOR'
    }
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_report_created_at_filter');
});

test('admin reports supports reasonContains filtering and cursor hash includes it', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-reason-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '55555555-5555-4555-8555-555555555555',
      type: 'spam',
      reason: 'Unique moderation breadcrumb for reasonContains regression coverage on admin report search'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/reports?reasonContains=${encodeURIComponent('moderation breadcrumb')}&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reason-seed')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    meta: { nextCursor: string | null };
    data: { items: Array<{ id: string; reason: string }> };
  };
  assert.ok(
    filteredBody.data.items.some(
      (item) => item.id === seededBody.data.id && item.reason.includes('Unique moderation breadcrumb')
    )
  );
  assert.ok(filteredBody.data.items.every((item) => item.reason.toLowerCase().includes('moderation breadcrumb')));

  const paged = await fetch(
    `${baseUrl}/api/v1/admin/reports?reasonContains=${encodeURIComponent('moderation breadcrumb')}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reason-seed')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(paged.status, 200);
  const pagedBody = (await paged.json()) as { meta: { nextCursor: string | null } };
  assert.ok(pagedBody.meta.nextCursor);

  const mismatchedCursor = await fetch(
    `${baseUrl}/api/v1/admin/reports?reasonContains=${encodeURIComponent('different breadcrumb')}&cursor=${encodeURIComponent(pagedBody.meta.nextCursor!)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-reason-seed')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatchedCursor.status, 400);
  const mismatchedCursorBody = (await mismatchedCursor.json()) as { error: { details?: { reason?: string } } };
  assert.equal(mismatchedCursorBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports rejects empty reasonContains filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports?reasonContains=%20%20`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-reason-invalid')}`,
      'x-actor-role': 'MODERATOR'
    }
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_report_reason_filter');
});

test('admin reports supports resolvedAt date-range filters and cursor hash includes it', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-resolved-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '44444444-4444-4444-8444-444444444444',
      type: 'harassment',
      reason: 'resolvedAt range filter regression seed with enough descriptive context'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-resolved-1')}`,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'resolvedAt filter needs a resolved moderation record for regression coverage',
      evidenceUrls: ['https://evidence.example.com/resolved-window']
    })
  });
  assert.equal(reviewed.status, 200);
  const reviewedBody = (await reviewed.json()) as { data: { updatedAt: string } };

  const resolvedFrom = new Date(new Date(reviewedBody.data.updatedAt).getTime() - 1_000).toISOString();
  const resolvedTo = new Date(new Date(reviewedBody.data.updatedAt).getTime() + 1_000).toISOString();

  const included = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&resolvedFrom=${encodeURIComponent(resolvedFrom)}&resolvedTo=${encodeURIComponent(resolvedTo)}&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-resolved-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(included.status, 200);
  const includedBody = (await included.json()) as {
    meta: { nextCursor: string | null };
    data: { items: Array<{ id: string; resolvedAt: string | null }> };
  };
  assert.ok(includedBody.data.items.some((item) => item.id === seededBody.data.id && item.resolvedAt === reviewedBody.data.updatedAt));

  const paged = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&resolvedFrom=${encodeURIComponent(resolvedFrom)}&resolvedTo=${encodeURIComponent(resolvedTo)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-resolved-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(paged.status, 200);
  const pagedBody = (await paged.json()) as { meta: { nextCursor: string | null } };
  assert.ok(pagedBody.meta.nextCursor);

  const mismatchedCursor = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&resolvedFrom=${encodeURIComponent(new Date(new Date(reviewedBody.data.updatedAt).getTime() + 2_000).toISOString())}&resolvedTo=${encodeURIComponent(resolvedTo)}&cursor=${encodeURIComponent(pagedBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-resolved-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatchedCursor.status, 400);
  const mismatchedCursorBody = (await mismatchedCursor.json()) as { error: { details?: { reason?: string } } };
  assert.equal(mismatchedCursorBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports accepts resolvedAtFrom/resolvedAtTo aliases for resolved date-range filtering', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-resolved-at-alias-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '77777777-7777-4777-8777-777777777777',
      type: 'harassment',
      reason: 'resolvedAt alias regression seed with enough descriptive context'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-resolved-alias-1')}`,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'resolvedAt alias filter needs a resolved moderation record for regression coverage',
      evidenceUrls: ['https://evidence.example.com/resolved-at-alias-window']
    })
  });
  assert.equal(reviewed.status, 200);
  const reviewedBody = (await reviewed.json()) as { data: { updatedAt: string } };

  const resolvedAtFrom = new Date(new Date(reviewedBody.data.updatedAt).getTime() - 1_000).toISOString();
  const resolvedAtTo = new Date(new Date(reviewedBody.data.updatedAt).getTime() + 1_000).toISOString();

  const included = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&resolvedAtFrom=${encodeURIComponent(resolvedAtFrom)}&resolvedAtTo=${encodeURIComponent(resolvedAtTo)}&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-resolved-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(included.status, 200);
  const includedBody = (await included.json()) as { data: { items: Array<{ id: string; resolvedAt: string | null }> } };
  assert.ok(includedBody.data.items.some((item) => item.id === seededBody.data.id && item.resolvedAt === reviewedBody.data.updatedAt));

  const paged = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&resolvedAtFrom=${encodeURIComponent(resolvedAtFrom)}&resolvedAtTo=${encodeURIComponent(resolvedAtTo)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-resolved-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(paged.status, 200);
  const pagedBody = (await paged.json()) as { meta: { nextCursor: string | null } };
  assert.ok(pagedBody.meta.nextCursor);

  const mismatchedCursor = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&resolvedAtFrom=${encodeURIComponent(new Date(new Date(reviewedBody.data.updatedAt).getTime() + 2_000).toISOString())}&resolvedAtTo=${encodeURIComponent(resolvedAtTo)}&cursor=${encodeURIComponent(pagedBody.meta.nextCursor!)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-resolved-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatchedCursor.status, 400);
  const mismatchedCursorBody = (await mismatchedCursor.json()) as { error: { details?: { reason?: string } } };
  assert.equal(mismatchedCursorBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports accepts reportResolvedAt/reportResolvedAtFrom/reportResolvedAtTo/reportResolved/reportResolvedFrom/reportResolvedTo aliases for resolved timestamp filtering', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-report-resolved-at-alias-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '77777777-7777-4777-8777-777777777787',
      type: 'harassment',
      reason: 'reportResolvedAt alias regression seed with enough descriptive context'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-report-resolved-alias-1')}`,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'reportResolvedAt alias filter needs a resolved moderation record for regression coverage',
      evidenceUrls: ['https://evidence.example.com/report-resolved-at-alias-window']
    })
  });
  assert.equal(reviewed.status, 200);
  const reviewedBody = (await reviewed.json()) as { data: { updatedAt: string } };
  const exact = reviewedBody.data.updatedAt;
  const resolvedAtFrom = new Date(new Date(exact).getTime() - 1_000).toISOString();
  const resolvedAtTo = new Date(new Date(exact).getTime() + 1_000).toISOString();

  for (const query of [
    `status=action_taken&reportResolvedAt=${encodeURIComponent(exact)}&limit=50`,
    `status=action_taken&reportResolved=${encodeURIComponent(exact)}&limit=50`,
    `status=action_taken&reportResolvedAtFrom=${encodeURIComponent(resolvedAtFrom)}&reportResolvedAtTo=${encodeURIComponent(resolvedAtTo)}&limit=50`,
    `status=action_taken&reportResolvedFrom=${encodeURIComponent(resolvedAtFrom)}&reportResolvedTo=${encodeURIComponent(resolvedAtTo)}&limit=50`
  ]) {
    const included = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-report-resolved-alias-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(included.status, 200, query);
    const includedBody = (await included.json()) as { data: { items: Array<{ id: string; resolvedAt: string | null }> } };
    assert.ok(includedBody.data.items.some((item) => item.id === seededBody.data.id && item.resolvedAt === exact), query);
  }
});

test('admin reports accepts resolvedAt shorthand for exact resolved timestamp filtering', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-resolved-at-exact-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '77777777-7777-4777-8777-777777777778',
      type: 'harassment',
      reason: 'resolvedAt exact shorthand regression seed with enough descriptive context'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-resolved-exact-1')}`,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'resolvedAt exact shorthand filter needs a resolved moderation record for regression coverage',
      evidenceUrls: ['https://evidence.example.com/resolved-at-exact-window']
    })
  });
  assert.equal(reviewed.status, 200);
  const reviewedBody = (await reviewed.json()) as { data: { updatedAt: string } };

  const included = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&resolvedAt=${encodeURIComponent(reviewedBody.data.updatedAt)}&limit=50`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-resolved-exact-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(included.status, 200);
  const includedBody = (await included.json()) as { data: { items: Array<{ id: string; resolvedAt: string | null }> } };
  assert.ok(includedBody.data.items.some((item) => item.id === seededBody.data.id && item.resolvedAt === reviewedBody.data.updatedAt));
});

test('admin reports rejects invalid resolvedAt/reportResolved* date-range filters', async () => {
  const invalidDate = await fetch(`${baseUrl}/api/v1/admin/reports?reportResolvedFrom=not-a-date`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-resolved-2')}`,
      'x-actor-role': 'MODERATOR'
    }
  });

  assert.equal(invalidDate.status, 400);
  const invalidDateBody = (await invalidDate.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(invalidDateBody.error.code, 'VALIDATION_ERROR');
  assert.equal(invalidDateBody.error.details?.reason, 'invalid_report_resolved_at_filter');

  const invalidRange = await fetch(
    `${baseUrl}/api/v1/admin/reports?reportResolvedFrom=${encodeURIComponent('2026-03-11T12:00:01.000Z')}&reportResolvedTo=${encodeURIComponent('2026-03-11T12:00:00.000Z')}`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-resolved-2')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );

  assert.equal(invalidRange.status, 400);
  const invalidRangeBody = (await invalidRange.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(invalidRangeBody.error.code, 'VALIDATION_ERROR');
  assert.equal(invalidRangeBody.error.details?.reason, 'invalid_report_resolved_at_range');
});

test('admin reports accepts latestReviewedAt shorthand for exact latest review timestamp filtering', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-latest-reviewed-at-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '87878787-8787-4787-8787-878787878787',
      type: 'spam',
      reason: 'latestReviewedAt shorthand regression seed with enough descriptive context'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-latest-reviewed-at-1')}`,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'warn_user',
      note: 'latestReviewedAt shorthand should match the exact latest review timestamp for admin report queue filtering',
      evidenceUrls: ['https://evidence.example.com/latest-reviewed-at-shorthand']
    })
  });
  assert.equal(reviewed.status, 200);
  const reviewedBody = (await reviewed.json()) as { data: { updatedAt: string } };

  const exact = reviewedBody.data.updatedAt;

  const included = await fetch(`${baseUrl}/api/v1/admin/reports?status=action_taken&latestReviewedAt=${encodeURIComponent(exact)}&limit=50`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-latest-reviewed-at-1')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(included.status, 200);
  const includedBody = (await included.json()) as {
    data: { items: Array<{ id: string; latestReview: { reviewedAt: string } | null }> };
  };
  assert.ok(
    includedBody.data.items.some((item) => item.id === seededBody.data.id && item.latestReview?.reviewedAt === exact),
    'latestReviewedAt shorthand should include the reviewed report'
  );

  const paged = await fetch(`${baseUrl}/api/v1/admin/reports?status=action_taken&latestReviewedAt=${encodeURIComponent(exact)}&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-latest-reviewed-at-1')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(paged.status, 200);
  const pagedBody = (await paged.json()) as { meta: { nextCursor: string | null } };
  assert.ok(pagedBody.meta.nextCursor);

  const mismatchedCursor = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&latestReviewedAt=${encodeURIComponent(new Date(new Date(exact).getTime() + 1_000).toISOString())}&cursor=${encodeURIComponent(pagedBody.meta.nextCursor!)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-reviewed-at-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(mismatchedCursor.status, 400);
  const mismatchedCursorBody = (await mismatchedCursor.json()) as { error: { details?: { reason?: string } } };
  assert.equal(mismatchedCursorBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin reports accepts latestReviewed/reviewAt/latestReviewAt/latestReviewCreated/latestReviewCreatedAt/latestCreated/latestCreatedAt/reviewCreatedAt/reviewCreated/reviewReviewedAt/reviewReviewed/latestReviewReviewed/reviewReviewedAt/latestReviewReviewedAt aliases for exact latest review timestamp filtering', async () => {
  const seeded = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('report-latest-review-created-at-seed')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '87878787-8787-4787-8787-878787878788',
      type: 'harassment',
      reason: 'latestReviewCreatedAt alias regression seed with enough descriptive context'
    })
  });
  assert.equal(seeded.status, 201);
  const seededBody = (await seeded.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${seededBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('moderator-latest-review-created-at-1')}`,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      action: 'none',
      note: 'latestReviewCreatedAt alias should match the exact latest review timestamp for admin report queue filtering',
      evidenceUrls: ['https://evidence.example.com/latest-review-created-at-alias']
    })
  });
  assert.equal(reviewed.status, 200);
  const reviewedBody = (await reviewed.json()) as { data: { updatedAt: string } };

  const exact = reviewedBody.data.updatedAt;
  const shiftedExact = new Date(new Date(exact).getTime() + 1_000).toISOString();

  for (const query of [
    `status=dismissed&latestReviewed=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&reviewAt=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&latestReviewAt=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&latestReviewCreated=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&latestReviewCreatedAt=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&latestCreated=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&latestCreatedAt=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&reviewCreatedAt=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&reviewCreated=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&reviewReviewed=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&latestReviewReviewed=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&reviewReviewedAt=${encodeURIComponent(exact)}&limit=50`,
    `status=dismissed&latestReviewReviewedAt=${encodeURIComponent(exact)}&limit=50`
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/reports?${query}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-review-created-at-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      data: { items: Array<{ id: string; latestReview: { reviewedAt: string } | null }> };
    };
    assert.ok(
      body.data.items.some((item) => item.id === seededBody.data.id && item.latestReview?.reviewedAt === exact),
      `query ${query} should include the reviewed report`
    );

    const mismatchedQuery = query.replace(encodeURIComponent(exact), encodeURIComponent(shiftedExact));
    const mismatchedResponse = await fetch(`${baseUrl}/api/v1/admin/reports?${mismatchedQuery}`, {
      headers: {
        authorization: `Bearer ${makeToken('moderator-latest-review-created-at-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(mismatchedResponse.status, 200);
    const mismatchedBody = (await mismatchedResponse.json()) as {
      data: { items: Array<{ id: string; latestReview: { reviewedAt: string } | null }> };
    };
    assert.ok(
      mismatchedBody.data.items.every((item) => item.id !== seededBody.data.id),
      `query ${mismatchedQuery} should exclude the reviewed report when the exact timestamp differs`
    );
  }
});


test('admin reports cursor is reproducible for identical cursor replay', async () => {
  const list = await fetch(`${baseUrl}/api/v1/admin/reports?status=action_taken&targetType=match&limit=1`, {
    headers: {
      authorization: `Bearer ${makeToken('moderator-1')}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(list.status, 200);

  const listBody = (await list.json()) as {
    meta: { nextCursor: string | null };
    data: { items: Array<{ id: string }> };
  };
  assert.ok(listBody.meta.nextCursor);

  const cursor = listBody.meta.nextCursor!;

  const replayA = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&targetType=match&cursor=${encodeURIComponent(cursor)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  const replayB = await fetch(
    `${baseUrl}/api/v1/admin/reports?status=action_taken&targetType=match&cursor=${encodeURIComponent(cursor)}&limit=1`,
    {
      headers: {
        authorization: `Bearer ${makeToken('moderator-1')}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );

  assert.equal(replayA.status, 200);
  assert.equal(replayB.status, 200);

  const replayBodyA = (await replayA.json()) as { data: { items: Array<{ id: string }> } };
  const replayBodyB = (await replayB.json()) as { data: { items: Array<{ id: string }> } };

  assert.deepEqual(
    replayBodyA.data.items.map((item) => item.id),
    replayBodyB.data.items.map((item) => item.id)
  );
});
