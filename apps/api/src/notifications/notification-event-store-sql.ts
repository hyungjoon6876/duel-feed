import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Types ---

export type NotificationEventStatus = 'pending' | 'sent' | 'failed';

export type NotificationEventRecord = {
  id: string;
  eventType: string;
  recipientUserId: string;
  channel: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  dedupeKey: string;
  status: NotificationEventStatus;
  attemptCount: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

// --- DB row shape ---

type NotificationEventRow = {
  id: string;
  event_type: string;
  recipient_user_id: string;
  channel: string;
  payload: Record<string, unknown>;
  payload_hash: string;
  dedupe_key: string;
  status: string;
  attempt_count: number;
  next_attempt_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

// --- Helpers ---

function rowToRecord(row: NotificationEventRow): NotificationEventRecord {
  return {
    id: row.id,
    eventType: row.event_type,
    recipientUserId: row.recipient_user_id,
    channel: row.channel,
    payload: row.payload,
    payloadHash: row.payload_hash,
    dedupeKey: row.dedupe_key,
    status: row.status as NotificationEventStatus,
    attemptCount: row.attempt_count,
    nextAttemptAt: row.next_attempt_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const COLUMNS = `id, event_type, recipient_user_id, channel, payload, payload_hash,
                 dedupe_key, status, attempt_count, next_attempt_at, last_error,
                 created_at, updated_at`;

// --- SQL-backed notification event store ---

type CreateInput = {
  eventType: string;
  recipientUserId: string;
  channel: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  dedupeKey: string;
};

type UpdateDispatchResult = {
  status: NotificationEventStatus;
  attemptCount?: number;
  lastError?: string | null;
  nextAttemptAt?: string | null;
};

export class SqlNotificationEventStore {
  constructor(private readonly db: SqlExecutor) {}

  async create(input: CreateInput): Promise<NotificationEventRecord> {
    const row = await this.db.queryOne<NotificationEventRow>(
      `INSERT INTO notification_events (event_type, recipient_user_id, channel,
                                        payload, payload_hash, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${COLUMNS}`,
      [
        input.eventType,
        input.recipientUserId,
        input.channel,
        JSON.stringify(input.payload),
        input.payloadHash,
        input.dedupeKey,
      ],
    );

    return rowToRecord(row!);
  }

  async updateDispatchResult(
    id: string,
    result: UpdateDispatchResult,
  ): Promise<
    | { ok: true; record: NotificationEventRecord }
    | { ok: false; code: 'RESOURCE_NOT_FOUND' }
  > {
    const row = await this.db.queryOne<NotificationEventRow>(
      `UPDATE notification_events
          SET status = $2,
              attempt_count = COALESCE($3, attempt_count),
              last_error = $4,
              next_attempt_at = $5,
              updated_at = NOW()
        WHERE id = $1
      RETURNING ${COLUMNS}`,
      [
        id,
        result.status,
        result.attemptCount ?? null,
        result.lastError ?? null,
        result.nextAttemptAt ?? null,
      ],
    );

    if (!row) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    return { ok: true, record: rowToRecord(row) };
  }

  async getById(id: string): Promise<NotificationEventRecord | null> {
    const row = await this.db.queryOne<NotificationEventRow>(
      `SELECT ${COLUMNS} FROM notification_events WHERE id = $1`,
      [id],
    );
    return row ? rowToRecord(row) : null;
  }
}
