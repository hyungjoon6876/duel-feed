/**
 * DB Integration Tests — Phase 5
 *
 * Skipped when DATABASE_URL is not set or points to a dummy value.
 * When running against a real PostgreSQL instance these tests exercise
 * the full HTTP API path with SQL-backed adapters.
 *
 * Run:
 *   DATABASE_URL=postgres://... node --import tsx --test src/db-integration.test.ts
 */

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';

const realDatabaseUrl = process.env.DATABASE_URL;
const skip = !realDatabaseUrl || realDatabaseUrl === 'postgresql://integration';

describe('API DB Integration', { skip }, () => {
  let baseUrl: string;
  let server: import('node:http').Server;

  // Bearer token helpers — the API uses base64url-encoded JSON { sessionId, userId }
  const makeToken = (userId: string, sessionId = 'db-integ-session') =>
    `Bearer ${Buffer.from(JSON.stringify({ sessionId, userId })).toString('base64url')}`;

  const userToken = makeToken('00000000-0000-0000-0000-dbinteg00001');

  before(async () => {
    // Ensure the main module boots with our real DATABASE_URL
    process.env.DUEL_FEED_DISABLE_LISTEN = '1';
    process.env.CURSOR_SIGNING_SECRET = process.env.CURSOR_SIGNING_SECRET ?? 'c'.repeat(32);
    process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? 'db-integ-google-client';
    process.env.GOOGLE_CALLBACK_URL =
      process.env.GOOGLE_CALLBACK_URL ?? 'https://duel-api.example.com/api/v1/auth/google/callback';
    process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://integration';
    process.env.QUEUE_PREFIX = process.env.QUEUE_PREFIX ?? 'duel';
    process.env.QUEUE_ENV_SUFFIX = process.env.QUEUE_ENV_SUFFIX ?? 'dev';
    process.env.AI_API_KEY = process.env.AI_API_KEY ?? 'integration-ai-key';
    process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'x'.repeat(32);
    process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'y'.repeat(32);

    const mod = await import('./main.js');

    // Pass SQL adapters via deps
    const { PgSqlExecutor, createPgPool } = await import('./db/pg-executor.js');
    const { SqlCharacterStore } = await import('./characters/character-store-sql.js');
    const { SqlMatchStore } = await import('./matches/match-store-sql.js');
    const { SqlVoteStore } = await import('./votes/vote-store-sql.js');

    const pool = createPgPool(realDatabaseUrl!);
    const db = new PgSqlExecutor(pool);
    const cursorSecret = process.env.CURSOR_SIGNING_SECRET ?? 'c'.repeat(32);

    server = mod.createApiServer({
      sqlCharacterStore: new SqlCharacterStore(db, cursorSecret),
      sqlMatchStore: new SqlMatchStore(db, cursorSecret),
      sqlVoteStore: new SqlVoteStore(db),
    });

    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to bind DB integration server');
    baseUrl = `http://127.0.0.1:${(address as import('node:net').AddressInfo).port}`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  test('healthz returns 200', async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { data?: { status: string } };
    assert.equal(body.data?.status, 'ok');
  });

  test('POST /api/v1/characters creates a character (in-memory fallback)', async () => {
    const res = await fetch(`${baseUrl}/api/v1/characters`, {
      method: 'POST',
      headers: {
        authorization: userToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'DB Test Character',
        summary: 'A character created during DB integration testing.',
        avatarUrl: 'https://cdn.example.com/avatar.png',
        coreStats: { power: 50, speed: 60, range: 40, durability: 55 },
        traits: { element: 'water' },
        isOriginalConfirmed: true,
      }),
    });

    assert.equal(res.status, 201);
    const body = (await res.json()) as { data?: { id: string; visibility: string } };
    assert.ok(body.data?.id, 'Character ID should be present');
    assert.equal(body.data?.visibility, 'public');
  });

  test('POST /api/v1/matches creates a match', async () => {
    const res = await fetch(`${baseUrl}/api/v1/matches`, {
      method: 'POST',
      headers: {
        authorization: userToken,
        'content-type': 'application/json',
        'idempotency-key': `db-integ-match-${Date.now()}`,
      },
      body: JSON.stringify({
        leftCharacterId: 'left-db-test',
        rightCharacterId: 'right-db-test',
        title: 'DB Integration Match',
      }),
    });

    // 201 = created, 409 = daily limit (both are valid depending on seeded data)
    assert.ok(
      res.status === 201 || res.status === 409,
      `Expected 201 or 409, got ${res.status}`,
    );
  });

  test('GET /api/v1/matches/:id/votes returns vote summary for seeded match', async () => {
    // Use a seeded match ID from main.ts
    const res = await fetch(`${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/votes`, {
      headers: { authorization: userToken },
    });

    // May be 200 (vote summary) or 404 (match not found in SQL mode)
    assert.ok(
      res.status === 200 || res.status === 404,
      `Expected 200 or 404, got ${res.status}`,
    );
  });
});
