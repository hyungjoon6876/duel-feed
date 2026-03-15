import { after, test } from 'node:test';
import assert from 'node:assert/strict';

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

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('RBAC: reports moderation endpoint blocks regular users', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports`, {
    headers: {
      authorization: `Bearer ${makeToken('user-regular')}`,
      'x-actor-role': 'USER'
    }
  });

  assert.equal(response.status, 403);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'FORBIDDEN');
});

test('RBAC: user status patch blocks moderator role (admin-only endpoint)', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000001/status`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${makeToken('moderator-user')}`,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'suspended', reason: 'rbac test path' })
  });

  assert.equal(response.status, 403);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'FORBIDDEN');
});

test('RBAC: user status patch allows admin role through authorization gate', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000001/status`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'suspended', reason: 'rbac test path' })
  });

  assert.equal(response.status, 412);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'PRECONDITION_REQUIRED');
  assert.equal(body.error.details?.reason, 'confirm_action_required');
});
