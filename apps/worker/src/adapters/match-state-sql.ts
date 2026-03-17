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
  left_summary: string;
  left_core_stats: Record<string, number>;
  left_abilities: string;
  left_fighting_style: string;
  left_weaknesses: string;
  left_lore: string;
  left_traits: Record<string, unknown>;
  right_id: string;
  right_name: string;
  right_summary: string;
  right_core_stats: Record<string, number>;
  right_abilities: string;
  right_fighting_style: string;
  right_weaknesses: string;
  right_lore: string;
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
        lc.summary AS left_summary,
        lc.core_stats AS left_core_stats,
        lc.abilities AS left_abilities,
        lc.fighting_style AS left_fighting_style,
        lc.weaknesses AS left_weaknesses,
        lc.lore AS left_lore,
        lc.traits AS left_traits,
        rc.id   AS right_id,
        rc.name AS right_name,
        rc.summary AS right_summary,
        rc.core_stats AS right_core_stats,
        rc.abilities AS right_abilities,
        rc.fighting_style AS right_fighting_style,
        rc.weaknesses AS right_weaknesses,
        rc.lore AS right_lore,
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
        summary: row.left_summary,
        coreStats: row.left_core_stats,
        abilities: row.left_abilities,
        fightingStyle: row.left_fighting_style,
        weaknesses: row.left_weaknesses,
        lore: row.left_lore,
        traits: row.left_traits,
      },
      rightCharacter: {
        id: row.right_id,
        name: row.right_name,
        summary: row.right_summary,
        coreStats: row.right_core_stats,
        abilities: row.right_abilities,
        fightingStyle: row.right_fighting_style,
        weaknesses: row.right_weaknesses,
        lore: row.right_lore,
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
