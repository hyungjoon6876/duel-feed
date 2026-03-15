import { after, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = process.env.CURSOR_SIGNING_SECRET ?? 'c'.repeat(32);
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

const token = `Bearer ${Buffer.from(
  JSON.stringify({ sessionId: 'vote-session', userId: '00000000-0000-0000-0000-000000000021' })
).toString('base64url')}`;

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('POST /api/v1/matches/:id/votes creates vote once and blocks duplicate', async () => {
  const first = await fetch(`${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/votes`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ side: 'left' })
  });

  assert.equal(first.status, 201);
  const firstBody = (await first.json()) as { data: { matchId: string; side: string } };
  assert.equal(firstBody.data.matchId, 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20');
  assert.equal(firstBody.data.side, 'left');

  const duplicate = await fetch(`${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/votes`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ side: 'right' })
  });

  assert.equal(duplicate.status, 409);
  const duplicateBody = (await duplicate.json()) as { error: { code: string } };
  assert.equal(duplicateBody.error.code, 'ALREADY_VOTED');
});

test('POST /api/v1/matches/:id/votes rejects non-open match status', async () => {
  const creatorToken = `Bearer ${Buffer.from(
    JSON.stringify({ sessionId: 'creator-session-vote', userId: '00000000-0000-0000-0000-000000000031' })
  ).toString('base64url')}`;

  const created = await fetch(`${baseUrl}/api/v1/matches`, {
    method: 'POST',
    headers: {
      authorization: creatorToken,
      'x-actor-role': 'CREATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      leftCharacterId: '00000000-0000-4000-8000-000000000041',
      rightCharacterId: '00000000-0000-4000-8000-000000000042',
      title: 'Draft-like evaluating match for vote gate'
    })
  });

  assert.equal(created.status, 201);
  const createdBody = (await created.json()) as { data: { id: string } };

  const response = await fetch(`${baseUrl}/api/v1/matches/${createdBody.data.id}/votes`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ side: 'left' })
  });

  assert.equal(response.status, 409);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'MATCH_NOT_OPEN_FOR_VOTE');
});
