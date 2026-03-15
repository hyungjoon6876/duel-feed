export type NotificationEventRecord = {
  id: string;
  status: 'pending' | 'sent' | 'failed';
  attemptCount: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  updatedAt: string;
};

type DispatchResultInput = {
  eventId: string;
  status: 'sent' | 'failed';
  attempt: number;
  lastError?: string;
  nextAttemptAt?: string | null;
};

type DispatchResultFailure =
  | { ok: false; code: 'RESOURCE_NOT_FOUND'; reason: 'event_not_found' }
  | { ok: false; code: 'INVALID_STATE_TRANSITION'; reason: 'sent_event_immutable' }
  | { ok: false; code: 'VALIDATION_ERROR'; reason: string };

type DispatchResultSuccess = {
  ok: true;
  record: NotificationEventRecord;
};

export class NotificationEventStore {
  private readonly records = new Map<string, NotificationEventRecord>();

  constructor(seed: NotificationEventRecord[] = []) {
    for (const row of seed) {
      this.records.set(row.id, { ...row });
    }
  }

  updateDispatchResult(input: DispatchResultInput): DispatchResultSuccess | DispatchResultFailure {
    const row = this.records.get(input.eventId);
    if (!row) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND', reason: 'event_not_found' };
    }

    if (row.status === 'sent') {
      return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'sent_event_immutable' };
    }

    if (!Number.isInteger(input.attempt) || input.attempt < 1) {
      return { ok: false, code: 'VALIDATION_ERROR', reason: 'invalid_attempt' };
    }

    if (input.status === 'failed') {
      if (!input.lastError || input.lastError.length > 1000) {
        return { ok: false, code: 'VALIDATION_ERROR', reason: 'failed_requires_last_error' };
      }

      if (!input.nextAttemptAt) {
        return { ok: false, code: 'VALIDATION_ERROR', reason: 'failed_requires_next_attempt_at' };
      }

      if (Number.isNaN(new Date(input.nextAttemptAt).getTime())) {
        return { ok: false, code: 'VALIDATION_ERROR', reason: 'invalid_next_attempt_at' };
      }
    }

    if (input.status === 'sent' && input.nextAttemptAt) {
      return { ok: false, code: 'VALIDATION_ERROR', reason: 'sent_next_attempt_must_be_null' };
    }

    row.status = input.status;
    row.attemptCount = Math.max(row.attemptCount, input.attempt);
    row.lastError = input.status === 'failed' ? (input.lastError ?? null) : null;
    row.nextAttemptAt = input.status === 'failed' ? (input.nextAttemptAt ?? null) : null;
    row.updatedAt = new Date().toISOString();

    return { ok: true, record: { ...row } };
  }
}
