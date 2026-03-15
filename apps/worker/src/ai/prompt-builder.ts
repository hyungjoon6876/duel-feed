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
    'You are an impartial duel evaluator for original characters.',
    'Analyze each character\'s abilities, fighting style, weaknesses, and lore to determine the match outcome.',
    'Consider tactical matchups: a character\'s strengths may counter another\'s weaknesses.',
    'Return JSON only: {"winner":"left|right|draw","reasoning":"string (2-4 sentences explaining the key factors)","scores":{"left":number,"right":number}}.',
    'Scores: 0-100, reflecting overall combat effectiveness in this specific matchup.'
  ].join(' ');

  const formatCharacter = (c: typeof input.leftCharacter, side: string) => {
    const parts = [`[${side}] ${c.name}`];
    if (c.summary) parts.push(`Summary: ${c.summary}`);
    if (c.abilities) parts.push(`Abilities: ${c.abilities}`);
    if (c.fightingStyle) parts.push(`Fighting Style: ${c.fightingStyle}`);
    if (c.weaknesses) parts.push(`Weaknesses: ${c.weaknesses}`);
    if (c.lore) parts.push(`Lore: ${c.lore}`);
    if (c.coreStats && Object.keys(c.coreStats).length > 0) {
      parts.push(`Stats: ${Object.entries(c.coreStats).map(([k, v]) => `${k}=${v}`).join(', ')}`);
    }
    return parts.join('\n');
  };

  const user = [
    `Match: ${input.title}`,
    input.description ? `Context: ${input.description}` : '',
    '',
    formatCharacter(input.leftCharacter, 'LEFT'),
    '',
    formatCharacter(input.rightCharacter, 'RIGHT'),
  ].filter(Boolean).join('\n');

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
