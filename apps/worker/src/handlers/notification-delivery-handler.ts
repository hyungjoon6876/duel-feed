import type { NotificationDeliveryJob } from '@duel-feed/types';

// --- Dependency contracts ---

export type NotificationEventSnapshot = {
  id: string;
  status: 'pending' | 'sent' | 'failed';
  attemptCount: number;
  channel: 'in_app' | 'email' | 'webhook';
  payload: Record<string, unknown>;
};

export interface NotificationEventAdapter {
  getEvent(eventId: string): Promise<NotificationEventSnapshot | null>;
  markSent(eventId: string): Promise<{ ok: true } | { ok: false; code: string }>;
  markFailed(eventId: string, input: {
    attempt: number;
    lastError: string;
    nextAttemptAt: string | null;
  }): Promise<{ ok: true } | { ok: false; code: string }>;
}

// --- Channel provider abstraction ---

export type ChannelDispatchResult =
  | { ok: true }
  | { ok: false; failureCode: NotificationFailureCode; message: string; retryAfterMs?: number };

export interface ChannelProvider {
  dispatch(input: {
    channel: 'in_app' | 'email' | 'webhook';
    recipientUserId: string | null;
    payload: Record<string, unknown>;
    eventType: string;
  }): Promise<ChannelDispatchResult>;
}

// --- Failure codes per PLAN 9.12 ---

export type NotificationFailureCode =
  | 'smtp_timeout'
  | 'webhook_5xx'
  | 'provider_429'
  | 'network_error'
  | 'invalid_recipient'
  | 'template_render_error'
  | 'payload_schema_error'
  | 'webhook_4xx';

const RETRYABLE_CODES = new Set<NotificationFailureCode>([
  'smtp_timeout', 'webhook_5xx', 'provider_429', 'network_error'
]);

const MAX_BACKOFF_MS = 300_000;

function getBaseBackoffMs(channel: NotificationDeliveryJob['channel'], failureCode: NotificationFailureCode): number {
  if (failureCode === 'provider_429') {
    return 15_000;
  }

  if (channel === 'email') {
    return 8_000;
  }

  if (channel === 'webhook') {
    return 5_000;
  }

  return 3_000;
}

function computeNextAttemptAt(
  attemptsMade: number,
  channel: NotificationDeliveryJob['channel'],
  failureCode: NotificationFailureCode,
  retryAfterMs?: number
): string {
  const baseDelayMs = getBaseBackoffMs(channel, failureCode);
  const computedDelayMs = Math.min(baseDelayMs * 2 ** Math.max(0, attemptsMade - 1), MAX_BACKOFF_MS);
  const delayMs = retryAfterMs ? Math.min(Math.max(retryAfterMs, computedDelayMs), MAX_BACKOFF_MS) : computedDelayMs;
  return new Date(Date.now() + delayMs).toISOString();
}

// --- Handler result ---

export type NotificationHandlerResult =
  | { outcome: 'sent'; eventId: string }
  | { outcome: 'noop'; eventId: string; reason: string }
  | { outcome: 'retry'; eventId: string; failureCode: NotificationFailureCode; nextAttemptAt: string }
  | { outcome: 'final_failure'; eventId: string; failureCode: NotificationFailureCode; totalAttempts: number };

export type NotificationHandlerDeps = {
  events: NotificationEventAdapter;
  channel: ChannelProvider;
  maxAttempts?: number;
  maxAttemptsByChannel?: Partial<Record<NotificationDeliveryJob['channel'], number>>;
};

/**
 * Notification delivery worker handler.
 *
 * Dispatches a notification event via the appropriate channel provider.
 * Follows PLAN 9.12 state reflection rules exactly.
 */
export async function handleNotificationDelivery(
  job: NotificationDeliveryJob,
  deps: NotificationHandlerDeps
): Promise<NotificationHandlerResult> {
  const { eventId, eventType, recipientUserId, attempt } = job;
  const defaultMaxAttempts = deps.maxAttempts ?? 8;

  // 1. Fetch event (PLAN 9.12 rule 1: row lock in real DB)
  const event = await deps.events.getEvent(eventId);

  if (!event) {
    return { outcome: 'noop', eventId, reason: 'event_not_found' };
  }

  // 2. Already sent → no-op success (PLAN 9.12 rule 2)
  if (event.status === 'sent') {
    return { outcome: 'noop', eventId, reason: 'already_sent' };
  }

  const channelMaxAttemptsRaw = deps.maxAttemptsByChannel?.[event.channel];
  const channelMaxAttempts =
    Number.isInteger(channelMaxAttemptsRaw) && (channelMaxAttemptsRaw as number) > 0
      ? (channelMaxAttemptsRaw as number)
      : defaultMaxAttempts;

  // 3. Dispatch via channel provider
  const dispatchResult = await deps.channel.dispatch({
    channel: event.channel,
    recipientUserId,
    payload: event.payload,
    eventType
  });

  // 4. Success → mark sent (PLAN 9.12 rule 3)
  if (dispatchResult.ok) {
    const markResult = await deps.events.markSent(eventId);

    if (!markResult.ok) {
      return { outcome: 'noop', eventId, reason: 'state_changed_during_dispatch' };
    }

    return { outcome: 'sent', eventId };
  }

  // 5. Failure handling (PLAN 9.12 rule 4)
  const { failureCode, message, retryAfterMs } = dispatchResult;
  const totalAttempts = Math.max(event.attemptCount, attempt);

  // Non-retryable → immediate final failure
  if (!RETRYABLE_CODES.has(failureCode)) {
    const markResult = await deps.events.markFailed(eventId, {
      attempt: totalAttempts,
      lastError: message,
      nextAttemptAt: null
    });

    if (!markResult.ok) {
      return { outcome: 'noop', eventId, reason: 'state_changed_during_failure_record' };
    }

    return { outcome: 'final_failure', eventId, failureCode, totalAttempts };
  }

  // Max attempts reached → final failure (PLAN 9.12 rule 5)
  if (totalAttempts >= channelMaxAttempts) {
    const markResult = await deps.events.markFailed(eventId, {
      attempt: totalAttempts,
      lastError: message,
      nextAttemptAt: null
    });

    if (!markResult.ok) {
      return { outcome: 'noop', eventId, reason: 'state_changed_during_failure_record' };
    }

    return { outcome: 'final_failure', eventId, failureCode, totalAttempts };
  }

  // Retryable → schedule next attempt
  const nextAttemptAt = computeNextAttemptAt(totalAttempts, event.channel, failureCode, retryAfterMs);
  const markResult = await deps.events.markFailed(eventId, {
    attempt: totalAttempts,
    lastError: message,
    nextAttemptAt
  });

  if (!markResult.ok) {
    return { outcome: 'noop', eventId, reason: 'state_changed_during_failure_record' };
  }

  return { outcome: 'retry', eventId, failureCode, nextAttemptAt };
}
