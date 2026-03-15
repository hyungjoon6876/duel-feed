import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getWorkerBootstrapMeta, resolveAiApiKey, validateQueuePayload, validateWorkerRuntimeConfig } from './main.js';

test('match-evaluation rejects unsupported jobVersion', () => {
  const result = validateQueuePayload('match-evaluation', { jobVersion: 2 });
  assert.deepEqual(result, {
    ok: false,
    failureCode: 'invalid_payload_version',
    reason: 'unsupported_job_version'
  });
});

test('report-triage accepts valid payload', () => {
  const payload = {
    jobVersion: 1,
    reportId: 'e2d73927-bf3b-4c6e-8910-5c7e6839ccbb',
    targetType: 'comment',
    reportType: 'spam',
    createdAt: '2026-03-01T00:00:00.000Z',
    traceId: '41132fb7-f17a-4f08-a90b-001f69c2e4ec'
  };
  const result = validateQueuePayload('report-triage', payload);

  assert.deepEqual(result, { ok: true, payload });
});

test('bootstrap meta exposes queue option summary without side effects', () => {
  const meta = getWorkerBootstrapMeta({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://duel:pass@127.0.0.1:5432/duel',
    REDIS_URL: 'redis://127.0.0.1:6379',
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CALLBACK_URL: 'https://duel-api.dev/api/v1/auth/google/callback',
    QUEUE_PREFIX: 'duel',
    QUEUE_ENV_SUFFIX: 'dev',
    QUEUE_CONCURRENCY: '5',
    JWT_ACCESS_SECRET: 'very_long_access_secret_for_worker_bootstrap_test',
    JWT_REFRESH_SECRET: 'very_long_refresh_secret_for_worker_bootstrap_test',
    CURSOR_SIGNING_SECRET: 'very_long_cursor_secret_for_worker_bootstrap_test',
    AI_API_KEY: 'test-ai-key'
  });

  assert.equal(meta.queuePrefix, 'duel:dev');
  assert.equal(meta.queueOptions.matchEvaluation.attempts, 5);
  assert.equal(meta.queueOptions.reportTriage.backoff.delayMs, 2000);
});

test('production runtime forbids mock AI provider', () => {
  assert.throws(
    () =>
      validateWorkerRuntimeConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://duel:pass@127.0.0.1:5432/duel',
        REDIS_URL: 'redis://127.0.0.1:6379',
        GOOGLE_CLIENT_ID: 'test-client-id',
        GOOGLE_CALLBACK_URL: 'https://duel-api.dev/api/v1/auth/google/callback',
        QUEUE_PREFIX: 'duel',
        QUEUE_ENV_SUFFIX: 'prod',
        QUEUE_CONCURRENCY: '5',
        JWT_ACCESS_SECRET: 'very_long_access_secret_for_worker_bootstrap_test',
        JWT_REFRESH_SECRET: 'very_long_refresh_secret_for_worker_bootstrap_test',
        CURSOR_SIGNING_SECRET: 'very_long_cursor_secret_for_worker_bootstrap_test',
        AI_API_KEY: 'test-ai-key',
        AI_PROVIDER: 'mock'
      }),
    /mock_ai_provider_forbidden_in_production/
  );
});

test('runtime requires AI_API_KEY when provider is not mock', () => {
  assert.throws(
    () =>
      validateWorkerRuntimeConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://duel:pass@127.0.0.1:5432/duel',
        REDIS_URL: 'redis://127.0.0.1:6379',
        GOOGLE_CLIENT_ID: 'test-client-id',
        GOOGLE_CALLBACK_URL: 'https://duel-api.dev/api/v1/auth/google/callback',
        QUEUE_PREFIX: 'duel',
        QUEUE_ENV_SUFFIX: 'dev',
        QUEUE_CONCURRENCY: '5',
        JWT_ACCESS_SECRET: 'very_long_access_secret_for_worker_bootstrap_test',
        JWT_REFRESH_SECRET: 'very_long_refresh_secret_for_worker_bootstrap_test',
        CURSOR_SIGNING_SECRET: 'very_long_cursor_secret_for_worker_bootstrap_test',
        AI_PROVIDER: 'openai'
      }),
    /ai_api_key_required_for_provider/
  );
});

test('resolveAiApiKey uses inline key outside production', () => {
  assert.equal(
    resolveAiApiKey({
      NODE_ENV: 'test',
      AI_API_KEY: ' inline-test-key '
    }),
    'inline-test-key'
  );
});

test('resolveAiApiKey reads AI_API_KEY_FILE in production', () => {
  const secretDir = mkdtempSync(join(tmpdir(), 'duel-feed-worker-ai-key-'));
  const secretPath = join(secretDir, 'ai_api_key');
  writeFileSync(secretPath, 'file-secret-key\n', 'utf8');

  assert.equal(
    resolveAiApiKey({
      NODE_ENV: 'production',
      AI_API_KEY_FILE: secretPath
    }),
    'file-secret-key'
  );
});

test('production runtime accepts readable AI_API_KEY_FILE for anthropic provider', () => {
  const secretDir = mkdtempSync(join(tmpdir(), 'duel-feed-worker-anthropic-key-'));
  const secretPath = join(secretDir, 'ai_api_key');
  writeFileSync(secretPath, 'anthropic-secret\n', 'utf8');

  assert.doesNotThrow(() =>
    validateWorkerRuntimeConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://duel:pass@127.0.0.1:5432/duel',
      REDIS_URL: 'redis://127.0.0.1:6379',
      GOOGLE_CLIENT_ID: 'test-client-id',
      GOOGLE_CALLBACK_URL: 'https://duel-api.example.com/api/v1/auth/google/callback',
      QUEUE_PREFIX: 'duel',
      QUEUE_ENV_SUFFIX: 'prod',
      QUEUE_CONCURRENCY: '5',
      JWT_ACCESS_SECRET_FILE: '/run/secrets/jwt_access_secret',
      JWT_REFRESH_SECRET_FILE: '/run/secrets/jwt_refresh_secret',
      CURSOR_SIGNING_SECRET_FILE: '/run/secrets/cursor_signing_secret',
      INTERNAL_JWT_SECRET_FILE: '/run/secrets/internal_jwt_secret',
      GOOGLE_CLIENT_SECRET_FILE: '/run/secrets/google_client_secret',
      CF_TUNNEL_TOKEN_FILE: '/run/secrets/cf_tunnel_token',
      APP_BASE_URL: 'https://duel.example.com',
      API_BASE_URL: 'https://duel-api.example.com',
      AI_PROVIDER: 'anthropic',
      AI_API_KEY_FILE: secretPath
    })
  );
});
