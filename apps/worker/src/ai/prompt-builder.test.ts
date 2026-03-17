import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEvaluationPrompt, parseEvaluationResponse } from './prompt-builder.ts';
import type { AiEvaluationInput } from './ai-provider-adapter.ts';

function makeInput(): AiEvaluationInput {
  return {
    matchId: 'match-1',
    title: 'Knight vs Mage',
    description: 'Foggy arena',
    leftCharacter: {
      id: 'left-1',
      name: 'Knight',
      coreStats: { atk: 75, def: 90 },
      traits: { role: 'tank' }
    },
    rightCharacter: {
      id: 'right-1',
      name: 'Mage',
      coreStats: { atk: 92, def: 52 },
      traits: { role: 'caster' }
    }
  };
}

test('buildEvaluationPrompt includes character names and stats', () => {
  const prompt = buildEvaluationPrompt(makeInput());

  assert.match(prompt.system, /Return JSON only/);
  assert.match(prompt.user, /Knight/);
  assert.match(prompt.user, /Mage/);
  assert.match(prompt.user, /atk=75/);
  assert.match(prompt.user, /atk=92/);
});

test('buildEvaluationPrompt handles null description', () => {
  const input = makeInput();
  input.description = null;

  const prompt = buildEvaluationPrompt(input);

  assert.doesNotMatch(prompt.user, /Context:/);
  assert.match(prompt.user, /Knight/);
});

test('parseEvaluationResponse parses valid response', () => {
  const parsed = parseEvaluationResponse(
    JSON.stringify({
      winner: 'left',
      reasoning: 'Knight survives burst then wins in melee.',
      scores: { left: 82, right: 69 }
    })
  );

  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.result.winner, 'left');
  }
});

test('parseEvaluationResponse rejects missing winner field', () => {
  const parsed = parseEvaluationResponse(
    JSON.stringify({
      reasoning: 'Missing winner',
      scores: { left: 50, right: 50 }
    })
  );

  assert.deepEqual(parsed, { ok: false, message: 'winner_invalid' });
});

test('parseEvaluationResponse rejects invalid JSON', () => {
  const parsed = parseEvaluationResponse('{not-json');

  assert.deepEqual(parsed, { ok: false, message: 'response_parse_failed' });
});
