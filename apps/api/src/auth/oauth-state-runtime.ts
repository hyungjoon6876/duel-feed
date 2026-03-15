import {
  OAUTH_STATE_ONE_TIME_TTL_MS,
  OAuthStateStore,
  InMemoryOAuthStateRepository,
  DbOAuthStateRepository,
  type OAuthStateStorePort,
  type OAuthStateRepositoryPort
} from './oauth-state-store.js';
import { SqlOAuthStateAdapter, type OAuthStateSqlExecutor } from './oauth-state-db-adapter.js';

export type OAuthStateStoreBackend = 'memory' | 'db';

export function createOAuthStateStoreFromRuntime(options: {
  ttlMs?: number;
  backend?: OAuthStateStoreBackend;
  allowInMemoryFallback?: boolean;
  dbExecutor?: OAuthStateSqlExecutor;
  redirectUri?: string;
  repository?: OAuthStateRepositoryPort;
} = {}): OAuthStateStorePort {
  const ttlMs = options.ttlMs ?? OAUTH_STATE_ONE_TIME_TTL_MS;
  const backend = options.backend ?? 'memory';

  if (backend === 'db') {
    if (options.repository) {
      return new OAuthStateStore(ttlMs, options.repository);
    }

    if (options.dbExecutor) {
      const adapter = new SqlOAuthStateAdapter(options.dbExecutor, options.redirectUri);
      return new OAuthStateStore(ttlMs, new DbOAuthStateRepository(adapter));
    }

    if (options.allowInMemoryFallback) {
      return new OAuthStateStore(ttlMs, new InMemoryOAuthStateRepository());
    }

    throw new Error('oauth_state_db_not_configured');
  }

  return new OAuthStateStore(ttlMs, options.repository ?? new InMemoryOAuthStateRepository());
}
