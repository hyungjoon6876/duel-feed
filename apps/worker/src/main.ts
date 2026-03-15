import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseEnv } from '@duel-feed/config';
import { validateQueuePayload as validateQueuePayloadResult, type QueueName } from './queue-validation.ts';
import { buildQueueOptions } from './queue-options.ts';
import { createWorkers, type WorkerSet } from './worker-bootstrap.ts';
import { Redis } from 'ioredis';
import { createAiProvider } from './ai/ai-provider-adapter.ts';
import { RedisDistributedLock } from './adapters/redis-lock.ts';
import { createRedisCommandExecutor } from './adapters/ioredis-bridge.ts';
import { SqlMatchStateAdapter } from './adapters/match-state-sql.ts';
import { PgSqlExecutor, createPgPool } from './adapters/pg-executor.ts';
import { createTriageSqlAdapters } from './adapters/report-triage-sql.ts';
import { SqlNotificationEventAdapter } from './adapters/notification-event-sql.ts';
import { SqlOperationProgressAdapter } from './adapters/operation-progress-sql.ts';
import { createChannelProvider } from './adapters/channel-provider.ts';
import type { SqlExecutor } from './adapters/sql-executor.ts';
import type { ConnectionOptions } from 'bullmq';
import type { HandlerDeps as MatchEvalDeps } from './handlers/match-evaluation-handler.ts';
import type { NotificationHandlerDeps } from './handlers/notification-delivery-handler.ts';


export function validateQueuePayload(queue: QueueName, payload: unknown) {
  const result = validateQueuePayloadResult(queue, payload);
  if (!result.ok) {
    return result;
  }

  return {
    ok: true,
    payload: result.payload
  } as const;
}

function validateAiApiKeyConfig(envInput: NodeJS.ProcessEnv, profile: 'prod' | 'dev', provider: string): void {
  const apiKeyRef = profile === 'prod' ? envInput.AI_API_KEY_FILE : envInput.AI_API_KEY;
  if (provider !== 'mock' && (!apiKeyRef || apiKeyRef.trim().length === 0)) {
    throw new Error('ai_api_key_required_for_provider');
  }

  if (profile !== 'prod' || provider === 'mock') {
    return;
  }

  const filePath = envInput.AI_API_KEY_FILE?.trim();
  if (!filePath) {
    throw new Error('ai_api_key_required_for_provider');
  }

  let fileValue: string;
  try {
    fileValue = readFileSync(filePath, 'utf8').trim();
  } catch {
    throw new Error('ai_api_key_file_unreadable');
  }

  if (fileValue.length === 0) {
    throw new Error('ai_api_key_file_empty');
  }
}

export function validateWorkerRuntimeConfig(envInput: NodeJS.ProcessEnv = process.env): void {
  const profile = envInput.NODE_ENV === 'production' ? 'prod' : 'dev';
  const provider = envInput.AI_PROVIDER ?? 'openai';

  if (profile === 'prod' && provider === 'mock') {
    throw new Error('mock_ai_provider_forbidden_in_production');
  }

  validateAiApiKeyConfig(envInput, profile, provider);
  parseEnv(profile, envInput);
}

export function getWorkerBootstrapMeta(envInput: NodeJS.ProcessEnv = process.env) {
  validateWorkerRuntimeConfig(envInput);
  const profile = envInput.NODE_ENV === 'production' ? 'prod' : 'dev';
  const env = parseEnv(profile, envInput);
  const queueOptions = buildQueueOptions(env);

  return {
    level: 'info',
    service: 'worker',
    msg: 'worker bootstrap ready',
    queuePrefix: `${env.QUEUE_PREFIX}:${env.QUEUE_ENV_SUFFIX}`,
    queueConcurrency: env.QUEUE_CONCURRENCY,
    queueOptions,
    supportedJobVersions: [1]
  } as const;
}

export function bootstrapWorkerLog(envInput: NodeJS.ProcessEnv = process.env) {
  console.log(JSON.stringify(getWorkerBootstrapMeta(envInput)));
}

export function resolveAiApiKey(envInput: NodeJS.ProcessEnv = process.env): string | undefined {
  const profile = envInput.NODE_ENV === 'production' ? 'prod' : 'dev';

  if (profile === 'prod') {
    const filePath = envInput.AI_API_KEY_FILE?.trim();
    if (!filePath) {
      return undefined;
    }

    const fileValue = readFileSync(filePath, 'utf8').trim();
    return fileValue.length > 0 ? fileValue : undefined;
  }

  const inlineValue = envInput['AI_API_KEY']?.trim();
  return inlineValue && inlineValue.length > 0 ? inlineValue : undefined;
}

type RedisBaseOptions = {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db: number;
  tls?: {};
};

type ChannelProviderEnv = {
  EMAIL_WEBHOOK_URL?: string;
  EMAIL_WEBHOOK_AUTH_TOKEN?: string;
  EMAIL_WEBHOOK_TIMEOUT_MS?: string | number;
  WEBHOOK_TIMEOUT_MS?: string | number;
};

function parseRedisBaseOptions(redisUrlInput: string): RedisBaseOptions {
  const redisUrl = new URL(redisUrlInput);
  const tls = redisUrl.protocol === 'rediss:' ? {} : undefined;

  return {
    host: redisUrl.hostname,
    port: Number(redisUrl.port) || 6379,
    username: redisUrl.username || undefined,
    password: redisUrl.password || undefined,
    db: redisUrl.pathname ? Number(redisUrl.pathname.slice(1)) || 0 : 0,
    ...(tls ? { tls } : {})
  };
}

export function buildRedisConnectionOptions(redisUrlInput: string): ConnectionOptions {
  return {
    ...parseRedisBaseOptions(redisUrlInput),
    maxRetriesPerRequest: null
  };
}

export function buildLockRedisOptions(redisUrlInput: string): RedisBaseOptions & { lazyConnect: true } {
  return {
    ...parseRedisBaseOptions(redisUrlInput),
    lazyConnect: true
  };
}

export function redactUrlForLog(urlInput: string): string {
  const url = new URL(urlInput);
  if (url.username || url.password) {
    url.username = '<redacted>';
    url.password = '<redacted>';
  }
  return url.toString();
}

// --- Adapters ---

function createMatchEvalDeps(
  provider: 'openai' | 'anthropic' | 'mock',
  lock: MatchEvalDeps['lock'],
  matchState: MatchEvalDeps['matchState'],
  db: SqlExecutor,
  envInput: NodeJS.ProcessEnv = process.env
): MatchEvalDeps {
  const ai = createAiProvider(provider, {
    apiKey: resolveAiApiKey(envInput),
    allowMock: provider === 'mock'
  });
  return {
    ai,
    matchState,
    lock,
    operations: new SqlOperationProgressAdapter(db)
  };
}

const DEFAULT_NOTIFICATION_MAX_ATTEMPTS_BY_CHANNEL: Required<NonNullable<NotificationHandlerDeps['maxAttemptsByChannel']>> = {
  in_app: 1,
  email: 5,
  webhook: 8
};

function resolvePositiveInteger(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && (value as number) > 0 ? (value as number) : fallback;
}

export function buildNotificationMaxAttemptsByChannel(env: {
  NOTIFICATION_MAX_ATTEMPTS_IN_APP?: number;
  NOTIFICATION_MAX_ATTEMPTS_EMAIL?: number;
  NOTIFICATION_MAX_ATTEMPTS_WEBHOOK?: number;
}): NotificationHandlerDeps['maxAttemptsByChannel'] {
  return {
    in_app: resolvePositiveInteger(
      env.NOTIFICATION_MAX_ATTEMPTS_IN_APP,
      DEFAULT_NOTIFICATION_MAX_ATTEMPTS_BY_CHANNEL.in_app
    ),
    email: resolvePositiveInteger(
      env.NOTIFICATION_MAX_ATTEMPTS_EMAIL,
      DEFAULT_NOTIFICATION_MAX_ATTEMPTS_BY_CHANNEL.email
    ),
    webhook: resolvePositiveInteger(
      env.NOTIFICATION_MAX_ATTEMPTS_WEBHOOK,
      DEFAULT_NOTIFICATION_MAX_ATTEMPTS_BY_CHANNEL.webhook
    )
  };
}

function normalizeOptionalPositiveInteger(value: string | number | undefined): number | undefined {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : undefined;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function buildChannelProviderOptions(env: ChannelProviderEnv) {
  return {
    emailWebhookUrl: env.EMAIL_WEBHOOK_URL,
    emailWebhookAuthToken: env.EMAIL_WEBHOOK_AUTH_TOKEN,
    emailWebhookTimeoutMs: normalizeOptionalPositiveInteger(env.EMAIL_WEBHOOK_TIMEOUT_MS),
    webhookTimeoutMs: normalizeOptionalPositiveInteger(env.WEBHOOK_TIMEOUT_MS)
  };
}

export function createNotificationDeps(
  db: SqlExecutor,
  maxAttempts: number,
  maxAttemptsByChannel?: NotificationHandlerDeps['maxAttemptsByChannel'],
  channelEnv: ChannelProviderEnv = process.env
): NotificationHandlerDeps {
  return {
    events: new SqlNotificationEventAdapter(db),
    channel: createChannelProvider(undefined, buildChannelProviderOptions(channelEnv)),
    maxAttempts,
    maxAttemptsByChannel
  };
}

export function createGracefulShutdown(
  deps: {
    workers: Pick<WorkerSet, 'shutdown'>;
    lockRedis: { quit: () => Promise<unknown> };
    pgPool: { end: () => Promise<unknown> };
  },
  exit: (code: number) => never = process.exit
) {
  let inFlight: Promise<never> | null = null;

  return (signal: string) => {
    if (inFlight) {
      return inFlight;
    }

    inFlight = (async () => {
      console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'info', service: 'worker', msg: `received ${signal}` }));

      const results = await Promise.allSettled([
        deps.workers.shutdown(),
        deps.lockRedis.quit(),
        deps.pgPool.end()
      ]);

      const firstRejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (firstRejected) {
        const reason = firstRejected.reason instanceof Error ? firstRejected.reason.message : String(firstRejected.reason);
        console.error(JSON.stringify({
          ts: new Date().toISOString(),
          level: 'error',
          service: 'worker',
          msg: 'graceful shutdown failed',
          error: reason
        }));
        return exit(1);
      }

      return exit(0);
    })();

    return inFlight;
  };
}

// --- Entry point ---

async function startWorker() {
  validateWorkerRuntimeConfig(process.env);
  const profile = process.env.NODE_ENV === 'production' ? 'prod' as const : 'dev' as const;
  const env = parseEnv(profile);
  const queueOptions = buildQueueOptions(env);
  const prefix = `${env.QUEUE_PREFIX}:${env.QUEUE_ENV_SUFFIX}`;

  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    level: 'info',
    service: 'worker',
    msg: 'connecting to Redis and Postgres',
    redisUrl: redactUrlForLog(env.REDIS_URL),
    databaseUrl: redactUrlForLog(env.DATABASE_URL),
    prefix
  }));

  const connection = buildRedisConnectionOptions(env.REDIS_URL);

  // Dedicated ioredis client for distributed locks (separate from BullMQ connections)
  const lockRedis = new Redis(buildLockRedisOptions(env.REDIS_URL));
  await lockRedis.connect();
  const lock = new RedisDistributedLock(createRedisCommandExecutor(lockRedis));

  // Postgres connection for match state queries
  const pgPool = createPgPool(env.DATABASE_URL);
  const sqlExecutor = new PgSqlExecutor(pgPool);
  const matchState = new SqlMatchStateAdapter(sqlExecutor);

  const workers: WorkerSet = createWorkers({
    connection,
    prefix,
    queueEnv: queueOptions,
    matchEvalDeps: createMatchEvalDeps(env.AI_PROVIDER, lock, matchState, sqlExecutor, process.env),
    triageDeps: createTriageSqlAdapters(sqlExecutor),
    notificationDeps: createNotificationDeps(
      sqlExecutor,
      env.NOTIFICATION_MAX_ATTEMPTS,
      buildNotificationMaxAttemptsByChannel(env),
      env
    )
  });

  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    level: 'info',
    service: 'worker',
    msg: 'workers started',
    queues: ['match-evaluation', 'report-triage', 'notification-delivery'],
    prefix
  }));

  const onSignal = createGracefulShutdown({ workers, lockRedis, pgPool });

  process.on('SIGTERM', () => onSignal('SIGTERM'));
  process.on('SIGINT', () => onSignal('SIGINT'));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  startWorker().catch((err) => {
    console.error(JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      service: 'worker',
      msg: 'worker startup failed',
      error: err instanceof Error ? err.message : String(err)
    }));
    process.exit(1);
  });
}
