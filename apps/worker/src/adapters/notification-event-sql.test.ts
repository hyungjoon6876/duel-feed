import test from 'node:test';
import assert from 'node:assert/strict';
import type { SqlExecutor } from './sql-executor.ts';
import { SqlNotificationEventAdapter } from './notification-event-sql.ts';

// --- Fake SqlExecutor ---

function createFakeDb(options: {
  queryResult?: unknown;
  executeResult?: number;
}): SqlExecutor {
  return {
    async queryOne() {
      return options.queryResult ?? null;
    },
    async execute() {
      return options.executeResult ?? 0;
    },
  };
}

// --- Tests ---

test('getEvent returns snapshot for existing event', async () => {
  const db = createFakeDb({
    queryResult: {
      id: 'evt-1',
      status: 'pending',
      attempt_count: 2,
      channel: 'email',
      payload: { subject: 'Hello', body: 'World' },
    },
  });
  const adapter = new SqlNotificationEventAdapter(db);

  const snapshot = await adapter.getEvent('evt-1');

  assert.ok(snapshot);
  assert.equal(snapshot.id, 'evt-1');
  assert.equal(snapshot.status, 'pending');
  assert.equal(snapshot.attemptCount, 2);
  assert.equal(snapshot.channel, 'email');
  assert.deepEqual(snapshot.payload, { subject: 'Hello', body: 'World' });
});

test('getEvent returns null when not found', async () => {
  const db = createFakeDb({ queryResult: null });
  const adapter = new SqlNotificationEventAdapter(db);

  const snapshot = await adapter.getEvent('nonexistent');

  assert.equal(snapshot, null);
});

test('markSent returns ok when update succeeds', async () => {
  const db = createFakeDb({ executeResult: 1 });
  const adapter = new SqlNotificationEventAdapter(db);

  const result = await adapter.markSent('evt-1');

  assert.deepEqual(result, { ok: true });
});

test('markSent returns error when already sent', async () => {
  const db = createFakeDb({ executeResult: 0 });
  const adapter = new SqlNotificationEventAdapter(db);

  const result = await adapter.markSent('evt-1');

  assert.deepEqual(result, { ok: false, code: 'INVALID_STATE_TRANSITION' });
});

test('markFailed returns ok on success', async () => {
  const db = createFakeDb({ executeResult: 1 });
  const adapter = new SqlNotificationEventAdapter(db);

  const result = await adapter.markFailed('evt-1', {
    attempt: 3,
    lastError: 'smtp_timeout',
    nextAttemptAt: '2026-03-07T12:00:00.000Z',
  });

  assert.deepEqual(result, { ok: true });
});

test('markFailed returns error when event not found', async () => {
  const db = createFakeDb({ executeResult: 0 });
  const adapter = new SqlNotificationEventAdapter(db);

  const result = await adapter.markFailed('nonexistent', {
    attempt: 1,
    lastError: 'network_error',
    nextAttemptAt: null,
  });

  assert.deepEqual(result, { ok: false, code: 'NOT_FOUND' });
});
