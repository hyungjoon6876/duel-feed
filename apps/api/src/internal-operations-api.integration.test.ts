import { after, test } from 'node:test';
import assert from 'node:assert/strict';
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

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('internal operation endpoint rejects missing internal actor header', async () => {
  const response = await fetch(`${baseUrl}/api/v1/internal/operations/${operationId}/progress`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer internal-worker-token',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'running', progress: 50 })
  });

  assert.equal(response.status, 401);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'invalid_internal_actor');
});

test('internal operation endpoint enforces running-before-terminal transition except cancel', async () => {
  const failDirect = await fetch(`${baseUrl}/api/v1/internal/operations/${operationId}/progress`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer internal-worker-token',
      'x-internal-actor': 'SYSTEM_WORKER',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'failed', errorCode: 'provider_timeout' })
  });

  assert.equal(failDirect.status, 409);
  const failedBody = (await failDirect.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(failedBody.error.code, 'INVALID_STATE_TRANSITION');
  assert.equal(failedBody.error.details?.reason, 'terminal_transition_requires_running');

  const cancelQueued = await fetch(`${baseUrl}/api/v1/internal/operations/${operationId}/progress`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer internal-worker-token',
      'x-internal-actor': 'SYSTEM_WORKER',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'canceled' })
  });

  assert.equal(cancelQueued.status, 200);
  const canceledBody = (await cancelQueued.json()) as { data: { status: string; progress: number } };
  assert.equal(canceledBody.data.status, 'canceled');
  assert.equal(canceledBody.data.progress, 0);

  const runningOperationId = '22222222-2222-2222-2222-222222222222';
  const isolatedOperationStore = new OperationStore();
  isolatedOperationStore.seed({
    id: runningOperationId,
    operationType: 'appeal_review',
    status: 'queued',
    progress: 0,
    requestedByUserId: '00000000-0000-0000-0000-000000000001',
    completedAt: null,
    result: null,
    errorCode: null,
    errorMessage: null
  });

  const isolatedServer = createApiServer({ operationStore: isolatedOperationStore });
  await new Promise<void>((resolve) => isolatedServer.listen(0, resolve));
  const isolatedAddress = isolatedServer.address();
  if (!isolatedAddress || typeof isolatedAddress === 'string') {
    throw new Error('Failed to bind isolated integration server');
  }
  const isolatedBaseUrl = `http://127.0.0.1:${isolatedAddress.port}`;

  try {
    const running = await fetch(`${isolatedBaseUrl}/api/v1/internal/operations/${runningOperationId}/progress`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer internal-worker-token',
        'x-internal-actor': 'SYSTEM_WORKER',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ status: 'running', progress: 42 })
    });

    assert.equal(running.status, 200);

    const regress = await fetch(`${isolatedBaseUrl}/api/v1/internal/operations/${runningOperationId}/progress`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer internal-worker-token',
        'x-internal-actor': 'SYSTEM_WORKER',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ status: 'running', progress: 15 })
    });

    assert.equal(regress.status, 409);
    const regressBody = (await regress.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(regressBody.error.code, 'INVALID_STATE_TRANSITION');
    assert.equal(regressBody.error.details?.reason, 'running_progress_regression');

    const succeed = await fetch(`${isolatedBaseUrl}/api/v1/internal/operations/${runningOperationId}/progress`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer internal-worker-token',
        'x-internal-actor': 'SYSTEM_WORKER',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ status: 'succeeded', result: { replayed: false } })
    });

    assert.equal(succeed.status, 200);
    const successBody = (await succeed.json()) as { data: { status: string; progress: number } };
    assert.equal(successBody.data.status, 'succeeded');
    assert.equal(successBody.data.progress, 100);
  } finally {
    await new Promise<void>((resolve, reject) => {
      isolatedServer.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
