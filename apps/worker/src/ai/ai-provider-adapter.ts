import type { MatchEvaluationFailureCode } from '../retry-policy.ts';

export type AiEvaluationInput = {
  matchId: string;
  leftCharacter: { id: string; name: string; summary?: string; coreStats: Record<string, number>; abilities?: string; fightingStyle?: string; weaknesses?: string; lore?: string; traits: Record<string, unknown> };
  rightCharacter: { id: string; name: string; summary?: string; coreStats: Record<string, number>; abilities?: string; fightingStyle?: string; weaknesses?: string; lore?: string; traits: Record<string, unknown> };
  title: string;
  description: string | null;
};

export type AiEvaluationResult =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; failureCode: MatchEvaluationFailureCode; message: string };

export interface AiProviderAdapter {
  evaluate(input: AiEvaluationInput): Promise<AiEvaluationResult>;
}

export class MockAiProvider implements AiProviderAdapter {
  private scenario: 'success' | MatchEvaluationFailureCode = 'success';
  private callCount = 0;

  setScenario(scenario: 'success' | MatchEvaluationFailureCode) {
    this.scenario = scenario;
  }

  getCallCount() {
    return this.callCount;
  }

  async evaluate(input: AiEvaluationInput): Promise<AiEvaluationResult> {
    this.callCount++;

    if (this.scenario === 'success') {
      return {
        ok: true,
        result: {
          winner: 'left',
          reasoning: `Mock evaluation for match ${input.matchId}`,
          scores: { left: 78, right: 65 },
          evaluatedAt: new Date().toISOString()
        }
      };
    }

    return {
      ok: false,
      failureCode: this.scenario,
      message: `Mock failure: ${this.scenario}`
    };
  }
}

type AiProvider = 'openai' | 'anthropic' | 'mock';

type FetchLike = typeof fetch;

type CreateAiProviderOptions = {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  endpoint?: string;
  fetchImpl?: FetchLike;
  allowMock?: boolean;
};

class HttpAiProvider implements AiProviderAdapter {
  constructor(
    private readonly provider: Exclude<AiProvider, 'mock'>,
    private readonly options: Required<Pick<CreateAiProviderOptions, 'apiKey'>> &
      Omit<CreateAiProviderOptions, 'apiKey'>
  ) {}

  private resolveEndpoint(): string {
    if (this.options.endpoint) {
      return this.options.endpoint;
    }

    if (this.provider === 'anthropic') {
      return 'https://api.anthropic.com/v1/messages';
    }

    return 'https://api.openai.com/v1/chat/completions';
  }

  private buildRequest(input: AiEvaluationInput): { headers: Record<string, string>; body: string } {
    const instruction =
      'You evaluate 1v1 duel matches. Return strict JSON with keys: winner(left|right|draw), reasoning(string), scores.left(number), scores.right(number).';

    if (this.provider === 'anthropic') {
      return {
        headers: {
          'x-api-key': this.options.apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          model: this.options.model ?? 'claude-3-5-haiku-latest',
          max_tokens: 800,
          system: instruction,
          messages: [{ role: 'user', content: JSON.stringify(input) }]
        })
      };
    }

    return {
      headers: {
        authorization: `Bearer ${this.options.apiKey}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: this.options.model ?? 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: instruction
          },
          {
            role: 'user',
            content: JSON.stringify(input)
          }
        ]
      })
    };
  }

  private extractContent(body: unknown): string | null {
    if (!body || typeof body !== 'object') {
      return null;
    }

    if (this.provider === 'anthropic') {
      const contentBlocks = (body as { content?: Array<{ type?: string; text?: string }> }).content;
      const textBlock = contentBlocks?.find((block) => block?.type === 'text' && typeof block.text === 'string');
      return textBlock?.text ?? null;
    }

    const choices = (body as { choices?: Array<{ message?: { content?: string | null } }> }).choices;
    return choices?.[0]?.message?.content ?? null;
  }

  async evaluate(input: AiEvaluationInput): Promise<AiEvaluationResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 12_000);

    try {
      const request = this.buildRequest(input);
      const response = await (this.options.fetchImpl ?? fetch)(this.resolveEndpoint(), {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        signal: controller.signal
      });

      if (response.status === 429) {
        return { ok: false, failureCode: 'provider_rate_limited', message: `${this.provider}_rate_limited` };
      }

      if (response.status >= 400 && response.status < 500) {
        return { ok: false, failureCode: 'provider_4xx_non_retryable', message: `${this.provider}_request_rejected` };
      }

      if (!response.ok) {
        return { ok: false, failureCode: 'network_error', message: `${this.provider}_http_${response.status}` };
      }

      const body = (await response.json()) as unknown;
      const content = this.extractContent(body);
      if (!content) {
        return { ok: false, failureCode: 'invalid_output', message: `${this.provider}_empty_response` };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        return { ok: false, failureCode: 'invalid_output', message: `${this.provider}_invalid_json` };
      }

      if (!isValidEvaluationResult(parsed)) {
        return { ok: false, failureCode: 'invalid_output', message: `${this.provider}_schema_invalid` };
      }

      return { ok: true, result: parsed };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return { ok: false, failureCode: 'provider_timeout', message: `${this.provider}_timeout` };
      }
      return { ok: false, failureCode: 'network_error', message: `${this.provider}_network_error` };
    } finally {
      clearTimeout(timeout);
    }
  }
}

class UnavailableAiProvider implements AiProviderAdapter {
  constructor(private readonly provider: Exclude<AiProvider, 'mock'>) {}

  async evaluate(): Promise<AiEvaluationResult> {
    return {
      ok: false,
      failureCode: 'provider_4xx_non_retryable',
      message: `${this.provider}_provider_not_configured`
    };
  }
}

class MockProviderDisabled implements AiProviderAdapter {
  async evaluate(): Promise<AiEvaluationResult> {
    return {
      ok: false,
      failureCode: 'provider_4xx_non_retryable',
      message: 'mock_provider_not_allowed'
    };
  }
}

function isValidEvaluationResult(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const asRecord = value as Record<string, unknown>;
  const winner = asRecord.winner;
  const reasoning = asRecord.reasoning;
  const scores = asRecord.scores;
  if (!(winner === 'left' || winner === 'right' || winner === 'draw')) return false;
  if (typeof reasoning !== 'string' || reasoning.length === 0) return false;
  if (!scores || typeof scores !== 'object') return false;
  const left = (scores as Record<string, unknown>).left;
  const right = (scores as Record<string, unknown>).right;
  return Number.isFinite(left) && Number.isFinite(right);
}

export function createAiProvider(provider: AiProvider, options: CreateAiProviderOptions = {}): AiProviderAdapter {
  if (provider === 'mock') {
    if (options.allowMock) {
      return new MockAiProvider();
    }

    return new MockProviderDisabled();
  }

  if (!options.apiKey) {
    return new UnavailableAiProvider(provider);
  }

  return new HttpAiProvider(provider, {
    apiKey: options.apiKey,
    model: options.model,
    timeoutMs: options.timeoutMs,
    endpoint: options.endpoint,
    fetchImpl: options.fetchImpl
  });
}
