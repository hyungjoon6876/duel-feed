import { after, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = 'c'.repeat(32);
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

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('matches cursor rejects filter mismatch when status changes between requests', async () => {
  const first = await fetch(`${baseUrl}/api/v1/matches?status=evaluated&limit=1`);
  assert.equal(first.status, 200);

  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(
    `${baseUrl}/api/v1/matches?status=evaluation_failed&cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`
  );
  assert.equal(second.status, 400);

  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('matches cursor rejects endpoint mismatch when reused on /characters', async () => {
  const first = await fetch(`${baseUrl}/api/v1/matches?limit=1`);
  assert.equal(first.status, 200);

  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(`${baseUrl}/api/v1/characters?cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`);
  assert.equal(second.status, 400);

  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_endpoint_mismatch');
});
