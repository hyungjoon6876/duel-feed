import { z } from 'zod';

export const API_CONTRACT = {
  MAX_REQUEST_BODY_BYTES: 262_144,
  DEFAULT_LIST_LIMIT: 20,
  MAX_LIST_LIMIT: 100,
  CURSOR_TTL_HOURS: 24,
  IDEMPOTENCY_TTL_HOURS: 24,
  REASON_MIN_LEN: 10,
  REASON_MAX_LEN: 1000,
  ADMIN_NOTE_MAX_LEN: 5000,
  EVIDENCE_URL_MAX_COUNT: 10
} as const;

const queueEnvSuffix = z.enum(['dev', 'stg', 'prod']);

const commonSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_TIMEZONE: z.string().default('Asia/Seoul'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().url().startsWith('redis://'),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CALLBACK_URL: z.string().url(),
  GOOGLE_JWKS_URL: z.string().url().optional(),
  QUEUE_PREFIX: z.string().min(1),
  QUEUE_ENV_SUFFIX: queueEnvSuffix,
  QUEUE_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(5),
  QUEUE_JOB_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(120_000).default(45_000),
  QUEUE_MATCH_EVAL_ATTEMPTS: z.coerce.number().int().min(3).max(8).default(5),
  QUEUE_TRIAGE_ATTEMPTS: z.coerce.number().int().min(3).max(10).default(6),
  QUEUE_TRIAGE_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(4),
  NOTIFICATION_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(12).default(8),
  NOTIFICATION_MAX_ATTEMPTS_IN_APP: z.coerce.number().int().min(1).max(12).optional(),
  NOTIFICATION_MAX_ATTEMPTS_EMAIL: z.coerce.number().int().min(1).max(12).optional(),
  NOTIFICATION_MAX_ATTEMPTS_WEBHOOK: z.coerce.number().int().min(1).max(12).optional(),
  NOTIFICATION_QUEUE_CONCURRENCY: z.coerce.number().int().min(1).max(30).default(10),
  EMAIL_WEBHOOK_URL: z.string().url().optional(),
  EMAIL_WEBHOOK_AUTH_TOKEN: z.string().min(1).optional(),
  EMAIL_WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).optional(),
  AI_PROVIDER: z.enum(['openai', 'anthropic', 'mock']).default('openai')
});

const devSchema = commonSchema.extend({
  NODE_ENV: z.enum(['development', 'test']).default('development'),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  CURSOR_SIGNING_SECRET: z.string().min(32),
  AI_API_KEY: z.string().min(1),
  CF_TUNNEL_TOKEN: z.string().optional(),
  CF_TUNNEL_TOKEN_FILE: z.string().optional()
}).superRefine((data, ctx) => {
  if (data.CF_TUNNEL_TOKEN || data.CF_TUNNEL_TOKEN_FILE) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'CF_TUNNEL_TOKEN(_FILE) must not be set in dev profile',
      path: ['CF_TUNNEL_TOKEN']
    });
  }

  const secretKeys: Array<keyof typeof data> = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'CURSOR_SIGNING_SECRET'];
  for (const key of secretKeys) {
    if (typeof data[key] === 'string' && data[key].toLowerCase().includes('change_me')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${String(key)} must not use placeholder value`,
        path: [key]
      });
    }
  }
});

const prodSchema = commonSchema.extend({
  NODE_ENV: z.literal('production'),
  JWT_ACCESS_SECRET_FILE: z.string().min(1),
  JWT_REFRESH_SECRET_FILE: z.string().min(1),
  CURSOR_SIGNING_SECRET_FILE: z.string().min(1),
  AI_API_KEY_FILE: z.string().min(1),
  INTERNAL_JWT_SECRET_FILE: z.string().min(1),
  GOOGLE_CLIENT_SECRET_FILE: z.string().min(1),
  CF_TUNNEL_TOKEN_FILE: z.string().min(1),
  APP_BASE_URL: z.string().url().startsWith('https://'),
  API_BASE_URL: z.string().url().startsWith('https://'),
  DEV_NAS_DB_HOST: z.string().optional(),
  DEV_NAS_DB_PORT: z.string().optional(),
  DEV_NAS_REDIS_HOST: z.string().optional(),
  DEV_NAS_REDIS_PORT: z.string().optional()
}).superRefine((data, ctx) => {
  if (data.QUEUE_ENV_SUFFIX !== 'prod') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'QUEUE_ENV_SUFFIX must be prod when NODE_ENV=production',
      path: ['QUEUE_ENV_SUFFIX']
    });
  }

  if (data.AI_PROVIDER === 'mock') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'AI_PROVIDER=mock is not allowed in production',
      path: ['AI_PROVIDER']
    });
  }

  if (data.DEV_NAS_DB_HOST || data.DEV_NAS_DB_PORT || data.DEV_NAS_REDIS_HOST || data.DEV_NAS_REDIS_PORT) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'DEV_NAS_* variables are not allowed in production profile',
      path: ['DEV_NAS_DB_HOST']
    });
  }
});

export type RuntimeProfile = 'dev' | 'prod';

export function parseEnv(profile: RuntimeProfile, env: NodeJS.ProcessEnv = process.env) {
  if (profile === 'dev') return devSchema.parse(env);
  return prodSchema.parse(env);
}
