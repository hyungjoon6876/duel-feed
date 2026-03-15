import type { SqlExecutor } from './sql-executor.ts';
import type {
  NotificationEventAdapter,
  NotificationEventSnapshot
} from '../handlers/notification-delivery-handler.ts';

// --- DB row shape ---

type NotificationEventRow = {
  id: string;
  status: string;
  attempt_count: number;
  channel: string;
  payload: Record<string, unknown>;
};

// --- SQL-backed adapter ---

export class SqlNotificationEventAdapter implements NotificationEventAdapter {
  constructor(private readonly db: SqlExecutor) {}

  async getEvent(eventId: string): Promise<NotificationEventSnapshot | null> {
    const row = (await this.db.queryOne(
      `SELECT id, status, attempt_count, channel, payload
         FROM notification_events
        WHERE id = $1
          FOR UPDATE`,
      [eventId]
    )) as NotificationEventRow | null;

    if (!row) return null;

    return {
      id: row.id,
      status: row.status as NotificationEventSnapshot['status'],
      attemptCount: row.attempt_count,
      channel: row.channel as NotificationEventSnapshot['channel'],
      payload: row.payload,
    };
  }

  async markSent(
    eventId: string,
  ): Promise<{ ok: true } | { ok: false; code: string }> {
    const updated = await this.db.execute(
      `UPDATE notification_events
          SET status = 'sent',
              last_error = NULL,
              next_attempt_at = NULL,
              updated_at = now()
        WHERE id = $1
          AND status != 'sent'`,
      [eventId]
    );

    return updated > 0
      ? { ok: true }
      : { ok: false, code: 'INVALID_STATE_TRANSITION' };
  }

  async markFailed(
    eventId: string,
    input: { attempt: number; lastError: string; nextAttemptAt: string | null },
  ): Promise<{ ok: true } | { ok: false; code: string }> {
    const updated = await this.db.execute(
      `UPDATE notification_events
          SET status = 'failed',
              attempt_count = $1,
              last_error = $2,
              next_attempt_at = $3::timestamptz,
              updated_at = now()
        WHERE id = $4`,
      [input.attempt, input.lastError, input.nextAttemptAt, eventId]
    );

    return updated > 0
      ? { ok: true }
      : { ok: false, code: 'NOT_FOUND' };
  }
}
