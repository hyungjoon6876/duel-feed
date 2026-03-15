import test from 'node:test';
import assert from 'node:assert/strict';
import type { OAuthStateSqlExecutor } from './oauth-state-db-adapter.js';
import type { UserStoreSqlExecutor } from './user-store-db-adapter.js';

type SharedSqlExecutor = OAuthStateSqlExecutor & UserStoreSqlExecutor;

type AuthBootstrapGlobals = typeof globalThis & {
  __DUEL_SQL_EXECUTOR?: SharedSqlExecutor;
  __DUEL_OAUTH_SQL_EXECUTOR?: OAuthStateSqlExecutor;
  __DUEL_USER_SQL_EXECUTOR?: UserStoreSqlExecutor;
};

function setupBaseEnv() {
  process.env.DUEL_FEED_DISABLE_LISTEN = '1';
  process.env.GOOGLE_CLIENT_ID = 'bootstrap-google-client';
  process.env.GOOGLE_CALLBACK_URL = 'https://duel-api.example.com/api/v1/auth/google/callback';
  process.env.DATABASE_URL = 'postgresql://bootstrap';
  process.env.REDIS_URL = 'redis://bootstrap';
  process.env.QUEUE_PREFIX = 'duel';
  process.env.QUEUE_ENV_SUFFIX = 'dev';
  process.env.AI_API_KEY = 'bootstrap-ai-key';
  process.env.JWT_ACCESS_SECRET = 'a'.repeat(32);
  process.env.JWT_REFRESH_SECRET = 'b'.repeat(32);
  process.env.CURSOR_SIGNING_SECRET = 'c'.repeat(32);
  process.env.OAUTH_STATE_STORE_BACKEND = 'db';
  process.env.OAUTH_STATE_ALLOW_IN_MEMORY_FALLBACK = '0';
  process.env.USER_STORE_BACKEND = 'db';
  process.env.USER_STORE_ALLOW_IN_MEMORY_FALLBACK = '0';
}

function clearSqlExecutorGlobals() {
  delete (globalThis as AuthBootstrapGlobals).__DUEL_SQL_EXECUTOR;
  delete (globalThis as AuthBootstrapGlobals).__DUEL_OAUTH_SQL_EXECUTOR;
  delete (globalThis as AuthBootstrapGlobals).__DUEL_USER_SQL_EXECUTOR;
}

test('main bootstrap fails closed when db auth stores are enabled without SQL executors', async () => {
  setupBaseEnv();
  clearSqlExecutorGlobals();

  await assert.rejects(
    import(`../main.js?fail-closed=${Date.now()}`),
    /oauth_state_db_not_configured/
  );
});

test('main bootstrap succeeds when shared SQL executor is provided', async () => {
  setupBaseEnv();
  clearSqlExecutorGlobals();

  const sharedSqlExecutor: SharedSqlExecutor = {
    execute() {
      return 1;
    },
    queryOne() {
      return undefined;
    }
  };

  (globalThis as AuthBootstrapGlobals).__DUEL_SQL_EXECUTOR = sharedSqlExecutor;

  const mod = await import(`../main.js?shared-sql=${Date.now()}`);
  assert.equal(typeof mod.createApiServer, 'function');

  clearSqlExecutorGlobals();
});

test('main bootstrap succeeds when dedicated oauth/user SQL executors are provided separately', async () => {
  setupBaseEnv();
  clearSqlExecutorGlobals();

  let oauthQueries = 0;
  let userQueries = 0;

  (globalThis as AuthBootstrapGlobals).__DUEL_OAUTH_SQL_EXECUTOR = {
    execute() {
      return 1;
    },
    queryOne() {
      oauthQueries += 1;
      return undefined;
    }
  };
  (globalThis as AuthBootstrapGlobals).__DUEL_USER_SQL_EXECUTOR = {
    execute() {
      return 1;
    },
    queryOne() {
      userQueries += 1;
      return undefined;
    }
  };

  const mod = await import(`../main.js?dedicated-sql=${Date.now()}`);
  assert.equal(typeof mod.createApiServer, 'function');
  assert.equal(oauthQueries, 0);
  assert.equal(userQueries, 0);

  clearSqlExecutorGlobals();
});

test('dedicated oauth/user executors take precedence over a broken shared executor', async () => {
  setupBaseEnv();
  clearSqlExecutorGlobals();

  (globalThis as AuthBootstrapGlobals).__DUEL_SQL_EXECUTOR = {
    execute() {
      throw new Error('shared_executor_should_not_be_used');
    },
    queryOne() {
      throw new Error('shared_executor_should_not_be_used');
    }
  };
  (globalThis as AuthBootstrapGlobals).__DUEL_OAUTH_SQL_EXECUTOR = {
    execute() {
      return 1;
    },
    queryOne() {
      return undefined;
    }
  };
  (globalThis as AuthBootstrapGlobals).__DUEL_USER_SQL_EXECUTOR = {
    execute() {
      return 1;
    },
    queryOne() {
      return undefined;
    }
  };

  const mod = await import(`../main.js?dedicated-precedence=${Date.now()}`);
  assert.equal(typeof mod.createApiServer, 'function');

  clearSqlExecutorGlobals();
});
