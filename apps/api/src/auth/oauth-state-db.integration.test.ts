import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createHash } from 'node:crypto';
import { SqlOAuthStateAdapter } from './oauth-state-db-adapter.js';
import { createOAuthStateStoreFromRuntime } from './oauth-state-runtime.js';
import type { OAuthStateSqlExecutor } from './oauth-state-db-adapter.js';

type OAuthStateTableRow = {
  id: string;
  state_hash: string;
  pkce_verifier_hash: string;
  redirect_uri: string;
  expires_at: string;
  consumed_at: string | null;
};

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function createOAuthStatesTableHarness() {
  const rows = new Map<string, OAuthStateTableRow>();

  const executor: OAuthStateSqlExecutor = {
    execute(sql, params) {
      if (sql.includes('insert into oauth_states')) {
        const row: OAuthStateTableRow = {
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
        if (!row || row.consumed_at !== null) {
          return 0;
        }
        if (row.pkce_verifier_hash !== pkceVerifierHash || row.redirect_uri !== redirectUri) {
          return 0;
        }
        if (Date.parse(row.expires_at) < Date.parse(consumedAt)) {
          return 0;
        }
        row.consumed_at = consumedAt;
        return 1;
      }

      return 0;
    },
    queryOne(sql, params) {
      if (!sql.includes('from oauth_states')) {
        return undefined;
      }

      const stateHash = String(params[0]);
      const redirectUri = String(params[1]);
      const row = rows.get(stateHash);
      if (!row || row.redirect_uri !== redirectUri) {
        return undefined;
      }

      return row;
    }
  };

  return { rows, executor };
}

describe('SqlOAuthStateAdapter integration', () => {
  it('persists and consumes a row through oauth_states table semantics', () => {
    const { rows, executor } = createOAuthStatesTableHarness();
    const redirectUri = 'https://duel-api.example.com/api/v1/auth/google/callback';
    const store = createOAuthStateStoreFromRuntime({
      backend: 'db',
      dbExecutor: executor,
      redirectUri,
      ttlMs: 5_000
    });

    const issued = store.create(1_700_000_000_000);
    const persisted = rows.get(sha256(issued.state));

    assert.ok(persisted);
    assert.match(persisted.id, /^[0-9a-f-]{36}$/i);
    assert.equal(persisted.redirect_uri, redirectUri);
    assert.equal(persisted.pkce_verifier_hash, sha256(issued.pkceVerifier));
    assert.equal(persisted.consumed_at, null);

    const firstConsume = store.consume(
      { state: issued.state, pkceVerifier: issued.pkceVerifier },
      1_700_000_000_500
    );
    assert.deepEqual(firstConsume, { valid: true });
    assert.ok(persisted.consumed_at);

    const replayConsume = store.consume(
      { state: issued.state, pkceVerifier: issued.pkceVerifier },
      1_700_000_000_600
    );
    assert.deepEqual(replayConsume, { valid: false, reason: 'oauth_state_invalid' });
  });

  it('fails closed for expired rows and redirect-uri drift inside persisted oauth_states rows', () => {
    const { rows, executor } = createOAuthStatesTableHarness();
    const redirectUri = 'https://duel-api.example.com/api/v1/auth/google/callback';
    const store = createOAuthStateStoreFromRuntime({
      backend: 'db',
      dbExecutor: executor,
      redirectUri,
      ttlMs: 1_000
    });

    const issued = store.create(1_700_000_000_000);
    const stateHash = sha256(issued.state);
    const persisted = rows.get(stateHash);
    assert.ok(persisted);

    const expired = store.consume(
      { state: issued.state, pkceVerifier: issued.pkceVerifier },
      1_700_000_001_500
    );
    assert.deepEqual(expired, { valid: false, reason: 'oauth_state_expired' });
    assert.equal(persisted.consumed_at, null);

    persisted.redirect_uri = 'https://duel-api.example.com/api/v1/auth/google/other-callback';
    const redirectDrift = store.consume(
      { state: issued.state, pkceVerifier: issued.pkceVerifier },
      1_700_000_000_500
    );
    assert.deepEqual(redirectDrift, { valid: false, reason: 'oauth_state_invalid' });
  });

  it('fails closed when oauth_states persistence does not write exactly one row', () => {
    const adapter = new SqlOAuthStateAdapter(
      {
        execute(sql) {
          if (sql.includes('insert into oauth_states')) {
            return 0;
          }
          return 0;
        },
        queryOne() {
          return undefined;
        }
      },
      'https://duel-api.example.com/api/v1/auth/google/callback'
    );

    assert.throws(
      () =>
        adapter.create({
          stateHash: 'state-hash',
          pkceVerifierHash: 'pkce-hash',
          expiresAtMs: 1_700_000_000_000,
          consumedAtMs: null
        }),
      /oauth_state_db_write_failed/
    );
  });
});
