import type { SqlExecutor } from '../db/sql-executor.ts';
import { signCursor, verifyCursor } from '../cursor/signed-cursor.ts';

// --- Types ---

export type CommentStatus = 'visible' | 'hidden_by_report' | 'deleted';

export type CommentRecord = {
  id: string;
  matchId: string;
  userId: string;
  content: string;
  status: CommentStatus;
  reportCount: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

// --- DB row shape ---

type CommentRow = {
  id: string;
  match_id: string;
  user_id: string;
  content: string;
  status: string;
  report_count: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

type MatchStateRow = {
  status: string;
  published_at: string | null;
};

// --- Helpers ---

function rowToRecord(row: CommentRow): CommentRecord {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    content: row.content,
    status: row.status as CommentStatus,
    reportCount: row.report_count,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const UNCOMMENTABLE_STATUSES = new Set([
  'limited',
  'archived',
  'draft',
  'evaluating',
]);

// --- SQL-backed comment store ---

type ListCommentOpts = {
  limit: number;
  cursor?: string;
  includeDeleted?: boolean;
};

export class SqlCommentStore {
  constructor(
    private readonly db: SqlExecutor,
    private readonly cursorSecret?: string,
  ) {}

  async create(
    matchId: string,
    userId: string,
    content: string,
  ): Promise<
    | { ok: true; comment: CommentRecord }
    | { ok: false; code: 'INVALID_STATE_TRANSITION' }
  > {
    // Verify the match is in a commentable state.
    const match = await this.db.queryOne<MatchStateRow>(
      `SELECT status, published_at FROM matches WHERE id = $1`,
      [matchId],
    );

    if (
      !match ||
      match.published_at === null ||
      UNCOMMENTABLE_STATUSES.has(match.status)
    ) {
      return { ok: false, code: 'INVALID_STATE_TRANSITION' };
    }

    const row = await this.db.queryOne<CommentRow>(
      `INSERT INTO comments (match_id, user_id, content)
       VALUES ($1, $2, $3)
       RETURNING id, match_id, user_id, content, status, report_count,
                 deleted_at, created_at, updated_at`,
      [matchId, userId, content],
    );

    return { ok: true, comment: rowToRecord(row!) };
  }

  async list(
    matchId: string,
    opts: ListCommentOpts,
  ): Promise<{ items: CommentRecord[]; nextCursor: string | null }> {
    const params: unknown[] = [matchId];
    const conditions: string[] = ['match_id = $1'];

    if (!opts.includeDeleted) {
      conditions.push('deleted_at IS NULL');
    }

    if (opts.cursor) {
      let createdAt: string;
      let id: string;

      if (this.cursorSecret) {
        const verified = verifyCursor(opts.cursor, this.cursorSecret, 'comments.list');
        if (!verified.ok) return { items: [], nextCursor: null };
        createdAt = verified.data.createdAt;
        id = verified.data.id;
      } else {
        const parsed = JSON.parse(opts.cursor) as { createdAt: string; id: string };
        createdAt = parsed.createdAt;
        id = parsed.id;
      }

      params.push(createdAt, id);
      conditions.push(
        `(created_at, id) > ($${params.length - 1}, $${params.length})`,
      );
    }

    params.push(opts.limit + 1);

    const sql = `
      SELECT id, match_id, user_id, content, status, report_count,
             deleted_at, created_at, updated_at
        FROM comments
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at ASC, id ASC
       LIMIT $${params.length}
    `;

    const rows = await this.db.query<CommentRow>(sql, params);
    const hasMore = rows.length > opts.limit;
    const items = hasMore ? rows.slice(0, opts.limit) : rows;
    const records = items.map(rowToRecord);

    let nextCursor: string | null = null;
    if (hasMore) {
      const last = records[records.length - 1];
      if (this.cursorSecret) {
        nextCursor = signCursor(
          { endpoint: 'comments.list', createdAt: last.createdAt, id: last.id },
          this.cursorSecret,
        );
      } else {
        nextCursor = JSON.stringify({ createdAt: last.createdAt, id: last.id });
      }
    }

    return { items: records, nextCursor };
  }

  async softDelete(
    commentId: string,
  ): Promise<{ ok: true; comment: CommentRecord } | { ok: false; code: 'RESOURCE_NOT_FOUND' }> {
    const row = await this.db.queryOne<CommentRow>(
      `UPDATE comments
          SET deleted_at = NOW(),
              status = 'deleted',
              updated_at = NOW()
        WHERE id = $1
          AND deleted_at IS NULL
      RETURNING id, match_id, user_id, content, status, report_count,
                deleted_at, created_at, updated_at`,
      [commentId],
    );

    if (!row) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    return { ok: true, comment: rowToRecord(row) };
  }
}
