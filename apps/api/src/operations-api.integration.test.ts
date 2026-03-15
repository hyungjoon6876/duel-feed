import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import type { UserStorePort } from './auth/user-store.js';
import { OperationStore } from './operations/operation-store.js';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = process.env.CURSOR_SIGNING_SECRET ?? 'd'.repeat(32);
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

const { createApiServer } = await import('./main.js');
const server = createApiServer();
await new Promise<void>((resolve) => server.listen(0, resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;
const operationId = '11111111-1111-1111-1111-111111111111';

function createToken(userId: string) {
  return Buffer.from(JSON.stringify({ sessionId: `session-${userId}`, userId })).toString('base64url');
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('GET /operations/:id allows ADMIN to read operation requested by another user', async () => {
  const response = await fetch(`${baseUrl}/api/v1/operations/${operationId}`, {
    headers: {
      authorization: `Bearer ${createToken('admin-user')}`
    }
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('retry-after'), '2');
  const body = (await response.json()) as {
    data: { id: string; status: string };
    meta: { pollAfterSec: number };
  };
  assert.equal(body.data.id, operationId);
  assert.equal(body.data.status, 'queued');
  assert.equal(body.meta.pollAfterSec, 2);
});

test('GET /operations/:id enforces minimum 2s poll interval per user+operation', async () => {
  const token = createToken('00000000-0000-0000-0000-000000000001');

  const first = await fetch(`${baseUrl}/api/v1/operations/${operationId}`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(first.status, 200);

  const second = await fetch(`${baseUrl}/api/v1/operations/${operationId}`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(second.status, 429);
  assert.equal(second.headers.get('retry-after'), '2');

  const body = (await second.json()) as { error: { code: string; details?: { reason?: string }; retryable?: boolean } };
  assert.equal(body.error.code, 'RATE_LIMITED');
  assert.equal(body.error.details?.reason, 'operation_poll_interval_not_met');
  assert.equal(body.error.retryable, true);
});

test('GET /operations/:id clears poll hint after terminal completion', async () => {
  const terminalOperationId = '22222222-2222-2222-2222-222222222222';
  const isolatedOperationStore = new OperationStore();
  isolatedOperationStore.seed({
    id: terminalOperationId,
    operationType: 'appeal_review',
    status: 'succeeded',
    progress: 100,
    requestedByUserId: '00000000-0000-0000-0000-000000000002',
    completedAt: '2026-03-11T01:55:00.000Z',
    result: { replayed: false },
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-03-11T01:54:00.000Z',
    updatedAt: '2026-03-11T01:55:00.000Z'
  });

  const isolatedServer = createApiServer({ operationStore: isolatedOperationStore });
  await new Promise<void>((resolve) => isolatedServer.listen(0, resolve));
  const isolatedAddress = isolatedServer.address();
  if (!isolatedAddress || typeof isolatedAddress === 'string') {
    throw new Error('Failed to bind isolated integration server');
  }

  const isolatedBaseUrl = `http://127.0.0.1:${isolatedAddress.port}`;

  try {
    const response = await fetch(`${isolatedBaseUrl}/api/v1/operations/${terminalOperationId}`, {
      headers: {
        authorization: `Bearer ${createToken('00000000-0000-0000-0000-000000000002')}`
      }
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('retry-after'), null);
    const body = (await response.json()) as {
      data: { id: string; status: string; completedAt: string | null };
      meta: { pollAfterSec: number };
    };
    assert.equal(body.data.id, terminalOperationId);
    assert.equal(body.data.status, 'succeeded');
    assert.ok(body.data.completedAt);
    assert.equal(body.meta.pollAfterSec, 0);
  } finally {
    await new Promise<void>((resolve, reject) => {
      isolatedServer.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('GET /operations/:id uses injected userStore for role check', async () => {
  const customUserStore: UserStorePort = {
    getById(id) {
      if (id === 'admin-user') {
        return {
          id,
          email: 'admin@example.com',
          displayName: 'Admin User',
          oauthSubject: 'oauth-admin',
          role: 'USER',
          status: 'active',
          isPrivacyOfficer: false
        };
      }
      return undefined;
    },
    getOrCreateGuest(id) {
      return {
        id,
        email: `${id}@example.local`,
        displayName: 'Guest User',
        oauthSubject: `oauth-${id}`,
        role: 'USER',
        status: 'active',
        isPrivacyOfficer: false
      };
    },
    upsertGoogleUser() {
      throw new Error('not_implemented');
    },
    setStatus() {
      return undefined;
    },
    anonymize() {
      return undefined;
    }
  };

  const isolatedServer = createApiServer({ userStore: customUserStore });
  await new Promise<void>((resolve) => isolatedServer.listen(0, resolve));
  const isolatedAddress = isolatedServer.address();
  if (!isolatedAddress || typeof isolatedAddress === 'string') {
    throw new Error('Failed to bind isolated integration server');
  }

  const isolatedBaseUrl = `http://127.0.0.1:${isolatedAddress.port}`;

  try {
    const response = await fetch(`${isolatedBaseUrl}/api/v1/operations/${operationId}`, {
      headers: {
        authorization: `Bearer ${createToken('admin-user')}`
      }
    });

    assert.equal(response.status, 403);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'FORBIDDEN');
  } finally {
    await new Promise<void>((resolve, reject) => {
      isolatedServer.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
