import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlOAuthStateAdapter, type OAuthStateSqlExecutor } from './oauth-state-db-adapter.js';
import type { OAuthStateRecord } from './oauth-state-store.js';

type Row = {
  id: string;
  state_hash: string;
  pkce_verifier_hash: string;
  redirect_uri: string;
  expires_at: string;
  consumed_at: string | null;
};

function createExecutor() {
  const rows = new Map<string, Row>();
  let failSelect = false;
  let failInsert = false;

  const executor: OAuthStateSqlExecutor = {
    execute(sql, params) {
      if (sql.includes('insert into oauth_states')) {
        if (failInsert) return 0;
        const row: Row = {
          id: String(params[0]),
          state_hash: String(params[1]),
          pkce_verifier_hash: String(params[2]),
          redirect_uri: String(params[3]),
          expires_at: String(params[4]),
          consumed_at: null
        };
        rows.set(row.state_hash, row);
        return 1;
      }

      if (sql.includes('update oauth_states')) {
        const stateHash = String(params[0]);
        const consumedAt = String(params[1]);
        const pkceVerifierHash = String(params[2]);
        const redirectUri = String(params[3]);
        const row = rows.get(stateHash);
        if (!row || row.consumed_at !== null) return 0;
        if (row.pkce_verifier_hash !== pkceVerifierHash || row.redirect_uri !== redirectUri) return 0;
        if (Date.parse(row.expires_at) < Date.parse(consumedAt)) return 0;
        row.consumed_at = consumedAt;
        return 1;
      }

      return 0;
    },
    queryOne(sql, params) {
      if (failSelect) throw new Error('db_unavailable');
      if (!sql.includes('from oauth_states')) return undefined;
      const stateHash = String(params[0]);
      const redirectUri = String(params[1]);
      const row = rows.get(stateHash);
      if (!row || row.redirect_uri !== redirectUri) return undefined;
      return row;
    }
  };

  return {
    executor,
    rows,
    setFailSelect(value: boolean) {
      failSelect = value;
    },
    setFailInsert(value: boolean) {
      failInsert = value;
    }
  };
}

const baseRecord: OAuthStateRecord = {
  stateHash: 'state-hash',
  pkceVerifierHash: 'pkce-hash',
  expiresAtMs: Date.parse('2026-03-10T10:00:00.000Z'),
  consumedAtMs: null
};

test('create persists oauth state row with configured redirect URI', () => {
  const db = createExecutor();
  const adapter = new SqlOAuthStateAdapter(db.executor, 'https://duel-api.example.com/api/v1/auth/google/callback');

  adapter.create(baseRecord);

  const row = db.rows.get(baseRecord.stateHash);
  assert.ok(row);
  assert.match(row.id, /^[0-9a-f-]{36}$/i);
  assert.equal(row.redirect_uri, 'https://duel-api.example.com/api/v1/auth/google/callback');
  assert.equal(row.pkce_verifier_hash, 'pkce-hash');
  assert.equal(row.consumed_at, null);
});

test('create throws when insert does not affect exactly one row', () => {
  const db = createExecutor();
  db.setFailInsert(true);
  const adapter = new SqlOAuthStateAdapter(db.executor, 'https://duel-api.example.com/api/v1/auth/google/callback');

  assert.throws(() => adapter.create(baseRecord), /oauth_state_db_write_failed/);
});

test('consume succeeds once and marks row consumed', () => {
  const db = createExecutor();
  const adapter = new SqlOAuthStateAdapter(db.executor, 'https://duel-api.example.com/api/v1/auth/google/callback');
  adapter.create(baseRecord);

  const result = adapter.consume({
    stateHash: 'state-hash',
    pkceVerifierHash: 'pkce-hash',
    nowMs: Date.parse('2026-03-10T09:59:59.000Z')
  });

  assert.deepEqual(result, { valid: true });
  assert.equal(db.rows.get('state-hash')?.consumed_at, '2026-03-10T09:59:59.000Z');
});

test('consume fails with oauth_state_expired when row is expired', () => {
  const db = createExecutor();
  const adapter = new SqlOAuthStateAdapter(db.executor, 'https://duel-api.example.com/api/v1/auth/google/callback');
  adapter.create(baseRecord);

  const result = adapter.consume({
    stateHash: 'state-hash',
    pkceVerifierHash: 'pkce-hash',
    nowMs: Date.parse('2026-03-10T10:00:00.001Z')
  });

  assert.deepEqual(result, { valid: false, reason: 'oauth_state_expired' });
  assert.equal(db.rows.get('state-hash')?.consumed_at, null);
});

test('consume fails with pkce_verification_failed on verifier hash mismatch', () => {
  const db = createExecutor();
  const adapter = new SqlOAuthStateAdapter(db.executor, 'https://duel-api.example.com/api/v1/auth/google/callback');
  adapter.create(baseRecord);

  const result = adapter.consume({
    stateHash: 'state-hash',
    pkceVerifierHash: 'wrong-pkce-hash',
    nowMs: Date.parse('2026-03-10T09:59:59.000Z')
  });

  assert.deepEqual(result, { valid: false, reason: 'pkce_verification_failed' });
  assert.equal(db.rows.get('state-hash')?.consumed_at, null);
});

test('consume fails closed when redirect URI does not match adapter configuration', () => {
  const db = createExecutor();
  const createAdapter = new SqlOAuthStateAdapter(db.executor, 'https://duel-api.example.com/api/v1/auth/google/callback');
  const consumeAdapter = new SqlOAuthStateAdapter(db.executor, 'https://other.example.com/api/v1/auth/google/callback');
  createAdapter.create(baseRecord);

  const result = consumeAdapter.consume({
    stateHash: 'state-hash',
    pkceVerifierHash: 'pkce-hash',
    nowMs: Date.parse('2026-03-10T09:59:59.000Z')
  });

  assert.deepEqual(result, { valid: false, reason: 'oauth_state_invalid' });
  assert.equal(db.rows.get('state-hash')?.consumed_at, null);
});

test('consume fails closed when select throws', () => {
  const db = createExecutor();
  const adapter = new SqlOAuthStateAdapter(db.executor, 'https://duel-api.example.com/api/v1/auth/google/callback');
  adapter.create(baseRecord);
  db.setFailSelect(true);

  const result = adapter.consume({
    stateHash: 'state-hash',
    pkceVerifierHash: 'pkce-hash',
    nowMs: Date.parse('2026-03-10T09:59:59.000Z')
  });

  assert.deepEqual(result, { valid: false, reason: 'oauth_state_invalid' });
});
