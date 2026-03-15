import type { AiEvaluationInput } from './ai-provider-adapter.ts';

export type PromptPayload = {
  system: string;
  user: string;
};

export function buildEvaluationPrompt(input: AiEvaluationInput): PromptPayload {
  if (!input.matchId.trim()) {
    throw new Error('invalid_prompt:match_id_required');
  }

  if (!input.leftCharacter?.id || !input.rightCharacter?.id) {
    throw new Error('invalid_prompt:character_required');
  }

  const system = [
    'You are an impartial duel evaluator.',
    'Given two characters and duel context, decide winner and explain briefly.',
    'Return JSON only with shape: {"winner":"left|right|draw","reasoning":"string","scores":{"left":number,"right":number}}.',
    'Scores should be in range 0..100 and consistent with the winner.'
  ].join(' ');

  const user = JSON.stringify(
    {
      matchId: input.matchId,
      title: input.title,
      description: input.description,
      leftCharacter: input.leftCharacter,
      rightCharacter: input.rightCharacter
    },
    null,
    2
  );

  return { system, user };
}

export function parseEvaluationResponse(raw: string):
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; message: string } {
  try {
    const parsed = JSON.parse(raw) as {
      winner?: unknown;
      reasoning?: unknown;
      scores?: { left?: unknown; right?: unknown };
    };

    if (parsed.winner !== 'left' && parsed.winner !== 'right' && parsed.winner !== 'draw') {
      return { ok: false, message: 'winner_invalid' };
    }

    if (typeof parsed.reasoning !== 'string' || parsed.reasoning.trim().length === 0) {
      return { ok: false, message: 'reasoning_invalid' };
    }

    if (
      typeof parsed.scores?.left !== 'number' ||
      Number.isNaN(parsed.scores.left) ||
      typeof parsed.scores?.right !== 'number' ||
      Number.isNaN(parsed.scores.right)
    ) {
      return { ok: false, message: 'scores_invalid' };
    }

    return {
      ok: true,
      result: {
        winner: parsed.winner,
        reasoning: parsed.reasoning,
        scores: {
          left: parsed.scores.left,
          right: parsed.scores.right
        }
      }
    };
  } catch {
    return { ok: false, message: 'response_parse_failed' };
  }
}
