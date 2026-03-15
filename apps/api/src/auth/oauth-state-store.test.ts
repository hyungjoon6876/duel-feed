import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DbOAuthStateRepository,
  OAuthStateStore,
  createOAuthStateStore,
  derivePkceChallenge,
  type DbOAuthStateAdapter,
  type OAuthStateRecord
} from './oauth-state-store.js';

test('create() returns state + verifier + challenge', () => {
  const store = new OAuthStateStore();
  const created = store.create(1_700_000_000_000);

  assert.equal(created.state.length, 32);
  assert.ok(created.pkceVerifier.length > 40);
  assert.equal(created.pkceChallenge, derivePkceChallenge(created.pkceVerifier));
});

test('consume() succeeds once and rejects replay', () => {
  const store = new OAuthStateStore();
  const created = store.create(1_700_000_000_000);

  const first = store.consume(
    { state: created.state, pkceVerifier: created.pkceVerifier },
    1_700_000_000_100
  );
  assert.deepEqual(first, { valid: true });

  const second = store.consume(
    { state: created.state, pkceVerifier: created.pkceVerifier },
    1_700_000_000_200
  );
  assert.deepEqual(second, { valid: false, reason: 'oauth_state_invalid' });
});

test('consume() rejects expired state', () => {
  const store = new OAuthStateStore(1000);
  const created = store.create(10_000);

  const result = store.consume({ state: created.state, pkceVerifier: created.pkceVerifier }, 11_001);
  assert.deepEqual(result, { valid: false, reason: 'oauth_state_expired' });
});

test('consume() rejects PKCE mismatch', () => {
  const store = new OAuthStateStore();
  const created = store.create(10_000);

  const result = store.consume({ state: created.state, pkceVerifier: 'wrong-verifier' }, 10_100);
  assert.deepEqual(result, { valid: false, reason: 'pkce_verification_failed' });
});

test('createOAuthStateStore() rejects db backend without repo unless fallback enabled', () => {
  assert.throws(() => createOAuthStateStore({ backend: 'db' }), /oauth_state_db_not_configured/);

  const fallbackStore = createOAuthStateStore({ backend: 'db', allowInMemoryFallback: true });
  const created = fallbackStore.create(1_000);
  const consumed = fallbackStore.consume({ state: created.state, pkceVerifier: created.pkceVerifier }, 1_100);
  assert.deepEqual(consumed, { valid: true });
});

test('DbOAuthStateRepository delegates create/consume to adapter', () => {
  class FakeAdapter implements DbOAuthStateAdapter {
    private readonly records = new Map<string, OAuthStateRecord>();

    create(record: OAuthStateRecord): void {
      this.records.set(record.stateHash, { ...record });
    }

    consume(params: { stateHash: string; pkceVerifierHash: string; nowMs: number }) {
      const record = this.records.get(params.stateHash);
      if (!record || record.consumedAtMs !== null) {
        return { valid: false as const, reason: 'oauth_state_invalid' as const };
      }
      if (record.expiresAtMs < params.nowMs) {
        return { valid: false as const, reason: 'oauth_state_expired' as const };
      }
      if (record.pkceVerifierHash !== params.pkceVerifierHash) {
        return { valid: false as const, reason: 'pkce_verification_failed' as const };
      }
      record.consumedAtMs = params.nowMs;
      return { valid: true as const };
    }
  }

  const store = new OAuthStateStore(60_000, new DbOAuthStateRepository(new FakeAdapter()));
  const created = store.create(10_000);

  assert.deepEqual(store.consume({ state: created.state, pkceVerifier: created.pkceVerifier }, 10_100), {
    valid: true
  });
  assert.deepEqual(store.consume({ state: created.state, pkceVerifier: created.pkceVerifier }, 10_200), {
    valid: false,
    reason: 'oauth_state_invalid'
  });
});
