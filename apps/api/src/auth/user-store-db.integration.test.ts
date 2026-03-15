import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DbUserStore } from './user-store.js';
import { SqlDbUserStoreAdapter, type UserStoreSqlExecutor } from './user-store-db-adapter.js';
import { createUserStoreFromRuntime } from './user-store-runtime.js';

type UserTableRow = {
  id: string;
  email: string;
  display_name: string;
  oauth_provider: string;
  oauth_subject: string;
  role: string;
  status: string;
  is_privacy_officer: boolean;
};

function createUsersTableHarness() {
  const rows = new Map<string, UserTableRow>();

  const executor: UserStoreSqlExecutor = {
    queryOne(sql, params) {
      if (!sql.includes('from users')) {
        return undefined;
      }

      if (sql.includes('where id = $1')) {
        return rows.get(String(params[0]));
      }

      if (sql.includes("where oauth_provider = 'google'")) {
        const subject = String(params[0]);
        return [...rows.values()].find((row) => row.oauth_provider === 'google' && row.oauth_subject === subject);
      }

      if (sql.includes('where lower(email) = lower($1)')) {
        const email = String(params[0]).trim().toLowerCase();
        return [...rows.values()].find((row) => row.email.toLowerCase() === email);
      }

      return undefined;
    },
    execute(sql, params) {
      if (sql.includes('insert into users')) {
        const row: UserTableRow = {
          id: String(params[0]),
          oauth_provider: 'google',
          oauth_subject: String(params[1]),
          email: String(params[2]),
          display_name: String(params[3]),
          role: String(params[4]),
          status: String(params[5]),
          is_privacy_officer: Boolean(params[6])
        };
        rows.set(row.id, row);
        return 1;
      }

      if (sql.includes('update users')) {
        const existing = rows.get(String(params[0]));
        if (!existing) {
          return 0;
        }

        existing.oauth_subject = String(params[1]);
        existing.email = String(params[2]);
        existing.display_name = String(params[3]);
        existing.role = String(params[4]);
        existing.status = String(params[5]);
        existing.is_privacy_officer = Boolean(params[6]);
        return 1;
      }

      return 0;
    }
  };

  return { rows, executor };
}

describe('SqlDbUserStoreAdapter integration', () => {
  it('persists and reads a google user through users table semantics', () => {
    const { rows, executor } = createUsersTableHarness();
    const adapter = new SqlDbUserStoreAdapter(executor);
    const store = createUserStoreFromRuntime({
      backend: 'db',
      dbExecutor: executor
    });

    const created = store.upsertGoogleUser({
      subject: 'sub-1',
      email: ' User@Example.com ',
      displayName: 'User One'
    });

    const persisted = rows.get(created.id);
    assert.ok(persisted);
    assert.equal(persisted.oauth_provider, 'google');
    assert.equal(persisted.oauth_subject, 'sub-1');
    assert.equal(persisted.email, 'user@example.com');
    assert.equal(persisted.display_name, 'User One');

    assert.deepEqual(store.getById(created.id), created);
    assert.deepEqual(adapter.findByEmail('USER@example.com'), created);
    assert.deepEqual(adapter.findByOauthSubject('sub-1'), created);
  });

  it('updates the existing row when oauth subject already exists', () => {
    const { rows, executor } = createUsersTableHarness();
    const adapter = new SqlDbUserStoreAdapter(executor);
    const store = new DbUserStore(adapter);

    const initial = store.upsertGoogleUser({
      subject: 'sub-1',
      email: 'old@example.com',
      displayName: 'Old Name'
    });

    const updated = store.upsertGoogleUser({
      subject: 'sub-1',
      email: 'new@example.com',
      displayName: 'New Name'
    });

    assert.equal(updated.id, initial.id);
    assert.equal(rows.size, 1);
    assert.equal(rows.get(initial.id)?.email, 'new@example.com');
    assert.equal(rows.get(initial.id)?.display_name, 'New Name');
  });

  it('fails closed when runtime db backend is selected without an executor', () => {
    assert.throws(() => createUserStoreFromRuntime({ backend: 'db' }), /user_store_db_not_configured/);
  });
});
