# Cycle 8: AI Provider Adapter (OpenAI / Anthropic)

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace `MockAiProvider` with a real `AiProviderAdapter` that calls OpenAI or Anthropic APIs, constructs prompts from match data, parses structured AI responses, and maps errors to `MatchEvaluationFailureCode`.

**Architecture:** Create a provider-agnostic `HttpAiProvider` that uses the OpenAI chat completions API format (Anthropic also supports this via compatible endpoints or SDK). The adapter constructs a system prompt + user prompt from `AiEvaluationInput`, sends the request with timeout, validates the JSON response against an expected schema, and maps HTTP/network errors to failure codes. A factory function selects the provider based on `AI_PROVIDER` env var. `MockAiProvider` is kept for tests and dev mode.

**Tech Stack:** TypeScript, node:test, openai SDK (to be added)

---

## Context for Implementer

### Key Files to Read First
- `apps/worker/src/ai/ai-provider-adapter.ts` — `AiProviderAdapter` interface + `MockAiProvider` (keep MockAiProvider intact)
- `apps/worker/src/retry-policy.ts` — `MatchEvaluationFailureCode` type (8 failure codes)
- `apps/worker/src/handlers/match-evaluation-handler.ts` — how `ai.evaluate()` is called (lines 133-139)
- `apps/worker/src/main.ts` — where to wire (currently `new MockAiProvider()` at line 101)
- `packages/config/src/index.ts` — env vars: `AI_PROVIDER`, `AI_API_KEY`, `AI_API_KEY_FILE`
- `PLAN.md` lines 2730-2739 — AI env config: `AI_PROVIDER=openai|anthropic|mock`, `AI_MODEL=gpt-4o-mini`, `AI_TIMEOUT_MS=30000`, `AI_MAX_RETRIES=2`, `AI_RESPONSE_SCHEMA_VERSION=1`
- `PLAN.md` lines 1899-1916 — Worker failure code standard (9.6)

### Interface Contract

```typescript
// From ai-provider-adapter.ts
export type AiEvaluationInput = {
  matchId: string;
  leftCharacter: { id: string; name: string; coreStats: Record<string, number>; traits: Record<string, unknown> };
  rightCharacter: { id: string; name: string; coreStats: Record<string, number>; traits: Record<string, unknown> };
  title: string;
  description: string | null;
};

export type AiEvaluationResult =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; failureCode: MatchEvaluationFailureCode; message: string };

export interface AiProviderAdapter {
  evaluate(input: AiEvaluationInput): Promise<AiEvaluationResult>;
}
```

### Failure Code Mapping (PLAN 9.6)

| HTTP / Error Scenario | MatchEvaluationFailureCode |
|---|---|
| Timeout (AbortSignal, ETIMEDOUT) | `provider_timeout` |
| 429 Too Many Requests | `provider_rate_limited` |
| DNS/TLS/Connection error | `network_error` |
| Response JSON parse error | `invalid_output` |
| Response missing required fields | `invalid_output` |
| 400/401/403 (non-retryable client error) | `provider_4xx_non_retryable` |
| Prompt construction error (should not happen) | `invalid_prompt` |

### AI Response Expected Shape

The AI should return a JSON object with at least:
```json
{
  "winner": "left" | "right" | "draw",
  "reasoning": "string",
  "scores": { "left": number, "right": number }
}
```

This gets stored as-is into `matches.ai_result` (jsonb).

### Env Vars (from packages/config)

- `AI_PROVIDER`: `'openai' | 'anthropic' | 'mock'` (default: `'openai'`)
- `AI_API_KEY`: string (dev) or `AI_API_KEY_FILE`: string (prod, file path to read)
- `AI_MODEL`: not yet in config — hardcode `'gpt-4o-mini'` as default, make configurable later
- `AI_TIMEOUT_MS`: not yet in config — hardcode `30_000` as default

### Test Command

```bash
cd apps/worker && node --import tsx --test src/**/*.test.ts
```

### Typecheck Command

```bash
cd /path/to/monorepo && npx tsc --noEmit -p apps/worker/tsconfig.json
```

---

### Task 1: Create prompt builder + response validator

**Files:**
- Create: `apps/worker/src/ai/prompt-builder.ts`
- Create: `apps/worker/src/ai/prompt-builder.test.ts`

**Implementation:**

1. **`buildEvaluationPrompt(input: AiEvaluationInput)`** — returns `{ system: string; user: string }`:
   - System prompt: instructions for the AI to evaluate a character match, return JSON with `winner`, `reasoning`, `scores`
   - User prompt: serializes match title, description, left/right character data
   - Throws on invalid input (empty matchId, missing characters) — this maps to `invalid_prompt`

2. **`parseEvaluationResponse(raw: string)`** — returns `{ ok: true; result } | { ok: false; message: string }`:
   - JSON.parse the raw string
   - Validate that `winner` is `'left' | 'right' | 'draw'`
   - Validate that `reasoning` is a non-empty string
   - Validate that `scores` has `left` and `right` as numbers
   - On parse/validation failure, return `{ ok: false }` (maps to `invalid_output`)

**Tests (5 tests):**
1. `buildEvaluationPrompt includes character names and stats`
2. `buildEvaluationPrompt handles null description`
3. `parseEvaluationResponse parses valid response`
4. `parseEvaluationResponse rejects missing winner field`
5. `parseEvaluationResponse rejects invalid JSON`

---

### Task 2: Create HttpAiProvider adapter

**Files:**
- Create: `apps/worker/src/ai/http-ai-provider.ts`
- Create: `apps/worker/src/ai/http-ai-provider.test.ts`

**Dependencies:**
- `pnpm add openai` in `apps/worker`

**Implementation:**

`HttpAiProvider` implements `AiProviderAdapter`:

```typescript
type HttpAiProviderConfig = {
  apiKey: string;
  model: string;
  timeoutMs: number;
  baseURL?: string;  // For Anthropic or custom endpoints
};
```

1. Constructor accepts config + creates OpenAI client instance
2. `evaluate(input)`:
   - Build prompt via `buildEvaluationPrompt(input)` (catch errors -> `invalid_prompt`)
   - Call `client.chat.completions.create()` with:
     - `model: config.model`
     - `messages: [{ role: 'system', content: system }, { role: 'user', content: user }]`
     - `response_format: { type: 'json_object' }`
     - `signal: AbortSignal.timeout(config.timeoutMs)`
   - Parse response content via `parseEvaluationResponse()`
   - Map errors to failure codes:
     - `APIError` with status 429 -> `provider_rate_limited`
     - `APIError` with status 4xx -> `provider_4xx_non_retryable`
     - `APITimeoutError` / `AbortError` -> `provider_timeout`
     - `APIConnectionError` -> `network_error`
     - Parse failure -> `invalid_output`

**Tests (6 tests):**

Use a fake/mock OpenAI client (inject via constructor or dependency):

1. `evaluate returns ok with parsed result on success`
2. `evaluate returns provider_timeout on timeout error`
3. `evaluate returns provider_rate_limited on 429`
4. `evaluate returns provider_4xx_non_retryable on 400`
5. `evaluate returns network_error on connection failure`
6. `evaluate returns invalid_output on unparseable response`

**Testing approach:** Create a minimal `FakeOpenAiClient` that stubs `chat.completions.create()`. The `HttpAiProvider` constructor should accept the client as a dependency for testability:

```typescript
export class HttpAiProvider implements AiProviderAdapter {
  constructor(
    private readonly client: { chat: { completions: { create(opts: unknown): Promise<unknown> } } },
    private readonly config: { model: string; timeoutMs: number }
  ) {}
}
```

---

### Task 3: Create provider factory + wire into main.ts

**Files:**
- Create: `apps/worker/src/ai/create-ai-provider.ts`
- Modify: `apps/worker/src/main.ts`

**Implementation:**

1. **Factory function:**
   ```typescript
   import type { AiProviderAdapter } from './ai-provider-adapter.ts';
   import { MockAiProvider } from './ai-provider-adapter.ts';
   import { HttpAiProvider } from './http-ai-provider.ts';
   import OpenAI from 'openai';

   export function createAiProvider(config: {
     provider: 'openai' | 'anthropic' | 'mock';
     apiKey: string;
     model?: string;
     timeoutMs?: number;
   }): AiProviderAdapter {
     if (config.provider === 'mock') {
       return new MockAiProvider();
     }

     const client = new OpenAI({
       apiKey: config.apiKey,
       ...(config.provider === 'anthropic' ? { baseURL: 'https://api.anthropic.com/v1' } : {})
     });

     return new HttpAiProvider(client, {
       model: config.model ?? 'gpt-4o-mini',
       timeoutMs: config.timeoutMs ?? 30_000
     });
   }
   ```

2. **main.ts changes:**
   - Add import for `createAiProvider`
   - In `createMatchEvalDeps`, replace `new MockAiProvider()` with `createAiProvider({ provider: env.AI_PROVIDER, apiKey: env.AI_API_KEY, ... })`
   - Note: dev profile uses `AI_API_KEY` directly; prod uses `AI_API_KEY_FILE` (file read handled by config package)

3. **Update comment** to reflect only `channel.dispatch()` remains as stub.

**No new tests needed** for the factory — it's pure wiring. The factory is trivial enough to verify via typecheck.

---

### Verification:
- [x] All existing worker tests pass (`pnpm --filter @duel-feed/worker test`, 108/108 pass on 2026-03-10)
- [x] New prompt builder tests pass (covered in worker suite)
- [x] New HTTP AI provider tests pass (covered in worker suite)
- [x] Typecheck clean (`pnpm --filter @duel-feed/worker typecheck`)
- [x] `main.ts` uses real `createAiProvider()` based on `AI_PROVIDER` env var (`apps/worker/src/main.ts`)
- [x] `MockAiProvider` still used when `AI_PROVIDER=mock` (dev/test mode; covered by `createAiProvider` tests)
- [x] AI provider wiring is no longer stubbed; downstream remaining stub is email transport inside channel delivery (`createChannelProvider` path)
