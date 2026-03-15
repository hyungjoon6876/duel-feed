import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEnv } from './index.js';

function expectThrows(fn: () => unknown, contains: string) {
  assert.throws(fn, (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes(contains);
  });
}

test('dev profile rejects placeholder secrets', () => {
  expectThrows(
    () =>
      parseEnv('dev', {
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://duel:pass@127.0.0.1:5432/duel',
        REDIS_URL: 'redis://127.0.0.1:6379',
        GOOGLE_CLIENT_ID: 'test-client-id',
        GOOGLE_CALLBACK_URL: 'https://duel-api.dev/api/v1/auth/google/callback',
        QUEUE_PREFIX: 'duel',
        QUEUE_ENV_SUFFIX: 'dev',
        QUEUE_CONCURRENCY: '5',
        JWT_ACCESS_SECRET: 'change_me_please_make_me_long_enough_123',
        JWT_REFRESH_SECRET: 'very_long_refresh_secret_for_tests_only',
        CURSOR_SIGNING_SECRET: 'very_long_cursor_signing_secret_for_tests',
        AI_API_KEY: 'ai-key'
      }),
    'must not use placeholder value'
  );
});

test('prod profile requires prod queue suffix', () => {
  expectThrows(
    () =>
      parseEnv('prod', {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://duel:pass@postgres:5432/duel',
        REDIS_URL: 'redis://redis:6379',
        GOOGLE_CLIENT_ID: 'test-client-id',
        GOOGLE_CALLBACK_URL: 'https://duel-api.example.com/api/v1/auth/google/callback',
        QUEUE_PREFIX: 'duel',
        QUEUE_ENV_SUFFIX: 'dev',
        AI_PROVIDER: 'openai',
        JWT_ACCESS_SECRET_FILE: '/run/secrets/jwt_access_secret',
        JWT_REFRESH_SECRET_FILE: '/run/secrets/jwt_refresh_secret',
        CURSOR_SIGNING_SECRET_FILE: '/run/secrets/cursor_signing_secret',
        AI_API_KEY_FILE: '/run/secrets/ai_api_key',
        INTERNAL_JWT_SECRET_FILE: '/run/secrets/internal_jwt_secret',
        GOOGLE_CLIENT_SECRET_FILE: '/run/secrets/google_client_secret',
        CF_TUNNEL_TOKEN_FILE: '/run/secrets/cf_tunnel_token',
        APP_BASE_URL: 'https://duel.example.com',
        API_BASE_URL: 'https://duel-api.example.com'
      }),
    'QUEUE_ENV_SUFFIX must be prod'
  );
});

test('prod profile rejects AI_PROVIDER=mock and DEV_NAS_*', () => {
  expectThrows(
    () =>
      parseEnv('prod', {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://duel:pass@postgres:5432/duel',
        REDIS_URL: 'redis://redis:6379',
        GOOGLE_CLIENT_ID: 'test-client-id',
        GOOGLE_CALLBACK_URL: 'https://duel-api.example.com/api/v1/auth/google/callback',
        QUEUE_PREFIX: 'duel',
        QUEUE_ENV_SUFFIX: 'prod',
        AI_PROVIDER: 'mock',
        JWT_ACCESS_SECRET_FILE: '/run/secrets/jwt_access_secret',
        JWT_REFRESH_SECRET_FILE: '/run/secrets/jwt_refresh_secret',
        CURSOR_SIGNING_SECRET_FILE: '/run/secrets/cursor_signing_secret',
        AI_API_KEY_FILE: '/run/secrets/ai_api_key',
        INTERNAL_JWT_SECRET_FILE: '/run/secrets/internal_jwt_secret',
        GOOGLE_CLIENT_SECRET_FILE: '/run/secrets/google_client_secret',
        CF_TUNNEL_TOKEN_FILE: '/run/secrets/cf_tunnel_token',
        APP_BASE_URL: 'https://duel.example.com',
        API_BASE_URL: 'https://duel-api.example.com',
        DEV_NAS_DB_HOST: '192.168.0.20'
      }),
    'AI_PROVIDER=mock is not allowed in production'
  );
});

test('prod profile accepts valid required values', () => {
  const parsed = parseEnv('prod', {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://duel:pass@postgres:5432/duel',
    REDIS_URL: 'redis://redis:6379',
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CALLBACK_URL: 'https://duel-api.example.com/api/v1/auth/google/callback',
    QUEUE_PREFIX: 'duel',
    QUEUE_ENV_SUFFIX: 'prod',
    AI_PROVIDER: 'openai',
    JWT_ACCESS_SECRET_FILE: '/run/secrets/jwt_access_secret',
    JWT_REFRESH_SECRET_FILE: '/run/secrets/jwt_refresh_secret',
    CURSOR_SIGNING_SECRET_FILE: '/run/secrets/cursor_signing_secret',
    AI_API_KEY_FILE: '/run/secrets/ai_api_key',
    INTERNAL_JWT_SECRET_FILE: '/run/secrets/internal_jwt_secret',
    GOOGLE_CLIENT_SECRET_FILE: '/run/secrets/google_client_secret',
    CF_TUNNEL_TOKEN_FILE: '/run/secrets/cf_tunnel_token',
    APP_BASE_URL: 'https://duel.example.com',
    API_BASE_URL: 'https://duel-api.example.com'
  });

  assert.equal(parsed.NODE_ENV, 'production');
  assert.equal(parsed.QUEUE_ENV_SUFFIX, 'prod');
  assert.equal(parsed.QUEUE_MATCH_EVAL_ATTEMPTS, 5);
  assert.equal(parsed.QUEUE_TRIAGE_ATTEMPTS, 6);
  assert.equal(parsed.NOTIFICATION_MAX_ATTEMPTS, 8);
  assert.equal(parsed.NOTIFICATION_MAX_ATTEMPTS_EMAIL, undefined);
  assert.equal(parsed.EMAIL_WEBHOOK_URL, undefined);
});


test('prod profile accepts optional email webhook settings', () => {
  const parsed = parseEnv('prod', {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://duel:pass@postgres:5432/duel',
    REDIS_URL: 'redis://redis:6379',
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CALLBACK_URL: 'https://duel-api.example.com/api/v1/auth/google/callback',
    QUEUE_PREFIX: 'duel',
    QUEUE_ENV_SUFFIX: 'prod',
    AI_PROVIDER: 'openai',
    EMAIL_WEBHOOK_URL: 'https://mailer.internal/hooks/send',
    EMAIL_WEBHOOK_AUTH_TOKEN: 'worker-email-token',
    EMAIL_WEBHOOK_TIMEOUT_MS: '4500',
    JWT_ACCESS_SECRET_FILE: '/run/secrets/jwt_access_secret',
    JWT_REFRESH_SECRET_FILE: '/run/secrets/jwt_refresh_secret',
    CURSOR_SIGNING_SECRET_FILE: '/run/secrets/cursor_signing_secret',
    AI_API_KEY_FILE: '/run/secrets/ai_api_key',
    INTERNAL_JWT_SECRET_FILE: '/run/secrets/internal_jwt_secret',
    GOOGLE_CLIENT_SECRET_FILE: '/run/secrets/google_client_secret',
    CF_TUNNEL_TOKEN_FILE: '/run/secrets/cf_tunnel_token',
    APP_BASE_URL: 'https://duel.example.com',
    API_BASE_URL: 'https://duel-api.example.com'
  });

  assert.equal(parsed.EMAIL_WEBHOOK_URL, 'https://mailer.internal/hooks/send');
  assert.equal(parsed.EMAIL_WEBHOOK_AUTH_TOKEN, 'worker-email-token');
  assert.equal(parsed.EMAIL_WEBHOOK_TIMEOUT_MS, 4500);
});

test('prod profile accepts per-channel notification attempt overrides', () => {
  const parsed = parseEnv('prod', {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://duel:pass@postgres:5432/duel',
    REDIS_URL: 'redis://redis:6379',
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CALLBACK_URL: 'https://duel-api.example.com/api/v1/auth/google/callback',
    QUEUE_PREFIX: 'duel',
    QUEUE_ENV_SUFFIX: 'prod',
    AI_PROVIDER: 'openai',
    NOTIFICATION_MAX_ATTEMPTS_IN_APP: '4',
    NOTIFICATION_MAX_ATTEMPTS_EMAIL: '6',
    NOTIFICATION_MAX_ATTEMPTS_WEBHOOK: '3',
    JWT_ACCESS_SECRET_FILE: '/run/secrets/jwt_access_secret',
    JWT_REFRESH_SECRET_FILE: '/run/secrets/jwt_refresh_secret',
    CURSOR_SIGNING_SECRET_FILE: '/run/secrets/cursor_signing_secret',
    AI_API_KEY_FILE: '/run/secrets/ai_api_key',
    INTERNAL_JWT_SECRET_FILE: '/run/secrets/internal_jwt_secret',
    GOOGLE_CLIENT_SECRET_FILE: '/run/secrets/google_client_secret',
    CF_TUNNEL_TOKEN_FILE: '/run/secrets/cf_tunnel_token',
    APP_BASE_URL: 'https://duel.example.com',
    API_BASE_URL: 'https://duel-api.example.com'
  });

  assert.equal(parsed.NOTIFICATION_MAX_ATTEMPTS_IN_APP, 4);
  assert.equal(parsed.NOTIFICATION_MAX_ATTEMPTS_EMAIL, 6);
  assert.equal(parsed.NOTIFICATION_MAX_ATTEMPTS_WEBHOOK, 3);
});

test('prod profile rejects out-of-range queue settings', () => {
  expectThrows(
    () =>
      parseEnv('prod', {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://duel:pass@postgres:5432/duel',
        REDIS_URL: 'redis://redis:6379',
        GOOGLE_CLIENT_ID: 'test-client-id',
        GOOGLE_CALLBACK_URL: 'https://duel-api.example.com/api/v1/auth/google/callback',
        QUEUE_PREFIX: 'duel',
        QUEUE_ENV_SUFFIX: 'prod',
        QUEUE_MATCH_EVAL_ATTEMPTS: '9',
        AI_PROVIDER: 'openai',
        JWT_ACCESS_SECRET_FILE: '/run/secrets/jwt_access_secret',
        JWT_REFRESH_SECRET_FILE: '/run/secrets/jwt_refresh_secret',
        CURSOR_SIGNING_SECRET_FILE: '/run/secrets/cursor_signing_secret',
        AI_API_KEY_FILE: '/run/secrets/ai_api_key',
        INTERNAL_JWT_SECRET_FILE: '/run/secrets/internal_jwt_secret',
        GOOGLE_CLIENT_SECRET_FILE: '/run/secrets/google_client_secret',
        CF_TUNNEL_TOKEN_FILE: '/run/secrets/cf_tunnel_token',
        APP_BASE_URL: 'https://duel.example.com',
        API_BASE_URL: 'https://duel-api.example.com'
      }),
    'Number must be less than or equal to 8'
  );
});


test('prod profile rejects invalid email webhook timeout', () => {
  expectThrows(
    () =>
      parseEnv('prod', {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://duel:pass@postgres:5432/duel',
        REDIS_URL: 'redis://redis:6379',
        GOOGLE_CLIENT_ID: 'test-client-id',
        GOOGLE_CALLBACK_URL: 'https://duel-api.example.com/api/v1/auth/google/callback',
        QUEUE_PREFIX: 'duel',
        QUEUE_ENV_SUFFIX: 'prod',
        AI_PROVIDER: 'openai',
        EMAIL_WEBHOOK_TIMEOUT_MS: '50',
        JWT_ACCESS_SECRET_FILE: '/run/secrets/jwt_access_secret',
        JWT_REFRESH_SECRET_FILE: '/run/secrets/jwt_refresh_secret',
        CURSOR_SIGNING_SECRET_FILE: '/run/secrets/cursor_signing_secret',
        AI_API_KEY_FILE: '/run/secrets/ai_api_key',
        INTERNAL_JWT_SECRET_FILE: '/run/secrets/internal_jwt_secret',
        GOOGLE_CLIENT_SECRET_FILE: '/run/secrets/google_client_secret',
        CF_TUNNEL_TOKEN_FILE: '/run/secrets/cf_tunnel_token',
        APP_BASE_URL: 'https://duel.example.com',
        API_BASE_URL: 'https://duel-api.example.com'
      }),
    'Number must be greater than or equal to 100'
  );
});
