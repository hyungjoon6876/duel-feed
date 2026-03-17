import type { SqlExecutor } from '../db/sql-executor.ts';
import type { CharacterRecord, CharacterVisibility } from './character-store.ts';
import { signCursor, verifyCursor } from '../cursor/signed-cursor.ts';

// --- DB row shape (snake_case from PostgreSQL) ---

type CharacterRow = {
  id: string;
  creator_user_id: string;
  name: string;
  summary: string;
  avatar_url: string;
  core_stats: string | CharacterRecord['coreStats'];
  traits: string | Record<string, unknown>;
  meta: string | Record<string, unknown>;
  is_original_confirmed: boolean;
  visibility: CharacterVisibility;
  created_at: string;
  updated_at: string;
};

function parseJson<T>(value: string | T): T {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function rowToCharacter(row: CharacterRow): CharacterRecord {
  return {
    id: row.id,
    creatorUserId: row.creator_user_id,
    name: row.name,
    summary: row.summary,
    avatarUrl: row.avatar_url,
    coreStats: parseJson<CharacterRecord['coreStats']>(row.core_stats),
    traits: parseJson<Record<string, unknown>>(row.traits),
    isOriginalConfirmed: row.is_original_confirmed,
    visibility: row.visibility,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// --- SQL-backed CharacterStore ---

export type CreateCharacterInput = {
  creatorUserId: string;
  name: string;
  summary: string;
  avatarUrl: string;
  coreStats: CharacterRecord['coreStats'];
  traits: Record<string, unknown>;
  isOriginalConfirmed: boolean;
};

export type PatchCharacterFields = {
  name?: string;
  summary?: string;
  avatarUrl?: string;
  coreStats?: CharacterRecord['coreStats'];
  traits?: Record<string, unknown>;
  visibility?: CharacterVisibility;
};

export type PatchActor = {
  userId: string;
  role: 'USER' | 'CREATOR' | 'MODERATOR' | 'ADMIN';
};

export type ListPublicOpts = {
  limit: number;
  cursor?: string;
};

export class SqlCharacterStore {
  constructor(
    private readonly db: SqlExecutor,
    private readonly cursorSecret?: string,
  ) {}

  async get(id: string): Promise<CharacterRecord | null> {
    const sql = `
      SELECT id, creator_user_id, name, summary, avatar_url,
             core_stats, traits, meta, is_original_confirmed,
             visibility, created_at, updated_at
      FROM characters
      WHERE id = $1
    `;

    const row = await this.db.queryOne<CharacterRow>(sql, [id]);
    return row ? rowToCharacter(row) : null;
  }

  async create(input: CreateCharacterInput): Promise<CharacterRecord> {
    const sql = `
      INSERT INTO characters
        (creator_user_id, name, summary, avatar_url, core_stats, traits, is_original_confirmed, visibility)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, 'public')
      RETURNING id, creator_user_id, name, summary, avatar_url,
                core_stats, traits, meta, is_original_confirmed,
                visibility, created_at, updated_at
    `;

    const rows = await this.db.query<CharacterRow>(sql, [
      input.creatorUserId,
      input.name,
      input.summary,
      input.avatarUrl,
      JSON.stringify(input.coreStats),
      JSON.stringify(input.traits),
      input.isOriginalConfirmed,
    ]);

    return rowToCharacter(rows[0]!);
  }

  async listPublic(opts: ListPublicOpts): Promise<{ items: CharacterRecord[]; nextCursor?: string }> {
    const params: unknown[] = [opts.limit + 1];
    let cursorClause = '';

    if (opts.cursor) {
      let ts: string;
      let id: string;

      if (this.cursorSecret) {
        const verified = verifyCursor(opts.cursor, this.cursorSecret, 'characters.listPublic');
        if (!verified.ok) return { items: [] };
        ts = verified.data.ts;
        id = verified.data.id;
      } else {
        const sepIdx = opts.cursor.lastIndexOf(':');
        ts = opts.cursor.slice(0, sepIdx);
        id = opts.cursor.slice(sepIdx + 1);
      }

      cursorClause = 'AND (created_at, id) < ($2, $3)';
      params.push(ts, id);
    }

    const sql = `
      SELECT id, creator_user_id, name, summary, avatar_url,
             core_stats, traits, meta, is_original_confirmed,
             visibility, created_at, updated_at
      FROM characters
      WHERE visibility = 'public'
        AND is_original_confirmed = true
        ${cursorClause}
      ORDER BY created_at DESC, id DESC
      LIMIT $1
    `;

    const rows = await this.db.query<CharacterRow>(sql, params);
    const hasMore = rows.length > opts.limit;
    const items = (hasMore ? rows.slice(0, opts.limit) : rows).map(rowToCharacter);

    let nextCursor: string | undefined;
    if (hasMore) {
      const last = items[items.length - 1]!;
      if (this.cursorSecret) {
        nextCursor = signCursor(
          { endpoint: 'characters.listPublic', ts: last.createdAt, id: last.id },
          this.cursorSecret,
        );
      } else {
        nextCursor = `${last.createdAt}:${last.id}`;
      }
    }

    return { items, nextCursor };
  }

  async patch(
    id: string,
    fields: PatchCharacterFields,
    actor: PatchActor,
  ): Promise<CharacterRecord | null> {
    const setClauses: string[] = ['updated_at = now()'];
    const params: unknown[] = [];
    let idx = 1;

    if (fields.name !== undefined) {
      setClauses.push(`name = $${idx}`);
      params.push(fields.name);
      idx++;
    }
    if (fields.summary !== undefined) {
      setClauses.push(`summary = $${idx}`);
      params.push(fields.summary);
      idx++;
    }
    if (fields.avatarUrl !== undefined) {
      setClauses.push(`avatar_url = $${idx}`);
      params.push(fields.avatarUrl);
      idx++;
    }
    if (fields.coreStats !== undefined) {
      setClauses.push(`core_stats = $${idx}::jsonb`);
      params.push(JSON.stringify(fields.coreStats));
      idx++;
    }
    if (fields.traits !== undefined) {
      setClauses.push(`traits = $${idx}::jsonb`);
      params.push(JSON.stringify(fields.traits));
      idx++;
    }
    if (fields.visibility !== undefined) {
      setClauses.push(`visibility = $${idx}`);
      params.push(fields.visibility);
      idx++;
    }

    // WHERE clause: always filter by id
    let where = `id = $${idx}`;
    params.push(id);
    idx++;

    // TOCTOU ownership guard: non-privileged actors can only edit their own
    const privileged = actor.role === 'MODERATOR' || actor.role === 'ADMIN';
    if (!privileged) {
      where += ` AND creator_user_id = $${idx}`;
      params.push(actor.userId);
      idx++;
    }

    const sql = `
      UPDATE characters
      SET ${setClauses.join(', ')}
      WHERE ${where}
      RETURNING id, creator_user_id, name, summary, avatar_url,
                core_stats, traits, meta, is_original_confirmed,
                visibility, created_at, updated_at
    `;

    const rows = await this.db.query<CharacterRow>(sql, params);
    return rows.length > 0 ? rowToCharacter(rows[0]!) : null;
  }
}
