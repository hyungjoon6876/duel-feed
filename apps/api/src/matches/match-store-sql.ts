import type { SqlExecutor } from '../db/sql-executor.ts';
import type { MatchRecord, MatchStatus } from './match-store.ts';
import { signCursor, verifyCursor } from '../cursor/signed-cursor.ts';

// --- DB row shapes ---

type MatchRow = {
  id: string;
  created_by_user_id: string;
  left_character_id: string;
  right_character_id: string;
  status: string;
  title: string;
  description: string | null;
  ai_result: Record<string, unknown> | null;
  evaluation_error_code: string | null;
  evaluation_attempts: number;
  evaluated_at: string | null;
  published_at: string | null;
  limited_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

// --- Helpers ---

function rowToRecord(row: MatchRow): MatchRecord {
  return {
    id: row.id,
    createdByUserId: row.created_by_user_id,
    leftCharacterId: row.left_character_id,
    rightCharacterId: row.right_character_id,
    status: row.status as MatchStatus,
    title: row.title,
    description: row.description,
    aiResult: row.ai_result,
    evaluationErrorCode: row.evaluation_error_code,
    evaluationAttempts: row.evaluation_attempts,
    evaluatedAt: row.evaluated_at,
    publishedAt: row.published_at,
    createdAt: row.created_at,
  };
}

// --- SQL-backed match store ---

type CreateMatchInput = {
  userId: string;
  leftCharacterId: string;
  rightCharacterId: string;
  title: string;
  description?: string;
};

type ListMatchOpts = {
  limit: number;
  cursor?: string;
  status?: MatchStatus;
};

export class SqlMatchStore {
  constructor(
    private readonly db: SqlExecutor,
    private readonly cursorSecret?: string,
  ) {}

  async get(id: string): Promise<MatchRecord | null> {
    const row = await this.db.queryOne<MatchRow>(
      `SELECT id, created_by_user_id, left_character_id, right_character_id,
              status, title, description, ai_result, evaluation_error_code,
              evaluation_attempts, evaluated_at, published_at, limited_at,
              archived_at, created_at, updated_at
         FROM matches
        WHERE id = $1`,
      [id],
    );
    return row ? rowToRecord(row) : null;
  }

  async create(
    input: CreateMatchInput,
  ): Promise<
    { ok: true; match: MatchRecord } | { ok: false; code: 'DAILY_LIMIT_EXCEEDED' }
  > {
    // Try to claim the daily permission first. The unique constraint on
    // (user_id, action_type, action_date) will reject a second attempt on
    // the same KST date.
    const permInserted = await this.db.execute(
      `INSERT INTO daily_permissions (user_id, action_type, action_date)
       VALUES ($1, 'create_match', (NOW() AT TIME ZONE 'Asia/Seoul')::date)
       ON CONFLICT (user_id, action_type, action_date) DO NOTHING`,
      [input.userId],
    );

    if (permInserted === 0) {
      return { ok: false, code: 'DAILY_LIMIT_EXCEEDED' };
    }

    const row = await this.db.queryOne<MatchRow>(
      `INSERT INTO matches (created_by_user_id, left_character_id, right_character_id,
                            status, title, description)
       VALUES ($1, $2, $3, 'evaluating', $4, $5)
       RETURNING id, created_by_user_id, left_character_id, right_character_id,
                 status, title, description, ai_result, evaluation_error_code,
                 evaluation_attempts, evaluated_at, published_at, limited_at,
                 archived_at, created_at, updated_at`,
      [
        input.userId,
        input.leftCharacterId,
        input.rightCharacterId,
        input.title,
        input.description ?? null,
      ],
    );

    return { ok: true, match: rowToRecord(row!) };
  }

  async list(
    opts: ListMatchOpts,
  ): Promise<{ items: MatchRecord[]; nextCursor: string | null }> {
    const params: unknown[] = [];
    const conditions: string[] = ['published_at IS NOT NULL'];

    if (opts.status) {
      params.push(opts.status);
      conditions.push(`status = $${params.length}`);
    }

    if (opts.cursor) {
      let publishedAt: string;
      let id: string;

      if (this.cursorSecret) {
        const verified = verifyCursor(opts.cursor, this.cursorSecret, 'matches.list');
        if (!verified.ok) return { items: [], nextCursor: null };
        publishedAt = verified.data.publishedAt;
        id = verified.data.id;
      } else {
        // Backward compatibility: parse raw JSON cursor
        const parsed = JSON.parse(opts.cursor) as { publishedAt: string; id: string };
        publishedAt = parsed.publishedAt;
        id = parsed.id;
      }

      params.push(publishedAt, id);
      conditions.push(
        `(published_at, id) < ($${params.length - 1}, $${params.length})`,
      );
    }

    params.push(opts.limit + 1);

    const sql = `
      SELECT id, created_by_user_id, left_character_id, right_character_id,
             status, title, description, ai_result, evaluation_error_code,
             evaluation_attempts, evaluated_at, published_at, limited_at,
             archived_at, created_at, updated_at
        FROM matches
       WHERE ${conditions.join(' AND ')}
       ORDER BY published_at DESC, id DESC
       LIMIT $${params.length}
    `;

    const rows = await this.db.query<MatchRow>(sql, params);
    const hasMore = rows.length > opts.limit;
    const items = hasMore ? rows.slice(0, opts.limit) : rows;
    const records = items.map(rowToRecord);

    let nextCursor: string | null = null;
    if (hasMore) {
      const last = records[records.length - 1];
      if (this.cursorSecret) {
        nextCursor = signCursor(
          { endpoint: 'matches.list', publishedAt: last.publishedAt!, id: last.id },
          this.cursorSecret,
        );
      } else {
        nextCursor = JSON.stringify({ publishedAt: last.publishedAt!, id: last.id });
      }
    }

    return { items: records, nextCursor };
  }

  async publish(
    id: string,
  ): Promise<
    | { ok: true; match: MatchRecord }
    | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'INVALID_STATE_TRANSITION' }
  > {
    const row = await this.db.queryOne<MatchRow>(
      `UPDATE matches
          SET published_at = NOW(),
              updated_at = NOW()
        WHERE id = $1
          AND status IN ('evaluated', 'evaluation_failed')
          AND published_at IS NULL
      RETURNING id, created_by_user_id, left_character_id, right_character_id,
                status, title, description, ai_result, evaluation_error_code,
                evaluation_attempts, evaluated_at, published_at, limited_at,
                archived_at, created_at, updated_at`,
      [id],
    );

    if (!row) {
      // Determine whether the match is missing or in the wrong state.
      const exists = await this.db.queryOne<{ id: string }>(
        `SELECT id FROM matches WHERE id = $1`,
        [id],
      );
      return exists
        ? { ok: false, code: 'INVALID_STATE_TRANSITION' }
        : { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    return { ok: true, match: rowToRecord(row) };
  }
}
