import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleNotificationDelivery,
  type NotificationHandlerDeps,
  type NotificationEventAdapter,
  type NotificationEventSnapshot,
  type ChannelProvider,
  type NotificationFailureCode
} from './notification-delivery-handler.ts';
import type { NotificationDeliveryJob } from '@duel-feed/types';

// --- Test helpers ---

function makeJob(overrides: Partial<NotificationDeliveryJob> = {}): NotificationDeliveryJob {
  return {
    jobVersion: 1,
    eventId: 'evt-001',
    eventType: 'report_decision',
    channel: 'in_app',
    recipientUserId: 'user-001',
    attempt: 1,
    traceId: 'trace-001',
    ...overrides
  };
}

function makeEvent(overrides: Partial<NotificationEventSnapshot> = {}): NotificationEventSnapshot {
  return {
    id: 'evt-001',
    status: 'pending',
    attemptCount: 0,
    channel: 'in_app',
    payload: { message: 'Your report has been reviewed' },
    ...overrides
  };
}

function createMockEvents(event: NotificationEventSnapshot | null = makeEvent()): NotificationEventAdapter & {
  sentIds: string[];
  failedCalls: Array<{ eventId: string; attempt: number; lastError: string; nextAttemptAt: string | null }>;
} {
  const sentIds: string[] = [];
  const failedCalls: Array<{ eventId: string; attempt: number; lastError: string; nextAttemptAt: string | null }> = [];
  return {
    sentIds,
    failedCalls,
    async getEvent(eventId) {
      return event?.id === eventId ? event : null;
    },
    async markSent(eventId) {
      sentIds.push(eventId);
      return { ok: true as const };
    },
    async markFailed(eventId, input) {
      failedCalls.push({ eventId, ...input });
      return { ok: true as const };
    }
  };
}

function createMockChannel(result: 'success' | NotificationFailureCode = 'success'): ChannelProvider {
  return {
    async dispatch(_input) {
      if (result === 'success') {
        return { ok: true as const };
      }
      return { ok: false as const, failureCode: result, message: `Mock failure: ${result}` };
    }
  };
}

function makeDeps(overrides: Partial<NotificationHandlerDeps> = {}): NotificationHandlerDeps {
  return {
    events: createMockEvents(),
    channel: createMockChannel(),
    ...overrides
  };
}

// --- Tests ---

test('success: dispatches and marks event as sent (PLAN 9.12 rule 3)', async () => {
  const events = createMockEvents();
  const deps: NotificationHandlerDeps = { events, channel: createMockChannel() };
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'sent');
  assert.equal(result.eventId, 'evt-001');
  assert.deepEqual(events.sentIds, ['evt-001']);
  assert.equal(events.failedCalls.length, 0);
});

test('noop: event not found', async () => {
  const deps = makeDeps({ events: createMockEvents(null) });
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'event_not_found');
  }
});

test('dispatch uses persisted event channel instead of job payload channel', async () => {
  const events = createMockEvents(makeEvent({ channel: 'email' }));
  const seen: Array<{ channel: string; eventType: string }> = [];
  const channel: ChannelProvider = {
    async dispatch(input) {
      seen.push({ channel: input.channel, eventType: input.eventType });
      return { ok: true };
    }
  };

  const result = await handleNotificationDelivery(
    makeJob({ channel: 'webhook', eventType: 'report_decision' }),
    { events, channel }
  );

  assert.equal(result.outcome, 'sent');
  assert.deepEqual(seen, [{ channel: 'email', eventType: 'report_decision' }]);
});

test('noop: already sent event is skipped (PLAN 9.12 rule 2)', async () => {
  const events = createMockEvents(makeEvent({ status: 'sent' }));
  const deps: NotificationHandlerDeps = { events, channel: createMockChannel() };
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'already_sent');
  }
  assert.equal(events.sentIds.length, 0);
});

test('retry: retryable failure schedules next attempt (PLAN 9.12 rule 4)', async () => {
  const events = createMockEvents();
  const deps: NotificationHandlerDeps = {
    events,
    channel: createMockChannel('smtp_timeout')
  };
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'retry');
  if (result.outcome === 'retry') {
    assert.equal(result.failureCode, 'smtp_timeout');
    assert.ok(result.nextAttemptAt);
    // Verify nextAttemptAt is in the future
    assert.ok(new Date(result.nextAttemptAt).getTime() > Date.now());
  }

  assert.equal(events.failedCalls.length, 1);
  assert.ok(events.failedCalls[0].nextAttemptAt !== null);
  assert.equal(events.failedCalls[0].lastError, 'Mock failure: smtp_timeout');
});

test('retry: webhook_5xx is retryable', async () => {
  const deps = makeDeps({ channel: createMockChannel('webhook_5xx') });
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'retry');
});

test('retry: provider_429 is retryable', async () => {
  const deps = makeDeps({ channel: createMockChannel('provider_429') });
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'retry');
});

test('retry: network_error is retryable', async () => {
  const deps = makeDeps({ channel: createMockChannel('network_error') });
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'retry');
});

test('final_failure: non-retryable invalid_recipient fails immediately', async () => {
  const events = createMockEvents();
  const deps: NotificationHandlerDeps = {
    events,
    channel: createMockChannel('invalid_recipient')
  };
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'final_failure');
  if (result.outcome === 'final_failure') {
    assert.equal(result.failureCode, 'invalid_recipient');
  }

  // nextAttemptAt should be null for final failure
  assert.equal(events.failedCalls[0].nextAttemptAt, null);
});

test('final_failure: template_render_error is non-retryable', async () => {
  const deps = makeDeps({ channel: createMockChannel('template_render_error') });
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'final_failure');
  if (result.outcome === 'final_failure') {
    assert.equal(result.failureCode, 'template_render_error');
  }
});

test('final_failure: webhook_4xx is non-retryable', async () => {
  const deps = makeDeps({ channel: createMockChannel('webhook_4xx') });
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'final_failure');
});

test('final_failure: max attempts exhausted for retryable error (PLAN 9.12 rule 5)', async () => {
  const events = createMockEvents(makeEvent({ attemptCount: 7 }));
  const deps: NotificationHandlerDeps = {
    events,
    channel: createMockChannel('smtp_timeout')
  };
  // attempt=8 from job, attemptCount=7 from event → total=8 >= default maxAttempts(8)
  const job = makeJob({ attempt: 8 });

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'final_failure');
  if (result.outcome === 'final_failure') {
    assert.equal(result.failureCode, 'smtp_timeout');
    assert.equal(result.totalAttempts, 8);
  }

  // Should have null nextAttemptAt for final failure
  assert.equal(events.failedCalls[0].nextAttemptAt, null);
});

test('retry threshold follows deps.maxAttempts override', async () => {
  const events = createMockEvents(makeEvent({ attemptCount: 4 }));
  const deps: NotificationHandlerDeps = {
    events,
    channel: createMockChannel('smtp_timeout'),
    maxAttempts: 6
  };

  const retryResult = await handleNotificationDelivery(makeJob({ attempt: 5 }), deps);
  assert.equal(retryResult.outcome, 'retry');

  const finalResult = await handleNotificationDelivery(makeJob({ attempt: 6 }), deps);
  assert.equal(finalResult.outcome, 'final_failure');
});

test('channel-specific maxAttempts override applies to persisted event channel', async () => {
  const events = createMockEvents(makeEvent({ channel: 'email', attemptCount: 2 }));
  const deps: NotificationHandlerDeps = {
    events,
    channel: createMockChannel('network_error'),
    maxAttempts: 6,
    maxAttemptsByChannel: { email: 3 }
  };

  const result = await handleNotificationDelivery(makeJob({ channel: 'webhook', attempt: 3 }), deps);
  assert.equal(result.outcome, 'final_failure');
});

test('per-channel defaults can make in_app fail closed on first retryable failure', async () => {
  const events = createMockEvents(makeEvent({ channel: 'in_app', attemptCount: 0 }));
  const deps: NotificationHandlerDeps = {
    events,
    channel: createMockChannel('network_error'),
    maxAttempts: 8,
    maxAttemptsByChannel: { in_app: 1, email: 5, webhook: 8 }
  };

  const result = await handleNotificationDelivery(makeJob({ channel: 'in_app', attempt: 1 }), deps);
  assert.equal(result.outcome, 'final_failure');
});

test('invalid channel-specific maxAttempts falls back to global maxAttempts', async () => {
  const events = createMockEvents(makeEvent({ channel: 'webhook', attemptCount: 5 }));
  const deps: NotificationHandlerDeps = {
    events,
    channel: createMockChannel('network_error'),
    maxAttempts: 6,
    maxAttemptsByChannel: { webhook: 0 }
  };

  const result = await handleNotificationDelivery(makeJob({ channel: 'webhook', attempt: 6 }), deps);
  assert.equal(result.outcome, 'final_failure');
});

test('retry backoff increases exponentially', async () => {
  const events1 = createMockEvents(makeEvent({ attemptCount: 0 }));
  const deps1: NotificationHandlerDeps = { events: events1, channel: createMockChannel('network_error') };
  await handleNotificationDelivery(makeJob({ channel: 'webhook', attempt: 1 }), deps1);

  const events3 = createMockEvents(makeEvent({ attemptCount: 2 }));
  const deps3: NotificationHandlerDeps = { events: events3, channel: createMockChannel('network_error') };
  await handleNotificationDelivery(makeJob({ channel: 'webhook', attempt: 3 }), deps3);

  const nextAt1 = new Date(events1.failedCalls[0].nextAttemptAt!).getTime();
  const nextAt3 = new Date(events3.failedCalls[0].nextAttemptAt!).getTime();
  const now = Date.now();

  // Later attempt should schedule further in the future
  assert.ok(nextAt3 - now > nextAt1 - now, 'Higher attempt should have longer backoff');
});

test('retry backoff uses channel-specific base delay', async () => {
  const emailEvents = createMockEvents(makeEvent({ attemptCount: 0, channel: 'email' }));
  const webhookEvents = createMockEvents(makeEvent({ attemptCount: 0, channel: 'webhook' }));

  await handleNotificationDelivery(
    makeJob({ channel: 'email', attempt: 1 }),
    { events: emailEvents, channel: createMockChannel('network_error') }
  );

  await handleNotificationDelivery(
    makeJob({ channel: 'webhook', attempt: 1 }),
    { events: webhookEvents, channel: createMockChannel('network_error') }
  );

  const now = Date.now();
  const emailDelay = new Date(emailEvents.failedCalls[0].nextAttemptAt!).getTime() - now;
  const webhookDelay = new Date(webhookEvents.failedCalls[0].nextAttemptAt!).getTime() - now;

  assert.ok(emailDelay > webhookDelay, 'email retries should start with longer backoff than webhook');
});

test('provider_429 backoff is elevated regardless of channel', async () => {
  const events = createMockEvents(makeEvent({ attemptCount: 0, channel: 'webhook' }));

  await handleNotificationDelivery(
    makeJob({ channel: 'webhook', attempt: 1 }),
    { events, channel: createMockChannel('provider_429') }
  );

  const now = Date.now();
  const retryDelay = new Date(events.failedCalls[0].nextAttemptAt!).getTime() - now;

  assert.ok(retryDelay >= 14_000, 'provider_429 should back off around 15s on first retry');
});

test('provider_429 respects retryAfter hint when channel provider supplies it', async () => {
  const events = createMockEvents(makeEvent({ attemptCount: 0, channel: 'webhook' }));
  const channel: ChannelProvider = {
    async dispatch() {
      return {
        ok: false,
        failureCode: 'provider_429',
        message: 'Mock 429 with retry-after',
        retryAfterMs: 45_000
      };
    }
  };

  await handleNotificationDelivery(makeJob({ channel: 'webhook', attempt: 1 }), { events, channel });

  const now = Date.now();
  const retryDelay = new Date(events.failedCalls[0].nextAttemptAt!).getTime() - now;
  assert.ok(retryDelay >= 44_000, 'retry delay should follow retry-after when larger than computed backoff');
});

test('failed event (pending retry) can still be dispatched', async () => {
  const events = createMockEvents(makeEvent({ status: 'failed', attemptCount: 3 }));
  const deps: NotificationHandlerDeps = { events, channel: createMockChannel() };
  const job = makeJob({ attempt: 4 });

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'sent');
  assert.deepEqual(events.sentIds, ['evt-001']);
});

test('markSent race condition returns noop', async () => {
  const events = createMockEvents();
  events.markSent = async () => ({ ok: false as const, code: 'INVALID_STATE_TRANSITION' });
  const deps: NotificationHandlerDeps = { events, channel: createMockChannel() };
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'state_changed_during_dispatch');
  }
});

test('markFailed race condition returns noop', async () => {
  const events = createMockEvents();
  events.markFailed = async () => ({ ok: false as const, code: 'NOT_FOUND' });
  const deps: NotificationHandlerDeps = { events, channel: createMockChannel('smtp_timeout') };
  const job = makeJob();

  const result = await handleNotificationDelivery(job, deps);

  assert.equal(result.outcome, 'noop');
  if (result.outcome === 'noop') {
    assert.equal(result.reason, 'state_changed_during_failure_record');
  }
});
