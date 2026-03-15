import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlCharacterStore } from './character-store-sql.ts';
import { verifyCursor } from '../cursor/signed-cursor.ts';
import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Mock SqlExecutor ---

type Call = { sql: string; params: unknown[] };

function createMockExecutor(opts: {
  queryRows?: Record<string, unknown>[][];
  queryOneRow?: Record<string, unknown> | null;
}): SqlExecutor & { calls: Call[] } {
  let queryCallIdx = 0;
  const calls: Call[] = [];

  return {
    calls,

    async query<T>(_sql: string, params?: unknown[]): Promise<T[]> {
      calls.push({ sql: _sql, params: params ?? [] });
      const rows = opts.queryRows?.[queryCallIdx] ?? [];
      queryCallIdx++;
      return rows as T[];
    },

    async queryOne<T>(_sql: string, params?: unknown[]): Promise<T | null> {
      calls.push({ sql: _sql, params: params ?? [] });
      return (opts.queryOneRow ?? null) as T | null;
    },

    async execute(_sql: string, params?: unknown[]): Promise<number> {
      calls.push({ sql: _sql, params: params ?? [] });
      return 0;
    },
  };
}

// --- Test fixture ---

const NOW = '2026-03-10T12:00:00.000Z';

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'char-1',
    creator_user_id: 'user-1',
    name: 'Blazeborn',
    summary: 'A fire elemental warrior',
    avatar_url: 'https://cdn.example.com/blaze.png',
    core_stats: { power: 80, speed: 60, range: 40, durability: 70 },
    traits: { element: 'fire', alignment: 'chaotic' },
    meta: {},
    is_original_confirmed: true,
    visibility: 'public',
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

// --- Tests ---

test('get returns character by id', async () => {
  const row = makeRow();
  const db = createMockExecutor({ queryOneRow: row });
  const store = new SqlCharacterStore(db);

  const result = await store.get('char-1');

  assert.ok(result);
  assert.equal(result.id, 'char-1');
  assert.equal(result.creatorUserId, 'user-1');
  assert.equal(result.name, 'Blazeborn');
  assert.equal(result.summary, 'A fire elemental warrior');
  assert.equal(result.avatarUrl, 'https://cdn.example.com/blaze.png');
  assert.deepEqual(result.coreStats, { power: 80, speed: 60, range: 40, durability: 70 });
  assert.deepEqual(result.traits, { element: 'fire', alignment: 'chaotic' });
  assert.equal(result.isOriginalConfirmed, true);
  assert.equal(result.visibility, 'public');
  assert.equal(result.createdAt, NOW);
  assert.equal(result.updatedAt, NOW);

  // Verify the SQL was called with correct params
  assert.equal(db.calls.length, 1);
  assert.deepEqual(db.calls[0]!.params, ['char-1']);
});

test('get returns null if not found', async () => {
  const db = createMockExecutor({ queryOneRow: null });
  const store = new SqlCharacterStore(db);

  const result = await store.get('nonexistent');

  assert.equal(result, null);
  assert.equal(db.calls.length, 1);
  assert.deepEqual(db.calls[0]!.params, ['nonexistent']);
});

test('create inserts and returns character', async () => {
  const row = makeRow();
  const db = createMockExecutor({ queryRows: [[row]] });
  const store = new SqlCharacterStore(db);

  const result = await store.create({
    creatorUserId: 'user-1',
    name: 'Blazeborn',
    summary: 'A fire elemental warrior',
    avatarUrl: 'https://cdn.example.com/blaze.png',
    coreStats: { power: 80, speed: 60, range: 40, durability: 70 },
    traits: { element: 'fire', alignment: 'chaotic' },
    isOriginalConfirmed: true,
  });

  assert.equal(result.id, 'char-1');
  assert.equal(result.creatorUserId, 'user-1');
  assert.equal(result.name, 'Blazeborn');
  assert.deepEqual(result.coreStats, { power: 80, speed: 60, range: 40, durability: 70 });
  assert.deepEqual(result.traits, { element: 'fire', alignment: 'chaotic' });
  assert.equal(result.visibility, 'public');

  // Verify JSON.stringify was applied to jsonb params
  assert.equal(db.calls.length, 1);
  const params = db.calls[0]!.params;
  assert.equal(params[0], 'user-1');
  assert.equal(params[1], 'Blazeborn');
  assert.equal(params[4], JSON.stringify({ power: 80, speed: 60, range: 40, durability: 70 }));
  assert.equal(params[5], JSON.stringify({ element: 'fire', alignment: 'chaotic' }));
  assert.equal(params[6], true);
});

test('listPublic returns items with cursor', async () => {
  const row1 = makeRow({ id: 'char-1', created_at: '2026-03-10T14:00:00.000Z' });
  const row2 = makeRow({ id: 'char-2', created_at: '2026-03-10T13:00:00.000Z' });
  const row3 = makeRow({ id: 'char-3', created_at: '2026-03-10T12:00:00.000Z' });

  // 3 rows returned for limit=2 means hasMore=true
  const db = createMockExecutor({ queryRows: [[row1, row2, row3]] });
  const store = new SqlCharacterStore(db);

  const result = await store.listPublic({ limit: 2 });

  assert.equal(result.items.length, 2);
  assert.equal(result.items[0]!.id, 'char-1');
  assert.equal(result.items[1]!.id, 'char-2');
  assert.equal(result.nextCursor, '2026-03-10T13:00:00.000Z:char-2');

  // Verify limit+1 pattern: requested limit 2, SQL param is 3
  assert.equal(db.calls[0]!.params[0], 3);
});

test('listPublic with cursor passes cursor params', async () => {
  const row1 = makeRow({ id: 'char-4' });
  const db = createMockExecutor({ queryRows: [[row1]] });
  const store = new SqlCharacterStore(db);

  const result = await store.listPublic({
    limit: 10,
    cursor: '2026-03-10T13:00:00.000Z:char-2',
  });

  assert.equal(result.items.length, 1);
  assert.equal(result.nextCursor, undefined);

  // Verify cursor decomposition into params
  const params = db.calls[0]!.params;
  assert.equal(params[0], 11); // limit+1
  assert.equal(params[1], '2026-03-10T13:00:00.000Z');
  assert.equal(params[2], 'char-2');

  // Verify the SQL contains the cursor clause
  assert.ok(db.calls[0]!.sql.includes('(created_at, id) < ($2, $3)'));
});

test('patch with owner succeeds', async () => {
  const updatedRow = makeRow({ name: 'Blazeborn Mk II', updated_at: '2026-03-10T15:00:00.000Z' });
  const db = createMockExecutor({ queryRows: [[updatedRow]] });
  const store = new SqlCharacterStore(db);

  const result = await store.patch(
    'char-1',
    { name: 'Blazeborn Mk II' },
    { userId: 'user-1', role: 'CREATOR' },
  );

  assert.ok(result);
  assert.equal(result.name, 'Blazeborn Mk II');
  assert.equal(result.updatedAt, '2026-03-10T15:00:00.000Z');

  // Non-privileged role: WHERE clause should include ownership guard
  const wherePart = db.calls[0]!.sql.split('WHERE')[1]!;
  assert.ok(wherePart.includes('creator_user_id'));
  // Params: name, id, creator_user_id
  const params = db.calls[0]!.params;
  assert.equal(params[0], 'Blazeborn Mk II');
  assert.equal(params[1], 'char-1');
  assert.equal(params[2], 'user-1');
});

test('patch with non-owner USER returns null (filtered by WHERE)', async () => {
  // Empty result simulates WHERE clause filtering out non-owner
  const db = createMockExecutor({ queryRows: [[]] });
  const store = new SqlCharacterStore(db);

  const result = await store.patch(
    'char-1',
    { name: 'Hacked Name' },
    { userId: 'attacker-99', role: 'USER' },
  );

  assert.equal(result, null);

  // Verify ownership guard was included in WHERE clause
  const wherePart = db.calls[0]!.sql.split('WHERE')[1]!;
  assert.ok(wherePart.includes('creator_user_id'));
  const params = db.calls[0]!.params;
  assert.equal(params[2], 'attacker-99');
});

test('patch with ADMIN omits ownership guard', async () => {
  const updatedRow = makeRow({ name: 'Admin Override' });
  const db = createMockExecutor({ queryRows: [[updatedRow]] });
  const store = new SqlCharacterStore(db);

  const result = await store.patch(
    'char-1',
    { name: 'Admin Override' },
    { userId: 'admin-1', role: 'ADMIN' },
  );

  assert.ok(result);
  assert.equal(result.name, 'Admin Override');

  // Privileged role: WHERE clause should NOT include ownership guard
  const whereClause = db.calls[0]!.sql.split('WHERE')[1]!.split('RETURNING')[0]!;
  assert.ok(!whereClause.includes('creator_user_id'));
  // Params: name, id (no creator_user_id)
  assert.equal(db.calls[0]!.params.length, 2);
});

test('patch with jsonb fields stringifies values', async () => {
  const newStats = { power: 99, speed: 99, range: 99, durability: 99 };
  const newTraits = { element: 'void' };
  const updatedRow = makeRow({ core_stats: newStats, traits: newTraits });
  const db = createMockExecutor({ queryRows: [[updatedRow]] });
  const store = new SqlCharacterStore(db);

  await store.patch(
    'char-1',
    { coreStats: newStats, traits: newTraits },
    { userId: 'user-1', role: 'CREATOR' },
  );

  const params = db.calls[0]!.params;
  // coreStats and traits should be stringified
  assert.equal(params[0], JSON.stringify(newStats));
  assert.equal(params[1], JSON.stringify(newTraits));
});

// --- Signed cursor wiring ---

const CURSOR_SECRET = 'test-cursor-secret-32chars!!!!!';

test('listPublic with cursorSecret signs the nextCursor', async () => {
  const row1 = makeRow({ id: 'char-1', created_at: '2026-03-10T14:00:00.000Z' });
  const row2 = makeRow({ id: 'char-2', created_at: '2026-03-10T13:00:00.000Z' });
  const row3 = makeRow({ id: 'char-3', created_at: '2026-03-10T12:00:00.000Z' });

  const db = createMockExecutor({ queryRows: [[row1, row2, row3]] });
  const store = new SqlCharacterStore(db, CURSOR_SECRET);

  const result = await store.listPublic({ limit: 2 });

  assert.equal(result.items.length, 2);
  assert.ok(result.nextCursor);

  // nextCursor should be a signed cursor (contains a dot separator)
  assert.ok(result.nextCursor.includes('.'));

  // Verify the signed cursor decodes correctly
  const verified = verifyCursor(result.nextCursor, CURSOR_SECRET, 'characters.listPublic');
  assert.equal(verified.ok, true);
  if (verified.ok) {
    assert.equal(verified.data.ts, '2026-03-10T13:00:00.000Z');
    assert.equal(verified.data.id, 'char-2');
    assert.equal(verified.data.endpoint, 'characters.listPublic');
  }
});

test('listPublic with cursorSecret verifies incoming signed cursor', async () => {
  const row1 = makeRow({ id: 'char-4' });
  const db = createMockExecutor({ queryRows: [[row1]] });
  const store = new SqlCharacterStore(db, CURSOR_SECRET);

  // First generate a signed cursor
  const row2 = makeRow({ id: 'char-2', created_at: '2026-03-10T13:00:00.000Z' });
  const row3 = makeRow({ id: 'char-3', created_at: '2026-03-10T12:00:00.000Z' });
  const dbForSign = createMockExecutor({ queryRows: [[row1, row2, row3]] });
  const storeForSign = new SqlCharacterStore(dbForSign, CURSOR_SECRET);
  const firstResult = await storeForSign.listPublic({ limit: 2 });

  // Use the signed cursor in a subsequent request
  const result = await store.listPublic({
    limit: 10,
    cursor: firstResult.nextCursor!,
  });

  assert.equal(result.items.length, 1);
  // Verify the cursor was decomposed into SQL params
  const params = db.calls[0]!.params;
  assert.equal(params[1], '2026-03-10T13:00:00.000Z');
  assert.equal(params[2], 'char-2');
});

test('listPublic with cursorSecret rejects tampered cursor', async () => {
  const db = createMockExecutor({ queryRows: [[]] });
  const store = new SqlCharacterStore(db, CURSOR_SECRET);

  const result = await store.listPublic({
    limit: 10,
    cursor: 'tampered.cursor',
  });

  // Tampered cursor should result in empty list and no DB call
  assert.equal(result.items.length, 0);
  assert.equal(db.calls.length, 0);
});

test('listPublic with cursorSecret rejects cursor for wrong endpoint', async () => {
  // Sign a cursor with a different endpoint
  const { signCursor } = await import('../cursor/signed-cursor.ts');
  const wrongEndpointCursor = signCursor(
    { endpoint: 'matches.list', ts: '2026-03-10T13:00:00.000Z', id: 'char-2' },
    CURSOR_SECRET,
  );

  const db = createMockExecutor({ queryRows: [[]] });
  const store = new SqlCharacterStore(db, CURSOR_SECRET);

  const result = await store.listPublic({
    limit: 10,
    cursor: wrongEndpointCursor,
  });

  // Wrong endpoint should result in empty list and no DB call
  assert.equal(result.items.length, 0);
  assert.equal(db.calls.length, 0);
});
