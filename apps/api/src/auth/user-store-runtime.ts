import { DbUserStore, InMemoryUserStore, type AppUser, type UserStorePort } from './user-store.js';
import { SqlDbUserStoreAdapter, type UserStoreSqlExecutor } from './user-store-db-adapter.js';

export type UserStoreBackend = 'memory' | 'db';

export type UserStoreRuntimeOptions = {
  backend: UserStoreBackend;
  dbExecutor?: UserStoreSqlExecutor;
  allowInMemoryFallback?: boolean;
  seedUsers?: AppUser[];
};

export function createUserStoreFromRuntime(options: UserStoreRuntimeOptions): UserStorePort {
  if (options.backend === 'db') {
    if (options.dbExecutor) {
      return new DbUserStore(new SqlDbUserStoreAdapter(options.dbExecutor));
    }

    if (!options.allowInMemoryFallback) {
      throw new Error('user_store_db_not_configured');
    }
  }

  return new InMemoryUserStore(options.seedUsers);
}
