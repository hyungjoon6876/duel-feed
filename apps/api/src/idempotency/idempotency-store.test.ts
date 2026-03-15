import test from 'node:test';
import assert from 'node:assert/strict';
import { IdempotencyStore } from './idempotency-store.js';

test('returns replay for same key and same payload', () => {
  const store = new IdempotencyStore();
  const payload = { leftCharacterId: 'a', rightCharacterId: 'b', title: 'duel' };
  const response = { status: 201, body: { data: { id: '1' } }, headers: { 'Idempotency-Replayed': 'false' } };

  store.save('create_match', 'k-1', payload, response, 1000);

  const replay = store.check('create_match', 'k-1', payload, 1001);
  assert.equal(replay.type, 'replay');
});

test('returns conflict for same key and different payload', () => {
  const store = new IdempotencyStore();

  store.save('create_match', 'k-2', { title: 'A' }, { status: 201, body: {} }, 1000);

  const replay = store.check('create_match', 'k-2', { title: 'B' }, 1001);
  assert.deepEqual(replay, { type: 'conflict' });
});
