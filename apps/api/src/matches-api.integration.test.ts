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
const { OperationStore } = await import('./operations/operation-store.js');
const server = createApiServer();
await new Promise<void>((resolve) => server.listen(0, resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;

const token = `Bearer ${Buffer.from(
  JSON.stringify({ sessionId: 'test-session', userId: '00000000-0000-0000-0000-000000000001' })
).toString('base64url')}`;

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('GET /api/v1/matches/:id returns match detail payload with vote summary', async () => {
  const response = await fetch(`${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20`);
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { id: string; voteSummary: { left: number; right: number; total: number } };
  };

  assert.equal(body.data.id, 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20');
  assert.deepEqual(body.data.voteSummary, { left: 0, right: 0, total: 0 });
});

test('POST /api/v1/admin/matches/:id/re-evaluate creates operation and blocks duplicate active request', async () => {
  const first = await fetch(`${baseUrl}/api/v1/admin/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/re-evaluate`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json',
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'idempotency-key': 're-eval-key-1'
    },
    body: JSON.stringify({ reason: 'Manual quality review after user report' })
  });

  assert.equal(first.status, 202);
  const firstBody = (await first.json()) as { data: { operationId: string } };
  assert.ok(firstBody.data.operationId);

  const second = await fetch(`${baseUrl}/api/v1/admin/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/re-evaluate`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json',
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'idempotency-key': 're-eval-key-2'
    },
    body: JSON.stringify({ reason: 'Manual quality review after user report' })
  });

  assert.equal(second.status, 409);
  const secondBody = (await second.json()) as { error: { code: string } };
  assert.ok(['ALREADY_EVALUATING', 'INVALID_STATE_TRANSITION'].includes(secondBody.error.code));
});

test('POST /api/v1/admin/matches/:id/re-evaluate replays on same idempotency-key', async () => {
  const first = await fetch(`${baseUrl}/api/v1/admin/matches/af58ca31-7d77-47cc-a371-ac0fd2fcefb2/re-evaluate`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json',
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'idempotency-key': 're-eval-key-replay'
    },
    body: JSON.stringify({ reason: 'Retry evaluation for failed provider attempt' })
  });
  assert.equal(first.status, 202);

  const replay = await fetch(`${baseUrl}/api/v1/admin/matches/af58ca31-7d77-47cc-a371-ac0fd2fcefb2/re-evaluate`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json',
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'idempotency-key': 're-eval-key-replay'
    },
    body: JSON.stringify({ reason: 'Retry evaluation for failed provider attempt' })
  });

  assert.equal(replay.status, 202);
  assert.equal(replay.headers.get('Idempotency-Replayed'), 'true');
});

test('POST /api/v1/admin/matches/:id/re-evaluate rolls back state when enqueue fails', async () => {
  const operationStore = new OperationStore();
  const isolatedServer = createApiServer({
    operationStore,
    matchEvaluationQueue: {
      async enqueue() {
        throw new Error('queue offline');
      }
    }
  });

  await new Promise<void>((resolve) => isolatedServer.listen(0, resolve));
  const isolatedAddress = isolatedServer.address();
  if (!isolatedAddress || typeof isolatedAddress === 'string') {
    throw new Error('Failed to bind isolated integration server');
  }

  const isolatedBaseUrl = `http://127.0.0.1:${isolatedAddress.port}`;

  try {
    const response = await fetch(`${isolatedBaseUrl}/api/v1/admin/matches/af58ca31-7d77-47cc-a371-ac0fd2fcefb2/re-evaluate`, {
      method: 'POST',
      headers: {
        authorization: token,
        'content-type': 'application/json',
        'x-actor-role': 'ADMIN',
        'x-confirm-action': 'true',
        'idempotency-key': 're-eval-enqueue-fail'
      },
      body: JSON.stringify({ reason: 'Retry evaluation for failed provider attempt' })
    });

    assert.equal(response.status, 503);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'SERVICE_UNAVAILABLE');
    assert.equal(body.error.details?.reason, 'match_evaluation_enqueue_failed');

    assert.equal(operationStore.get('missing-operation'), null);

    const retry = await fetch(`${isolatedBaseUrl}/api/v1/admin/matches/af58ca31-7d77-47cc-a371-ac0fd2fcefb2/re-evaluate`, {
      method: 'POST',
      headers: {
        authorization: token,
        'content-type': 'application/json',
        'x-actor-role': 'ADMIN',
        'x-confirm-action': 'true',
        'idempotency-key': 're-eval-after-rollback'
      },
      body: JSON.stringify({ reason: 'Retry evaluation for failed provider attempt' })
    });

    assert.equal(retry.status, 503);
    assert.equal(operationStore.get('missing-operation'), null);
  } finally {
    await new Promise<void>((resolve, reject) => {
      isolatedServer.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('POST /api/v1/matches rejects invalid idempotency-key format', async () => {
  const response = await fetch(`${baseUrl}/api/v1/matches`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json',
      'idempotency-key': 'invalid key with spaces'
    },
    body: JSON.stringify({
      leftCharacterId: '00000000-0000-4000-8000-000000000010',
      rightCharacterId: '00000000-0000-4000-8000-000000000011',
      title: 'Amber Lynx vs Steel Crane',
      description: 'format validation test'
    })
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_idempotency_key');
});

test('POST /api/v1/admin/matches/:id/re-evaluate rejects invalid idempotency-key format', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/re-evaluate`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json',
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'idempotency-key': 'contains space'
    },
    body: JSON.stringify({ reason: 'Manual quality review after user report' })
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_idempotency_key');
});

test('POST /api/v1/matches idempotency replay reuses original meta.requestId', async () => {
  const idempotencyKey = 'match-create-replay-key-1';
  const payload = {
    leftCharacterId: '00000000-0000-4000-8000-000000000012',
    rightCharacterId: '00000000-0000-4000-8000-000000000013',
    title: 'Silent Mole vs Neon Carp',
    description: 'idempotency replay request id check'
  };

  const first = await fetch(`${baseUrl}/api/v1/matches`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey
    },
    body: JSON.stringify(payload)
  });

  assert.equal(first.status, 201);
  const firstBody = (await first.json()) as { meta: { requestId: string } };

  const replay = await fetch(`${baseUrl}/api/v1/matches`, {
    method: 'POST',
    headers: {
      authorization: token,
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey
    },
    body: JSON.stringify(payload)
  });

  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('Idempotency-Replayed'), 'true');
  const replayBody = (await replay.json()) as { meta: { requestId: string } };
  assert.equal(replayBody.meta.requestId, firstBody.meta.requestId);
});

test('POST /api/v1/matches/:id/publish requires confirm header and allows owner creator publish', async () => {
  const ownerToken = `Bearer ${Buffer.from(
    JSON.stringify({ sessionId: 'creator-session', userId: '00000000-0000-0000-0000-000000000001' })
  ).toString('base64url')}`;

  const missingConfirm = await fetch(`${baseUrl}/api/v1/matches/d7c01d1a-ec8c-4eed-8f4d-fec6f72f4af0/publish`, {
    method: 'POST',
    headers: {
      authorization: ownerToken,
      'x-actor-role': 'CREATOR'
    }
  });

  assert.equal(missingConfirm.status, 412);

  const published = await fetch(`${baseUrl}/api/v1/matches/d7c01d1a-ec8c-4eed-8f4d-fec6f72f4af0/publish`, {
    method: 'POST',
    headers: {
      authorization: ownerToken,
      'x-actor-role': 'CREATOR',
      'x-confirm-action': 'true'
    }
  });

  assert.equal(published.status, 200);
  const body = (await published.json()) as { data: { id: string; publishedAt: string | null } };
  assert.equal(body.data.id, 'd7c01d1a-ec8c-4eed-8f4d-fec6f72f4af0');
  assert.ok(body.data.publishedAt);
});

test('POST /api/v1/matches/:id/publish is blocked when MATCH_PUBLISH_FREEZE is enabled', async () => {
  const previous = process.env.MATCH_PUBLISH_FREEZE;
  process.env.MATCH_PUBLISH_FREEZE = 'true';

  try {
    const ownerToken = `Bearer ${Buffer.from(
      JSON.stringify({ sessionId: 'creator-session', userId: '00000000-0000-0000-0000-000000000001' })
    ).toString('base64url')}`;

    const response = await fetch(`${baseUrl}/api/v1/matches/d7c01d1a-ec8c-4eed-8f4d-fec6f72f4af0/publish`, {
      method: 'POST',
      headers: {
        authorization: ownerToken,
        'x-actor-role': 'CREATOR',
        'x-confirm-action': 'true'
      }
    });

    assert.equal(response.status, 409);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'INVALID_STATE_TRANSITION');
    assert.equal(body.error.details?.reason, 'match_publish_frozen');
  } finally {
    if (previous === undefined) {
      delete process.env.MATCH_PUBLISH_FREEZE;
    } else {
      process.env.MATCH_PUBLISH_FREEZE = previous;
    }
  }
});
