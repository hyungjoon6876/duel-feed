import { createHash } from 'node:crypto';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeCursor } from '@duel-feed/types';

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

const { createApiServer } = await import('../main.js');
const server = createApiServer();
await new Promise<void>((resolve) => server.listen(0, resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;

function makeToken(userId: string) {
  return `Bearer ${Buffer.from(JSON.stringify({ sessionId: `session-${userId}`, userId })).toString('base64url')}`;
}

async function createCharacter(options: { token: string; isOriginalConfirmed: boolean; name: string }) {
  return fetch(`${baseUrl}/api/v1/characters`, {
    method: 'POST',
    headers: {
      authorization: options.token,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      name: options.name,
      summary: `${options.name} summary`,
      avatarUrl: `https://cdn.duel-feed.local/characters/${encodeURIComponent(options.name)}.png`,
      coreStats: { power: 77, speed: 66, range: 55, durability: 44 },
      traits: { element: 'void' },
      isOriginalConfirmed: options.isOriginalConfirmed
    })
  });
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('character create/get/list only exposes currently public characters in feed', async () => {
  const creatorToken = makeToken('00000000-0000-0000-0000-000000000071');
  const moderatorToken = makeToken('00000000-0000-0000-0000-000000000072');

  const publicCreate = await createCharacter({
    token: creatorToken,
    isOriginalConfirmed: true,
    name: 'Aurora Lynx'
  });
  assert.equal(publicCreate.status, 201);
  const publicBody = (await publicCreate.json()) as { data: { id: string; visibility: string } };
  assert.equal(publicBody.data.visibility, 'public');

  const getPublic = await fetch(`${baseUrl}/api/v1/characters/${publicBody.data.id}`);
  assert.equal(getPublic.status, 200);
  const getPublicBody = (await getPublic.json()) as { data: { name: string; visibility: string } };
  assert.equal(getPublicBody.data.name, 'Aurora Lynx');
  assert.equal(getPublicBody.data.visibility, 'public');

  const hideFromFeed = await fetch(`${baseUrl}/api/v1/characters/${publicBody.data.id}`, {
    method: 'PATCH',
    headers: {
      authorization: moderatorToken,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ visibility: 'limited' })
  });
  assert.equal(hideFromFeed.status, 200);

  const list = await fetch(`${baseUrl}/api/v1/characters?limit=10`);
  assert.equal(list.status, 200);
  const listBody = (await list.json()) as { data: { items: Array<{ id: string; name: string }> } };
  const listedIds = new Set(listBody.data.items.map((item) => item.id));
  assert.ok(!listedIds.has(publicBody.data.id));
});

test('character get hides limited characters from strangers while allowing owner and moderator access', async () => {
  const ownerToken = makeToken('00000000-0000-0000-0000-000000000074');
  const strangerToken = makeToken('00000000-0000-0000-0000-000000000075');
  const moderatorToken = makeToken('00000000-0000-0000-0000-000000000076');

  const created = await createCharacter({
    token: ownerToken,
    isOriginalConfirmed: true,
    name: 'Hidden Ember'
  });
  assert.equal(created.status, 201);
  const createdBody = (await created.json()) as { data: { id: string } };

  const limitResponse = await fetch(`${baseUrl}/api/v1/characters/${createdBody.data.id}`, {
    method: 'PATCH',
    headers: {
      authorization: moderatorToken,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ visibility: 'limited' })
  });
  assert.equal(limitResponse.status, 200);

  const strangerGet = await fetch(`${baseUrl}/api/v1/characters/${createdBody.data.id}`, {
    headers: {
      authorization: strangerToken
    }
  });
  assert.equal(strangerGet.status, 404);

  const ownerGet = await fetch(`${baseUrl}/api/v1/characters/${createdBody.data.id}`, {
    headers: {
      authorization: ownerToken
    }
  });
  assert.equal(ownerGet.status, 200);
  const ownerBody = (await ownerGet.json()) as { data: { visibility: string; name: string } };
  assert.equal(ownerBody.data.visibility, 'limited');
  assert.equal(ownerBody.data.name, 'Hidden Ember');

  const moderatorGet = await fetch(`${baseUrl}/api/v1/characters/${createdBody.data.id}`, {
    headers: {
      authorization: moderatorToken,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(moderatorGet.status, 200);
});

test('character patch is limited to owner unless moderator', async () => {
  const ownerToken = makeToken('00000000-0000-0000-0000-000000000081');
  const strangerToken = makeToken('00000000-0000-0000-0000-000000000082');
  const moderatorToken = makeToken('00000000-0000-0000-0000-000000000083');

  const created = await createCharacter({
    token: ownerToken,
    isOriginalConfirmed: true,
    name: 'Patch Target'
  });
  assert.equal(created.status, 201);
  const createdBody = (await created.json()) as { data: { id: string } };

  const forbiddenPatch = await fetch(`${baseUrl}/api/v1/characters/${createdBody.data.id}`, {
    method: 'PATCH',
    headers: {
      authorization: strangerToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ summary: 'stranger update should fail' })
  });
  assert.equal(forbiddenPatch.status, 403);
  const forbiddenBody = (await forbiddenPatch.json()) as { error: { code: string } };
  assert.equal(forbiddenBody.error.code, 'FORBIDDEN');

  const moderatorPatch = await fetch(`${baseUrl}/api/v1/characters/${createdBody.data.id}`, {
    method: 'PATCH',
    headers: {
      authorization: moderatorToken,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ summary: 'moderator approved summary', visibility: 'limited' })
  });
  assert.equal(moderatorPatch.status, 200);
  const moderatorBody = (await moderatorPatch.json()) as {
    data: { summary: string; visibility: string; updatedAt: string };
  };
  assert.equal(moderatorBody.data.summary, 'moderator approved summary');
  assert.equal(moderatorBody.data.visibility, 'limited');
  assert.ok(moderatorBody.data.updatedAt);
});

test('character list exposes limited/hidden entries only to the owner or moderator', async () => {
  const ownerToken = makeToken('00000000-0000-0000-0000-000000000091');
  const strangerToken = makeToken('00000000-0000-0000-0000-000000000092');
  const moderatorToken = makeToken('00000000-0000-0000-0000-000000000093');

  const limitedCreate = await createCharacter({
    token: ownerToken,
    isOriginalConfirmed: true,
    name: 'Owner Limited'
  });
  assert.equal(limitedCreate.status, 201);
  const limitedBody = (await limitedCreate.json()) as { data: { id: string } };

  const limitedPatch = await fetch(`${baseUrl}/api/v1/characters/${limitedBody.data.id}`, {
    method: 'PATCH',
    headers: {
      authorization: moderatorToken,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ visibility: 'limited' })
  });
  assert.equal(limitedPatch.status, 200);

  const hiddenCreate = await createCharacter({
    token: ownerToken,
    isOriginalConfirmed: true,
    name: 'Owner Hidden'
  });
  assert.equal(hiddenCreate.status, 201);
  const hiddenBody = (await hiddenCreate.json()) as { data: { id: string; visibility: string } };

  const hiddenPatch = await fetch(`${baseUrl}/api/v1/characters/${hiddenBody.data.id}`, {
    method: 'PATCH',
    headers: {
      authorization: ownerToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ visibility: 'hidden' })
  });
  assert.equal(hiddenPatch.status, 200);

  const anonymousLimited = await fetch(`${baseUrl}/api/v1/characters?visibility=limited&limit=10`);
  assert.equal(anonymousLimited.status, 401);

  const strangerLimited = await fetch(`${baseUrl}/api/v1/characters?visibility=limited&limit=10`, {
    headers: { authorization: strangerToken }
  });
  assert.equal(strangerLimited.status, 200);
  const strangerLimitedBody = (await strangerLimited.json()) as { data: { items: Array<{ id: string }> } };
  assert.equal(strangerLimitedBody.data.items.length, 0);

  const ownerLimited = await fetch(`${baseUrl}/api/v1/characters?visibility=limited&limit=10`, {
    headers: { authorization: ownerToken }
  });
  assert.equal(ownerLimited.status, 200);
  const ownerLimitedBody = (await ownerLimited.json()) as { data: { items: Array<{ id: string; name: string }> } };
  assert.deepEqual(ownerLimitedBody.data.items.map((item) => item.id), [limitedBody.data.id]);

  const ownerHidden = await fetch(`${baseUrl}/api/v1/characters?visibility=hidden&limit=10`, {
    headers: { authorization: ownerToken }
  });
  assert.equal(ownerHidden.status, 200);
  const ownerHiddenBody = (await ownerHidden.json()) as { data: { items: Array<{ id: string; name: string }> } };
  assert.deepEqual(ownerHiddenBody.data.items.map((item) => item.id), [hiddenBody.data.id]);

  const moderatorHidden = await fetch(`${baseUrl}/api/v1/characters?visibility=hidden&limit=10`, {
    headers: {
      authorization: moderatorToken,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(moderatorHidden.status, 200);
  const moderatorHiddenBody = (await moderatorHidden.json()) as { data: { items: Array<{ id: string }> } };
  assert.ok(moderatorHiddenBody.data.items.some((item) => item.id === hiddenBody.data.id));
});

test('characters cursor rejects signed filter drift even when visibility stays otherwise valid', async () => {
  const forgedCursor = encodeCursor(
    {
      endpoint: 'GET:/characters',
      sortKey: '2026-03-01T00:00:00.000Z',
      id: '11111111-aaaa-4a7f-b6ef-f3db6af7ba20',
      issuedAt: new Date().toISOString(),
      filterHash: 'forged-visibility-hash'
    },
    process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret'
  );

  const response = await fetch(`${baseUrl}/api/v1/characters?cursor=${encodeURIComponent(forgedCursor)}`);
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'cursor_filter_mismatch');
});

test('characters cursor rejects expired signed cursors', async () => {
  const filterHash = createHash('sha256').update(JSON.stringify({ visibility: 'public' })).digest('hex');
  const expiredCursor = encodeCursor(
    {
      endpoint: 'GET:/characters',
      sortKey: '2026-03-01T00:00:00.000Z',
      id: '11111111-aaaa-4a7f-b6ef-f3db6af7ba20',
      issuedAt: '2025-01-01T00:00:00.000Z',
      filterHash
    },
    process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret'
  );

  const response = await fetch(`${baseUrl}/api/v1/characters?cursor=${encodeURIComponent(expiredCursor)}`);
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'cursor_expired');
});
