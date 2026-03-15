import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationEventStore } from './notification-event-store.js';

const seedRow = {
  id: '11111111-2222-4333-8444-555555555555',
  status: 'pending' as const,
  attemptCount: 0,
  nextAttemptAt: null,
  lastError: null,
  updatedAt: '2026-03-01T00:00:00.000Z'
};

test('marks notification event as sent and clears retry fields', () => {
  const store = new NotificationEventStore([seedRow]);

  const updated = store.updateDispatchResult({
    eventId: seedRow.id,
    status: 'sent',
    attempt: 1,
    nextAttemptAt: null
  });

  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  assert.equal(updated.record.status, 'sent');
  assert.equal(updated.record.attemptCount, 1);
  assert.equal(updated.record.lastError, null);
  assert.equal(updated.record.nextAttemptAt, null);
});

test('requires lastError + nextAttemptAt when status is failed', () => {
  const store = new NotificationEventStore([seedRow]);
  const result = store.updateDispatchResult({
    eventId: seedRow.id,
    status: 'failed',
    attempt: 1
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'VALIDATION_ERROR');
  assert.equal(result.reason, 'failed_requires_last_error');
});

test('blocks updates for already sent events', () => {
  const store = new NotificationEventStore([
    {
      ...seedRow,
      status: 'sent',
      attemptCount: 1
    }
  ]);

  const result = store.updateDispatchResult({
    eventId: seedRow.id,
    status: 'failed',
    attempt: 2,
    lastError: 'smtp timeout',
    nextAttemptAt: '2026-03-01T02:00:00.000Z'
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, 'INVALID_STATE_TRANSITION');
  assert.equal(result.reason, 'sent_event_immutable');
});
