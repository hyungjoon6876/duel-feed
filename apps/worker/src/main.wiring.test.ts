import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildChannelProviderOptions, buildLockRedisOptions, buildNotificationMaxAttemptsByChannel, buildRedisConnectionOptions, createGracefulShutdown, createNotificationDeps, redactUrlForLog, resolveAiApiKey, validateWorkerRuntimeConfig } from './main.ts';

const mainSource = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'main.ts'), 'utf8');

test('worker main wiring does not reintroduce MockAiProvider stub', () => {
  assert.equal(mainSource.includes('MockAiProvider'), false);
  assert.match(mainSource, /createAiProvider\(provider, \{\s*\n\s*apiKey: resolveAiApiKey\(envInput\),\s*\n\s*allowMock: provider === 'mock'\s*\n\s*\}\)/);
});

test('worker main wiring keeps real SQL-backed adapters in bootstrap deps', () => {
  assert.match(mainSource, /operations:\s*new SqlOperationProgressAdapter\(db\)/);
  assert.match(mainSource, /triageDeps:\s*createTriageSqlAdapters\(sqlExecutor\)/);
  assert.match(mainSource, /events:\s*new SqlNotificationEventAdapter\(db\)/);
});

test('main exports AI key resolver for production secret-file wiring', () => {
  assert.equal(typeof resolveAiApiKey, 'function');
  assert.match(mainSource, /readFileSync\(filePath, 'utf8'\)\.trim\(\)/);
});

test('validateWorkerRuntimeConfig fails closed when production AI key file is unreadable', () => {
  assert.throws(
    () => validateWorkerRuntimeConfig({
      NODE_ENV: 'production',
      AI_PROVIDER: 'openai',
      AI_API_KEY_FILE: '/tmp/definitely-missing-duel-feed-key',
      DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/duel_feed',
      REDIS_URL: 'redis://localhost:6379/0',
      QUEUE_PREFIX: 'duel-feed',
      QUEUE_ENV_SUFFIX: 'test',
      INTERNAL_API_TOKEN: 'secret-token'
    }),
    /ai_api_key_file_unreadable/
  );
});

test('validateWorkerRuntimeConfig fails closed when production AI key file is empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'duel-feed-worker-'));
  const secretPath = join(dir, 'empty-api-key');
  writeFileSync(secretPath, '   \n');

  assert.throws(
    () => validateWorkerRuntimeConfig({
      NODE_ENV: 'production',
      AI_PROVIDER: 'openai',
      AI_API_KEY_FILE: secretPath,
      DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/duel_feed',
      REDIS_URL: 'redis://localhost:6379/0',
      QUEUE_PREFIX: 'duel-feed',
      QUEUE_ENV_SUFFIX: 'test',
      INTERNAL_API_TOKEN: 'secret-token'
    }),
    /ai_api_key_file_empty/
  );
});

test('worker notification deps use real channel provider factory with validated env options', () => {
  assert.match(mainSource, /channel:\s*createChannelProvider\(undefined, buildChannelProviderOptions\(channelEnv\)\)/);
});

test('createNotificationDeps wires a runtime channel provider with env-derived webhook options', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ input: string; init?: RequestInit }> = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ input: String(input), init });
    return {
      ok: true,
      status: 202,
      headers: { get: () => null },
      async text() {
        return '';
      }
    } as unknown as Response;
  }) as typeof fetch;

  try {
    const deps = createNotificationDeps(
      {
        async queryOne() {
          throw new Error('queryOne should not be called in notification deps wiring test');
        },
        async execute() {
          throw new Error('execute should not be called in notification deps wiring test');
        }
      },
      9,
      { in_app: 1, email: 4, webhook: 6 },
      {
        EMAIL_WEBHOOK_URL: 'https://mailer.internal/hooks/send',
        EMAIL_WEBHOOK_AUTH_TOKEN: 'worker-email-token',
        EMAIL_WEBHOOK_TIMEOUT_MS: '4500',
        WEBHOOK_TIMEOUT_MS: '3200'
      }
    );

    assert.equal(deps.maxAttempts, 9);
    assert.deepEqual(deps.maxAttemptsByChannel, { in_app: 1, email: 4, webhook: 6 });

    const result = await deps.channel.dispatch({
      channel: 'email',
      recipientUserId: 'user-123',
      eventType: 'notification.email',
      payload: { template: 'match_ready' }
    });

    assert.deepEqual(result, { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.input, 'https://mailer.internal/hooks/send');
    assert.equal(calls[0]?.init?.method, 'POST');
    assert.equal((calls[0]?.init?.headers as Record<string, string>)?.authorization, 'Bearer worker-email-token');
    assert.equal(typeof calls[0]?.init?.signal?.aborted, 'boolean');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('buildChannelProviderOptions normalizes string env timeouts into numeric provider options', () => {
  assert.deepEqual(
    buildChannelProviderOptions({
      EMAIL_WEBHOOK_URL: 'https://mailer.internal/hooks/send',
      EMAIL_WEBHOOK_AUTH_TOKEN: 'worker-email-token',
      EMAIL_WEBHOOK_TIMEOUT_MS: '4500',
      WEBHOOK_TIMEOUT_MS: '3200'
    }),
    {
      emailWebhookUrl: 'https://mailer.internal/hooks/send',
      emailWebhookAuthToken: 'worker-email-token',
      emailWebhookTimeoutMs: 4500,
      webhookTimeoutMs: 3200
    }
  );

  assert.deepEqual(
    buildChannelProviderOptions({
      EMAIL_WEBHOOK_TIMEOUT_MS: '0',
      WEBHOOK_TIMEOUT_MS: 'not-a-number'
    }),
    {
      emailWebhookUrl: undefined,
      emailWebhookAuthToken: undefined,
      emailWebhookTimeoutMs: undefined,
      webhookTimeoutMs: undefined
    }
  );

  assert.deepEqual(buildChannelProviderOptions({}), {
    emailWebhookUrl: undefined,
    emailWebhookAuthToken: undefined,
    emailWebhookTimeoutMs: undefined,
    webhookTimeoutMs: undefined
  });
});

test('buildRedisConnectionOptions preserves username/db and enables TLS for rediss URLs', () => {
  assert.deepEqual(
    buildRedisConnectionOptions('rediss://worker-user:topsecret@redis.example.com:6380/4'),
    {
      host: 'redis.example.com',
      port: 6380,
      username: 'worker-user',
      password: 'topsecret',
      db: 4,
      maxRetriesPerRequest: null,
      tls: {}
    }
  );

  assert.deepEqual(
    buildRedisConnectionOptions('redis://:password-only@localhost'),
    {
      host: 'localhost',
      port: 6379,
      username: undefined,
      password: 'password-only',
      db: 0,
      maxRetriesPerRequest: null
    }
  );
});

test('buildLockRedisOptions reuses ACL/db/tls parsing for distributed lock client', () => {
  assert.deepEqual(
    buildLockRedisOptions('rediss://worker-user:topsecret@redis.example.com:6380/4'),
    {
      host: 'redis.example.com',
      port: 6380,
      username: 'worker-user',
      password: 'topsecret',
      db: 4,
      lazyConnect: true,
      tls: {}
    }
  );

  assert.deepEqual(
    buildLockRedisOptions('redis://:password-only@localhost'),
    {
      host: 'localhost',
      port: 6379,
      username: undefined,
      password: 'password-only',
      db: 0,
      lazyConnect: true
    }
  );

  assert.match(mainSource, /new Redis\(buildLockRedisOptions\(env\.REDIS_URL\)\)/);
});

test('redactUrlForLog preserves endpoint context while stripping credentials', () => {
  assert.equal(
    redactUrlForLog('rediss://worker-user:topsecret@redis.example.com:6380/4'),
    'rediss://%3Credacted%3E:%3Credacted%3E@redis.example.com:6380/4'
  );

  assert.equal(
    redactUrlForLog('postgres://app-user:db-secret@postgres.internal:5432/duel_feed?sslmode=require'),
    'postgres://%3Credacted%3E:%3Credacted%3E@postgres.internal:5432/duel_feed?sslmode=require'
  );

  assert.equal(
    redactUrlForLog('redis://localhost:6379/0'),
    'redis://localhost:6379/0'
  );
});

test('buildNotificationMaxAttemptsByChannel maps configured per-channel limits and applies defaults', () => {
  const mapped = buildNotificationMaxAttemptsByChannel({
    NOTIFICATION_MAX_ATTEMPTS_IN_APP: 4,
    NOTIFICATION_MAX_ATTEMPTS_EMAIL: 6,
    NOTIFICATION_MAX_ATTEMPTS_WEBHOOK: 3
  });

  assert.deepEqual(mapped, { in_app: 4, email: 6, webhook: 3 });
  assert.deepEqual(buildNotificationMaxAttemptsByChannel({}), { in_app: 1, email: 5, webhook: 8 });
  assert.deepEqual(buildNotificationMaxAttemptsByChannel({ NOTIFICATION_MAX_ATTEMPTS_EMAIL: 7 }), { in_app: 1, email: 7, webhook: 8 });
  assert.deepEqual(
    buildNotificationMaxAttemptsByChannel({
      NOTIFICATION_MAX_ATTEMPTS_IN_APP: 0,
      NOTIFICATION_MAX_ATTEMPTS_EMAIL: -2,
      NOTIFICATION_MAX_ATTEMPTS_WEBHOOK: 1.5 as unknown as number
    }),
    { in_app: 1, email: 5, webhook: 8 }
  );
});

test('createGracefulShutdown is idempotent across repeated signals', async () => {
  let shutdownCalls = 0;
  let redisQuitCalls = 0;
  let pgEndCalls = 0;
  const exitCodes: number[] = [];

  const onSignal = createGracefulShutdown(
    {
      workers: {
        async shutdown() {
          shutdownCalls += 1;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      },
      lockRedis: {
        async quit() {
          redisQuitCalls += 1;
        }
      },
      pgPool: {
        async end() {
          pgEndCalls += 1;
        }
      }
    },
    ((code: number) => {
      exitCodes.push(code);
      throw new Error(`exit:${code}`);
    }) as never
  );

  const first = onSignal('SIGTERM').catch(error => error);
  const second = onSignal('SIGINT').catch(error => error);
  const [firstExit, secondExit] = await Promise.all([first, second]);

  assert.equal(firstExit, secondExit);
  assert.equal(shutdownCalls, 1);
  assert.equal(redisQuitCalls, 1);
  assert.equal(pgEndCalls, 1);
  assert.deepEqual(exitCodes, [0]);
});

test('createGracefulShutdown exits non-zero when worker shutdown fails', async () => {
  const exitCodes: number[] = [];

  const onSignal = createGracefulShutdown(
    {
      workers: {
        async shutdown() {
          throw new Error('close_failed');
        }
      },
      lockRedis: {
        async quit() {}
      },
      pgPool: {
        async end() {}
      }
    },
    ((code: number) => {
      exitCodes.push(code);
      throw new Error(`exit:${code}`);
    }) as never
  );

  const exitError = await onSignal('SIGTERM').catch(error => error as Error);

  assert.match(exitError.message, /exit:1/);
  assert.deepEqual(exitCodes, [1]);
});
