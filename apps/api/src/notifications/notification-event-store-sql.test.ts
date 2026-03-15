import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlNotificationEventStore } from './notification-event-store-sql.ts';
import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Mock SqlExecutor ---

type MockCall = { sql: string; params: unknown[] };

function createMockExecutor(handlers: {
  query?: (sql: string, params: unknown[]) => unknown[];
  queryOne?: (sql: string, params: unknown[]) => unknown;
  execute?: (sql: string, params: unknown[]) => number;
}): SqlExecutor & { calls: MockCall[] } {
  const calls: MockCall[] = [];
  return {
    calls,
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      calls.push({ sql, params });
      return (handlers.query?.(sql, params) ?? []) as T[];
    },
    async queryOne<T>(sql: string, params: unknown[] = []): Promise<T | null> {
      calls.push({ sql, params });
      return (handlers.queryOne?.(sql, params) ?? null) as T | null;
    },
    async execute(sql: string, params: unknown[] = []): Promise<number> {
      calls.push({ sql, params });
      return handlers.execute?.(sql, params) ?? 0;
    },
  };
}

const EVENT_ROW = {
  id: 'evt-1',
  event_type: 'match_result',
  recipient_user_id: 'user-1',
  channel: 'email',
  payload: { matchId: 'match-1' },
  payload_hash: 'abc123',
  dedupe_key: 'match_result:match-1:user-1',
  status: 'pending',
  attempt_count: 0,
  next_attempt_at: null,
  last_error: null,
  created_at: '2026-03-15T00:00:00.000Z',
  updated_at: '2026-03-15T00:00:00.000Z',
};

// --- create ---

test('create inserts notification event and returns mapped record', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...EVENT_ROW }),
  });
  const store = new SqlNotificationEventStore(db);

  const result = await store.create({
    eventType: 'match_result',
    recipientUserId: 'user-1',
    channel: 'email',
    payload: { matchId: 'match-1' },
    payloadHash: 'abc123',
    dedupeKey: 'match_result:match-1:user-1',
  });

  assert.equal(result.id, 'evt-1');
  assert.equal(result.eventType, 'match_result');
  assert.equal(result.recipientUserId, 'user-1');
  assert.equal(result.channel, 'email');
  assert.equal(result.status, 'pending');
  assert.equal(result.attemptCount, 0);
  assert.equal(result.dedupeKey, 'match_result:match-1:user-1');

  assert.match(db.calls[0].sql, /INSERT INTO notification_events/);
  assert.match(db.calls[0].sql, /RETURNING/);
});

// --- getById ---

test('getById returns mapped record when row exists', async () => {
  const db = createMockExecutor({
    queryOne: () => ({ ...EVENT_ROW }),
  });
  const store = new SqlNotificationEventStore(db);

  const result = await store.getById('evt-1');

  assert.ok(result);
  assert.equal(result.id, 'evt-1');
  assert.equal(result.eventType, 'match_result');
  assert.equal(result.payloadHash, 'abc123');
});

test('getById returns null when row is missing', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlNotificationEventStore(db);

  const result = await store.getById('nonexistent');
  assert.equal(result, null);
});

// --- updateDispatchResult ---

test('updateDispatchResult updates status and returns mapped record', async () => {
  const sentRow = {
    ...EVENT_ROW,
    status: 'sent',
    attempt_count: 1,
    updated_at: '2026-03-15T01:00:00.000Z',
  };

  const db = createMockExecutor({
    queryOne: () => sentRow,
  });
  const store = new SqlNotificationEventStore(db);

  const result = await store.updateDispatchResult('evt-1', {
    status: 'sent',
    attemptCount: 1,
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.record.status, 'sent');
    assert.equal(result.record.attemptCount, 1);
  }

  assert.match(db.calls[0].sql, /UPDATE notification_events/);
  assert.match(db.calls[0].sql, /SET status = \$2/);
  assert.match(db.calls[0].sql, /updated_at = NOW\(\)/);
});

test('updateDispatchResult with failure status passes error and next attempt', async () => {
  const failedRow = {
    ...EVENT_ROW,
    status: 'failed',
    attempt_count: 2,
    last_error: 'smtp timeout',
    next_attempt_at: '2026-03-15T02:00:00.000Z',
    updated_at: '2026-03-15T01:00:00.000Z',
  };

  const db = createMockExecutor({
    queryOne: () => failedRow,
  });
  const store = new SqlNotificationEventStore(db);

  const result = await store.updateDispatchResult('evt-1', {
    status: 'failed',
    attemptCount: 2,
    lastError: 'smtp timeout',
    nextAttemptAt: '2026-03-15T02:00:00.000Z',
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.record.status, 'failed');
    assert.equal(result.record.lastError, 'smtp timeout');
    assert.equal(result.record.nextAttemptAt, '2026-03-15T02:00:00.000Z');
  }

  assert.equal(db.calls[0].params[3], 'smtp timeout');
  assert.equal(db.calls[0].params[4], '2026-03-15T02:00:00.000Z');
});

test('updateDispatchResult returns RESOURCE_NOT_FOUND when no row updated', async () => {
  const db = createMockExecutor({ queryOne: () => null });
  const store = new SqlNotificationEventStore(db);

  const result = await store.updateDispatchResult('nonexistent', {
    status: 'sent',
    attemptCount: 1,
  });

  assert.deepEqual(result, { ok: false, code: 'RESOURCE_NOT_FOUND' });
});
