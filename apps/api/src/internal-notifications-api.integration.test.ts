import { after, test } from 'node:test';
import assert from 'node:assert/strict';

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
const eventId = '99999999-1111-4222-8333-444444444444';

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('internal notification endpoint rejects non-internal token', async () => {
  const response = await fetch(`${baseUrl}/api/v1/internal/notifications/${eventId}/dispatch-result`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer user-token',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'sent', attempt: 1 })
  });

  assert.equal(response.status, 401);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'invalid_internal_token');
});


test('internal notification endpoint requires X-Internal-Actor header', async () => {
  const response = await fetch(`${baseUrl}/api/v1/internal/notifications/${eventId}/dispatch-result`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer internal-worker-token',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'sent', attempt: 1 })
  });

  assert.equal(response.status, 401);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'invalid_internal_actor');
});

test('internal notification endpoint marks event as failed', async () => {
  const response = await fetch(`${baseUrl}/api/v1/internal/notifications/${eventId}/dispatch-result`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer internal-worker-token',
      'x-internal-actor': 'SYSTEM_WORKER',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      status: 'failed',
      attempt: 1,
      lastError: 'smtp_timeout',
      nextAttemptAt: '2026-03-01T01:00:00.000Z'
    })
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    data: { eventId: string; status: string; attemptCount: number };
  };
  assert.equal(body.data.eventId, eventId);
  assert.equal(body.data.status, 'failed');
  assert.equal(body.data.attemptCount, 1);
});

test('internal notification endpoint enforces failed payload rules', async () => {
  const response = await fetch(`${baseUrl}/api/v1/internal/notifications/${eventId}/dispatch-result`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer internal-worker-token',
      'x-internal-actor': 'SYSTEM_WORKER',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'failed', attempt: 2 })
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'failed_requires_last_error');
});
