import type { MatchStateAdapter, MatchSnapshot } from '../handlers/match-evaluation-handler.ts';
import type { SqlExecutor } from './sql-executor.ts';

// --- DB row shape from the joined query ---

type MatchDbRow = {
  id: string;
  status: string;
  evaluation_attempts: number;
  title: string;
  description: string | null;
  left_id: string;
  left_name: string;
  left_core_stats: Record<string, number>;
  left_traits: Record<string, unknown>;
  right_id: string;
  right_name: string;
  right_core_stats: Record<string, number>;
  right_traits: Record<string, unknown>;
};

// --- SQL-backed adapter ---

export class SqlMatchStateAdapter implements MatchStateAdapter {
  constructor(private readonly db: SqlExecutor) {}

  async getMatchForEvaluation(matchId: string): Promise<MatchSnapshot | null> {
    const sql = `
      SELECT
        m.id,
        m.status,
        m.evaluation_attempts,
        m.title,
        m.description,
        lc.id   AS left_id,
        lc.name AS left_name,
        lc.core_stats AS left_core_stats,
        lc.traits AS left_traits,
        rc.id   AS right_id,
        rc.name AS right_name,
        rc.core_stats AS right_core_stats,
        rc.traits AS right_traits
      FROM matches m
      JOIN characters lc ON lc.id = m.left_character_id
      JOIN characters rc ON rc.id = m.right_character_id
      WHERE m.id = $1
      FOR UPDATE OF m
    `;

    const row = (await this.db.queryOne(sql, [matchId])) as MatchDbRow | null;
    if (!row) return null;

    return {
      id: row.id,
      status: row.status as MatchSnapshot['status'],
      evaluationAttempts: row.evaluation_attempts,
      title: row.title,
      description: row.description,
      leftCharacter: {
        id: row.left_id,
        name: row.left_name,
        coreStats: row.left_core_stats,
        traits: row.left_traits,
      },
      rightCharacter: {
        id: row.right_id,
        name: row.right_name,
        coreStats: row.right_core_stats,
        traits: row.right_traits,
      },
    };
  }

  async completeSuccess(
    matchId: string,
    aiResult: Record<string, unknown>,
  ): Promise<{ ok: true } | { ok: false; code: string }> {
    const sql = `
      UPDATE matches
      SET status = 'evaluated',
          ai_result = $1::jsonb,
          evaluated_at = now(),
          evaluation_attempts = evaluation_attempts + 1,
          updated_at = now()
      WHERE id = $2
        AND status = 'evaluating'
    `;

    const updated = await this.db.execute(sql, [JSON.stringify(aiResult), matchId]);
    return updated > 0 ? { ok: true } : { ok: false, code: 'state_conflict' };
  }

  async completeFailure(
    matchId: string,
    errorCode: string,
    finalFailure: boolean,
    _providerAttempted: boolean,
  ): Promise<{ ok: true } | { ok: false; code: string }> {
    if (finalFailure) {
      const sql = `
        UPDATE matches
        SET status = 'evaluation_failed',
            evaluation_error_code = $1,
            evaluation_attempts = evaluation_attempts + 1,
            updated_at = now()
        WHERE id = $2
          AND status = 'evaluating'
      `;
      const updated = await this.db.execute(sql, [errorCode, matchId]);
      return updated > 0 ? { ok: true } : { ok: false, code: 'state_conflict' };
    }

    const sql = `
      UPDATE matches
      SET evaluation_attempts = evaluation_attempts + 1,
          updated_at = now()
      WHERE id = $1
        AND status = 'evaluating'
    `;
    const updated = await this.db.execute(sql, [matchId]);
    return updated > 0 ? { ok: true } : { ok: false, code: 'state_conflict' };
  }
}
