import test from 'node:test';
import assert from 'node:assert/strict';
import { createUserStoreFromRuntime } from './user-store-runtime.js';
import type { UserStoreSqlExecutor } from './user-store-db-adapter.js';

test('createUserStoreFromRuntime uses db store when executor is present', () => {
  const rows = new Map<string, any>();
  const executor: UserStoreSqlExecutor = {
    queryOne(sql, params) {
      if (sql.includes('where oauth_provider')) {
        return Array.from(rows.values()).find((row) => row.oauth_subject === params[0]);
      }
      if (sql.includes('where email =')) {
        return Array.from(rows.values()).find((row) => row.email === params[0]);
      }
      if (sql.includes('where id =')) {
        return rows.get(params[0] as string);
      }
      return undefined;
    },
    execute(sql, params) {
      if (sql.startsWith('insert into users')) {
        rows.set(params[0] as string, {
          id: params[0],
          oauth_subject: params[1],
          email: params[2],
          display_name: params[3],
          role: params[4],
          status: params[5],
          is_privacy_officer: params[6]
        });
        return 1;
      }

      if (sql.startsWith('update users')) {
        rows.set(params[0] as string, {
          id: params[0],
          oauth_subject: params[1],
          email: params[2],
          display_name: params[3],
          role: params[4],
          status: params[5],
          is_privacy_officer: params[6]
        });
        return 1;
      }

      return 0;
    }
  };

  const store = createUserStoreFromRuntime({ backend: 'db', dbExecutor: executor });
  const created = store.upsertGoogleUser({
    subject: 'oauth-sub',
    email: 'USER@EXAMPLE.COM',
    displayName: 'User'
  });

  assert.equal(created.email, 'user@example.com');
  assert.equal(store.getById(created.id)?.displayName, 'User');
});

test('createUserStoreFromRuntime throws without db executor and fallback disabled', () => {
  assert.throws(
    () => createUserStoreFromRuntime({ backend: 'db', allowInMemoryFallback: false }),
    /user_store_db_not_configured/
  );
});
