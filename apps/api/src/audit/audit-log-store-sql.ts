import type { SqlExecutor } from '../db/sql-executor.ts';
import type { AuditRecord, AuditMetadata } from './audit-log-store.ts';

// --- DB row shape (snake_case from PostgreSQL) ---

type AuditLogRow = {
  id: string;
  moderator_user_id: string;
  target_type: string;
  target_id: string;
  action: string;
  reason: string;
  metadata: string | Record<string, unknown>;
  created_at: string;
};

function parseJson<T>(value: string | T): T {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function rowToRecord(row: AuditLogRow): AuditRecord {
  return {
    id: row.id,
    targetType: row.target_type as AuditRecord['targetType'],
    targetId: row.target_id,
    action: row.action,
    metadata: parseJson<AuditMetadata>(row.metadata),
    createdAt: row.created_at,
  };
}

// --- Input / option types ---

export type AppendAuditInput = {
  moderatorUserId: string;
  targetType: AuditRecord['targetType'];
  targetId: string;
  action: string;
  reason: string;
  metadata: Record<string, unknown>;
};

export type ListAuditOpts = {
  targetType?: AuditRecord['targetType'];
  targetId?: string;
  limit: number;
  cursor?: string;
};

// --- SQL-backed AuditLogStore ---

export class SqlAuditLogStore {
  constructor(private readonly db: SqlExecutor) {}

  async append(input: AppendAuditInput): Promise<AuditRecord> {
    const sql = `
      INSERT INTO moderation_actions
        (moderator_user_id, target_type, target_id, action, reason, metadata)
      VALUES ($1, $2, $3, $4, $5, $6::jsonb)
      RETURNING id, moderator_user_id, target_type, target_id,
                action, reason, metadata, created_at
    `;

    const rows = await this.db.query<AuditLogRow>(sql, [
      input.moderatorUserId,
      input.targetType,
      input.targetId,
      input.action,
      input.reason,
      JSON.stringify(input.metadata),
    ]);

    return rowToRecord(rows[0]!);
  }

  async list(opts: ListAuditOpts): Promise<{ items: AuditRecord[]; nextCursor?: string }> {
    const params: unknown[] = [opts.limit + 1];
    const conditions: string[] = [];
    let idx = 2;

    if (opts.targetType) {
      conditions.push(`target_type = $${idx}`);
      params.push(opts.targetType);
      idx++;
    }

    if (opts.targetId) {
      conditions.push(`target_id = $${idx}`);
      params.push(opts.targetId);
      idx++;
    }

    if (opts.cursor) {
      const sepIdx = opts.cursor.lastIndexOf(':');
      const ts = opts.cursor.slice(0, sepIdx);
      const id = opts.cursor.slice(sepIdx + 1);
      conditions.push(`(created_at, id) < ($${idx}, $${idx + 1})`);
      params.push(ts, id);
      idx += 2;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const sql = `
      SELECT id, moderator_user_id, target_type, target_id,
             action, reason, metadata, created_at
      FROM moderation_actions
      ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT $1
    `;

    const rows = await this.db.query<AuditLogRow>(sql, params);
    const hasMore = rows.length > opts.limit;
    const items = (hasMore ? rows.slice(0, opts.limit) : rows).map(rowToRecord);

    let nextCursor: string | undefined;
    if (hasMore) {
      const last = items[items.length - 1]!;
      nextCursor = `${last.createdAt}:${last.id}`;
    }

    return { items, nextCursor };
  }
}
