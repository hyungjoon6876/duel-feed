import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createAiProvider, MockAiProvider } from './ai-provider-adapter.ts';

const sampleInput = {
  matchId: 'match-1',
  leftCharacter: { id: 'left', name: 'Left', coreStats: { power: 80 }, traits: {} },
  rightCharacter: { id: 'right', name: 'Right', coreStats: { power: 75 }, traits: {} },
  title: 'Left vs Right',
  description: null
};

describe('createAiProvider', () => {
  it('returns MockAiProvider only when mock mode is explicitly allowed', () => {
    const provider = createAiProvider('mock', { allowMock: true });
    assert.ok(provider instanceof MockAiProvider);
  });

  it('fails closed with a mock-specific error when mock provider is requested without explicit opt-in', async () => {
    const provider = createAiProvider('mock');
    const result = await provider.evaluate(sampleInput);

    assert.equal(result.ok, false);
    assert.equal(result.failureCode, 'provider_4xx_non_retryable');
    assert.equal(result.message, 'mock_provider_not_allowed');
  });

  it('returns non-retryable failure when real provider has no API key', async () => {
    const provider = createAiProvider('openai');
    const result = await provider.evaluate(sampleInput);

    assert.equal(result.ok, false);
    assert.equal(result.failureCode, 'provider_4xx_non_retryable');
    assert.equal(result.message, 'openai_provider_not_configured');
  });

  it('maps valid provider JSON response to success', async () => {
    const provider = createAiProvider('openai', {
      apiKey: 'test-key',
      fetchImpl: async (input, init) => {
        assert.equal(String(input), 'https://api.openai.com/v1/chat/completions');
        assert.equal((init?.headers as Record<string, string>).authorization, 'Bearer test-key');
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    winner: 'left',
                    reasoning: 'left has advantage',
                    scores: { left: 90, right: 72 }
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });

    const result = await provider.evaluate(sampleInput);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.result.winner, 'left');
    }
  });

  it('maps 429 to provider_rate_limited', async () => {
    const provider = createAiProvider('openai', {
      apiKey: 'test-key',
      fetchImpl: async () => new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429 })
    });

    const result = await provider.evaluate(sampleInput);
    assert.equal(result.ok, false);
    assert.equal(result.failureCode, 'provider_rate_limited');
  });

  it('maps valid anthropic response to success', async () => {
    const provider = createAiProvider('anthropic', {
      apiKey: 'test-key',
      fetchImpl: async (input, init) => {
        assert.equal(String(input), 'https://api.anthropic.com/v1/messages');
        assert.equal((init?.headers as Record<string, string>)['x-api-key'], 'test-key');
        return new Response(
          JSON.stringify({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  winner: 'right',
                  reasoning: 'right has better defense',
                  scores: { left: 70, right: 84 }
                })
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });

    const result = await provider.evaluate(sampleInput);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.result.winner, 'right');
    }
  });

  it('accepts draw winner from provider JSON response', async () => {
    const provider = createAiProvider('openai', {
      apiKey: 'test-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    winner: 'draw',
                    reasoning: 'Both characters neutralize each other.',
                    scores: { left: 81, right: 81 }
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });

    const result = await provider.evaluate(sampleInput);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.result.winner, 'draw');
    }
  });

  it('returns invalid_output for anthropic response without text block', async () => {
    const provider = createAiProvider('anthropic', {
      apiKey: 'test-key',
      fetchImpl: async () =>
        new Response(JSON.stringify({ content: [{ type: 'tool_use' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    });

    const result = await provider.evaluate(sampleInput);
    assert.equal(result.ok, false);
    assert.equal(result.failureCode, 'invalid_output');
  });
});
