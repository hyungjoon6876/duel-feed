import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlMatchStateAdapter } from './match-state-sql.ts';
import type { SqlExecutor } from './sql-executor.ts';

// --- Fake in-memory row store ---

type FakeRow = {
  id: string;
  status: string;
  evaluation_attempts: number;
  title: string;
  description: string | null;
  ai_result: string | null;
  evaluation_error_code: string | null;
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

function createFakeExecutor(
  rows: Map<string, FakeRow>,
): SqlExecutor & { rows: Map<string, FakeRow> } {
  return {
    rows,

    async queryOne(_sql: string, params: readonly unknown[]): Promise<unknown> {
      const matchId = params[0] as string;
      return rows.get(matchId) ?? null;
    },

    async execute(sql: string, params: readonly unknown[]): Promise<number> {
      // Distinguish SQL variants by content
      if (sql.includes("status = 'evaluated'")) {
        // completeSuccess: params = [JSON.stringify(aiResult), matchId]
        const matchId = params[1] as string;
        const row = rows.get(matchId);
        if (!row || row.status !== 'evaluating') return 0;
        row.status = 'evaluated';
        row.ai_result = params[0] as string;
        row.evaluation_attempts += 1;
        return 1;
      }

      if (sql.includes("status = 'evaluation_failed'")) {
        // completeFailure(finalFailure=true): params = [errorCode, matchId]
        const matchId = params[1] as string;
        const row = rows.get(matchId);
        if (!row || row.status !== 'evaluating') return 0;
        row.status = 'evaluation_failed';
        row.evaluation_error_code = params[0] as string;
        row.evaluation_attempts += 1;
        return 1;
      }

      if (sql.includes('evaluation_attempts = evaluation_attempts + 1')) {
        // completeFailure(finalFailure=false): params = [matchId]
        const matchId = params[0] as string;
        const row = rows.get(matchId);
        if (!row || row.status !== 'evaluating') return 0;
        row.evaluation_attempts += 1;
        return 1;
      }

      return 0;
    },
  };
}

function makeRow(overrides: Partial<FakeRow> = {}): FakeRow {
  return {
    id: 'match-1',
    status: 'evaluating',
    evaluation_attempts: 0,
    title: 'Epic Showdown',
    description: 'A legendary battle',
    ai_result: null,
    evaluation_error_code: null,
    left_id: 'char-l',
    left_name: 'Hero',
    left_summary: 'A brave hero',
    left_core_stats: { attack: 80, defense: 60 },
    left_abilities: 'Sword mastery',
    left_fighting_style: 'Aggressive',
    left_weaknesses: 'Magic',
    left_lore: 'Born in the north',
    left_traits: { alignment: 'good' },
    right_id: 'char-r',
    right_name: 'Villain',
    right_summary: 'A dark villain',
    right_core_stats: { attack: 70, defense: 75 },
    right_abilities: 'Dark magic',
    right_fighting_style: 'Defensive',
    right_weaknesses: 'Light',
    right_lore: 'Corrupted by power',
    right_traits: { alignment: 'evil' },
    ...overrides,
  };
}

// --- Tests ---

test('getMatchForEvaluation returns snapshot for evaluating match', async () => {
  const row = makeRow();
  const db = createFakeExecutor(new Map([['match-1', row]]));
  const adapter = new SqlMatchStateAdapter(db);

  const snapshot = await adapter.getMatchForEvaluation('match-1');

  assert.ok(snapshot);
  assert.equal(snapshot.id, 'match-1');
  assert.equal(snapshot.status, 'evaluating');
  assert.equal(snapshot.evaluationAttempts, 0);
  assert.equal(snapshot.title, 'Epic Showdown');
  assert.equal(snapshot.description, 'A legendary battle');
  assert.deepEqual(snapshot.leftCharacter, {
    id: 'char-l',
    name: 'Hero',
    summary: 'A brave hero',
    coreStats: { attack: 80, defense: 60 },
    abilities: 'Sword mastery',
    fightingStyle: 'Aggressive',
    weaknesses: 'Magic',
    lore: 'Born in the north',
    traits: { alignment: 'good' },
  });
  assert.deepEqual(snapshot.rightCharacter, {
    id: 'char-r',
    name: 'Villain',
    summary: 'A dark villain',
    coreStats: { attack: 70, defense: 75 },
    abilities: 'Dark magic',
    fightingStyle: 'Defensive',
    weaknesses: 'Light',
    lore: 'Corrupted by power',
    traits: { alignment: 'evil' },
  });
});

test('getMatchForEvaluation returns null for missing match', async () => {
  const db = createFakeExecutor(new Map());
  const adapter = new SqlMatchStateAdapter(db);

  const snapshot = await adapter.getMatchForEvaluation('nonexistent');

  assert.equal(snapshot, null);
});

test('completeSuccess transitions to evaluated', async () => {
  const row = makeRow();
  const db = createFakeExecutor(new Map([['match-1', row]]));
  const adapter = new SqlMatchStateAdapter(db);

  const result = await adapter.completeSuccess('match-1', { winner: 'left', score: 85 });

  assert.deepEqual(result, { ok: true });
  assert.equal(row.status, 'evaluated');
  assert.equal(row.evaluation_attempts, 1);
  assert.equal(row.ai_result, JSON.stringify({ winner: 'left', score: 85 }));
});

test('completeSuccess returns error when status changed', async () => {
  const row = makeRow({ status: 'archived' });
  const db = createFakeExecutor(new Map([['match-1', row]]));
  const adapter = new SqlMatchStateAdapter(db);

  const result = await adapter.completeSuccess('match-1', { winner: 'left' });

  assert.deepEqual(result, { ok: false, code: 'state_conflict' });
  assert.equal(row.status, 'archived');
});

test('completeFailure with finalFailure=true sets evaluation_failed', async () => {
  const row = makeRow();
  const db = createFakeExecutor(new Map([['match-1', row]]));
  const adapter = new SqlMatchStateAdapter(db);

  const result = await adapter.completeFailure('match-1', 'provider_timeout', true, true);

  assert.deepEqual(result, { ok: true });
  assert.equal(row.status, 'evaluation_failed');
  assert.equal(row.evaluation_error_code, 'provider_timeout');
  assert.equal(row.evaluation_attempts, 1);
});

test('completeFailure with finalFailure=false increments attempts only', async () => {
  const row = makeRow({ evaluation_attempts: 2 });
  const db = createFakeExecutor(new Map([['match-1', row]]));
  const adapter = new SqlMatchStateAdapter(db);

  const result = await adapter.completeFailure('match-1', 'network_error', false, true);

  assert.deepEqual(result, { ok: true });
  assert.equal(row.status, 'evaluating');
  assert.equal(row.evaluation_attempts, 3);
  assert.equal(row.evaluation_error_code, null);
});

test('completeFailure returns error when status not evaluating', async () => {
  const row = makeRow({ status: 'evaluated' });
  const db = createFakeExecutor(new Map([['match-1', row]]));
  const adapter = new SqlMatchStateAdapter(db);

  const result = await adapter.completeFailure('match-1', 'provider_timeout', true, true);

  assert.deepEqual(result, { ok: false, code: 'state_conflict' });
  assert.equal(row.status, 'evaluated');
});
