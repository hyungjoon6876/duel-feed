import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createHash } from 'node:crypto';
import { createOAuthStateStoreFromRuntime } from './oauth-state-runtime.js';
import type { OAuthStateSqlExecutor } from './oauth-state-db-adapter.js';

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

describe('createOAuthStateStoreFromRuntime', () => {
  it('uses db executor when backend=db and performs create/consume cycle', () => {
    const rows = new Map<
      string,
      { id: string; pkceVerifierHash: string; redirectUri: string; expiresAt: string; consumedAt: string | null }
    >();

    const executor: OAuthStateSqlExecutor = {
      execute(sql, params) {
        if (sql.includes('insert into oauth_states')) {
          rows.set(String(params[1]), {
            id: String(params[0]),
            pkceVerifierHash: String(params[2]),
            redirectUri: String(params[3]),
            expiresAt: String(params[4]),
            consumedAt: null
          });
          return 1;
        }

        if (sql.includes('update oauth_states')) {
          const stateHash = String(params[0]);
          const consumedAt = String(params[1]);
          const pkceVerifierHash = String(params[2]);
          const redirectUri = String(params[3]);
          const row = rows.get(stateHash);
          if (!row || row.consumedAt !== null) return 0;
          if (row.pkceVerifierHash !== pkceVerifierHash || row.redirectUri !== redirectUri) return 0;
          if (Date.parse(row.expiresAt) < Date.parse(consumedAt)) return 0;
          row.consumedAt = consumedAt;
          return 1;
        }

        return 0;
      },
      queryOne(sql, params) {
        if (!sql.includes('select state_hash')) return undefined;
        const stateHash = String(params[0]);
        const redirectUri = String(params[1]);
        const row = rows.get(stateHash);
        if (!row || row.redirectUri !== redirectUri) return undefined;
        return {
          state_hash: stateHash,
          pkce_verifier_hash: row.pkceVerifierHash,
          redirect_uri: row.redirectUri,
          expires_at: row.expiresAt,
          consumed_at: row.consumedAt
        };
      }
    };

    const store = createOAuthStateStoreFromRuntime({
      backend: 'db',
      dbExecutor: executor,
      redirectUri: 'https://duel-api.example.com/api/v1/auth/google/callback'
    });
    const issued = store.create(1_700_000_000_000);

    const first = store.consume({ state: issued.state, pkceVerifier: issued.pkceVerifier }, 1_700_000_000_100);
    assert.deepEqual(first, { valid: true });

    const second = store.consume({ state: issued.state, pkceVerifier: issued.pkceVerifier }, 1_700_000_000_200);
    assert.deepEqual(second, { valid: false, reason: 'oauth_state_invalid' });

    const hashedState = sha256(issued.state);
    assert.match(rows.get(hashedState)?.id ?? '', /^[0-9a-f-]{36}$/i);
    assert.equal(rows.get(hashedState)?.redirectUri, 'https://duel-api.example.com/api/v1/auth/google/callback');
    assert.equal(rows.get(hashedState)?.consumedAt !== null, true);
  });

  it('throws when backend=db without db executor and fallback disabled', () => {
    assert.throws(
      () => createOAuthStateStoreFromRuntime({ backend: 'db', allowInMemoryFallback: false }),
      /oauth_state_db_not_configured/
    );
  });
});
