import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlDbUserStoreAdapter, type UserStoreSqlExecutor } from './user-store-db-adapter.js';

function makeUser() {
  return {
    id: 'u1',
    email: 'user@example.com',
    displayName: 'User One',
    oauthSubject: 'oauth-sub-1',
    role: 'USER' as const,
    status: 'active' as const,
    isPrivacyOfficer: false
  };
}

test('SqlDbUserStoreAdapter maps select rows to AppUser', () => {
  const executor: UserStoreSqlExecutor = {
    queryOne() {
      return {
        id: 'u1',
        email: 'user@example.com',
        display_name: 'User One',
        oauth_subject: 'oauth-sub-1',
        role: 'ADMIN',
        status: 'suspended',
        is_privacy_officer: true
      };
    },
    execute() {
      return 1;
    }
  };

  const adapter = new SqlDbUserStoreAdapter(executor);
  const user = adapter.getById('u1');

  assert.deepEqual(user, {
    id: 'u1',
    email: 'user@example.com',
    displayName: 'User One',
    oauthSubject: 'oauth-sub-1',
    role: 'ADMIN',
    status: 'suspended',
    isPrivacyOfficer: true
  });
});

test('SqlDbUserStoreAdapter findByEmail uses case-insensitive lookup SQL', () => {
  let lastSql = '';
  const executor: UserStoreSqlExecutor = {
    queryOne(sql) {
      lastSql = sql;
      return undefined;
    },
    execute() {
      return 1;
    }
  };

  const adapter = new SqlDbUserStoreAdapter(executor);
  adapter.findByEmail('USER@Example.com');

  assert.match(lastSql, /where lower\(email\) = lower\(\$1\)/i);
});

test('SqlDbUserStoreAdapter insert/update fail closed when affected rows != 1', () => {
  const executor: UserStoreSqlExecutor = {
    queryOne() {
      return undefined;
    },
    execute() {
      return 0;
    }
  };

  const adapter = new SqlDbUserStoreAdapter(executor);

  assert.throws(() => adapter.insert(makeUser()), /user_store_db_write_failed/);
  assert.throws(() => adapter.update(makeUser()), /user_store_db_write_failed/);
});
