import test from 'node:test';
import assert from 'node:assert/strict';
import { VoteStore } from './vote-store.js';

test('create rejects duplicate vote per match/user', () => {
  const store = new VoteStore();

  const first = store.create({
    matchId: 'match-1',
    userId: 'user-1',
    side: 'left',
    now: new Date('2026-03-05T00:00:00.000Z')
  });

  assert.equal(first.ok, true);

  const duplicate = store.create({
    matchId: 'match-1',
    userId: 'user-1',
    side: 'right',
    now: new Date('2026-03-05T00:01:00.000Z')
  });

  assert.deepEqual(duplicate, { ok: false, code: 'ALREADY_VOTED' });
});

test('summarize returns left/right/total counts per match', () => {
  const store = new VoteStore([
    { matchId: 'match-1', userId: 'u1', side: 'left', createdAt: '2026-03-05T00:00:00.000Z' },
    { matchId: 'match-1', userId: 'u2', side: 'right', createdAt: '2026-03-05T00:01:00.000Z' },
    { matchId: 'match-1', userId: 'u3', side: 'left', createdAt: '2026-03-05T00:02:00.000Z' },
    { matchId: 'match-2', userId: 'u1', side: 'right', createdAt: '2026-03-05T00:03:00.000Z' }
  ]);

  assert.deepEqual(store.summarize('match-1'), { left: 2, right: 1, total: 3 });
  assert.deepEqual(store.summarize('match-2'), { left: 0, right: 1, total: 1 });
  assert.deepEqual(store.summarize('missing-match'), { left: 0, right: 0, total: 0 });
});
