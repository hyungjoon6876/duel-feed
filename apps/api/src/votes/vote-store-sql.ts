import type { SqlExecutor } from '../db/sql-executor.ts';
import type { VoteSide, VoteRecord } from './vote-store.ts';

// --- DB row shape ---

type VoteRow = {
  id: string;
  match_id: string;
  user_id: string;
  side: string;
  created_at: string;
};

type SummaryRow = {
  side: string;
  count: string; // COUNT returns bigint text in pg
};

// --- Helpers ---

function rowToRecord(row: VoteRow): VoteRecord {
  return {
    matchId: row.match_id,
    userId: row.user_id,
    side: row.side as VoteSide,
    createdAt: row.created_at,
  };
}

// --- SQL-backed vote store ---

export class SqlVoteStore {
  constructor(private readonly db: SqlExecutor) {}

  async create(
    matchId: string,
    userId: string,
    side: VoteSide,
  ): Promise<
    { ok: true; vote: VoteRecord } | { ok: false; code: 'DUPLICATE_VOTE' }
  > {
    const rows = await this.db.query<VoteRow>(
      `INSERT INTO votes (match_id, user_id, side)
       VALUES ($1, $2, $3)
       ON CONFLICT (match_id, user_id) DO NOTHING
       RETURNING id, match_id, user_id, side, created_at`,
      [matchId, userId, side],
    );

    if (rows.length === 0) {
      return { ok: false, code: 'DUPLICATE_VOTE' };
    }

    return { ok: true, vote: rowToRecord(rows[0]) };
  }

  async summarize(
    matchId: string,
  ): Promise<{ left: number; right: number; total: number }> {
    const rows = await this.db.query<SummaryRow>(
      `SELECT side, COUNT(*) AS count
         FROM votes
        WHERE match_id = $1
        GROUP BY side`,
      [matchId],
    );

    let left = 0;
    let right = 0;

    for (const row of rows) {
      const n = Number(row.count);
      if (row.side === 'left') left = n;
      if (row.side === 'right') right = n;
    }

    return { left, right, total: left + right };
  }
}
