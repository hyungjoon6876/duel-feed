import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchStore } from './match-store.js';

test('create enforces 1/day limit by KST date', () => {
  const store = new MatchStore();
  const userId = 'user-1';

  const first = store.create({
    userId,
    leftCharacterId: 'left-1',
    rightCharacterId: 'right-1',
    title: 'First match',
    now: new Date('2026-03-02T01:00:00.000Z')
  });

  assert.equal(first.ok, true);

  const second = store.create({
    userId,
    leftCharacterId: 'left-2',
    rightCharacterId: 'right-2',
    title: 'Second match same KST day',
    now: new Date('2026-03-02T10:00:00.000Z')
  });

  assert.deepEqual(second, { ok: false, code: 'DAILY_LIMIT_EXCEEDED' });

  const third = store.create({
    userId,
    leftCharacterId: 'left-3',
    rightCharacterId: 'right-3',
    title: 'Next KST day',
    now: new Date('2026-03-02T15:30:00.000Z')
  });

  assert.equal(third.ok, true);
});

test('publish allows owner for evaluated match only once', () => {
  const store = new MatchStore([
    {
      id: 'm1',
      createdByUserId: 'owner-1',
      leftCharacterId: 'l1',
      rightCharacterId: 'r1',
      status: 'evaluated',
      title: 'Ready to publish',
      description: null,
      publishedAt: null,
      createdAt: '2026-03-02T00:00:00.000Z'
    }
  ]);

  const publish = store.publish({
    matchId: 'm1',
    actorUserId: 'owner-1',
    actorRole: 'CREATOR',
    now: new Date('2026-03-02T02:00:00.000Z')
  });

  assert.equal(publish.ok, true);

  const republish = store.publish({
    matchId: 'm1',
    actorUserId: 'owner-1',
    actorRole: 'CREATOR'
  });
  assert.deepEqual(republish, { ok: false, code: 'INVALID_STATE_TRANSITION' });
});

test('publish rejects non-owner unless moderator/admin', () => {
  const store = new MatchStore([
    {
      id: 'm2',
      createdByUserId: 'owner-2',
      leftCharacterId: 'l2',
      rightCharacterId: 'r2',
      status: 'evaluation_failed',
      title: 'Fallback publish',
      description: null,
      publishedAt: null,
      createdAt: '2026-03-02T00:00:00.000Z'
    }
  ]);

  const denied = store.publish({ matchId: 'm2', actorUserId: 'other', actorRole: 'CREATOR' });
  assert.deepEqual(denied, { ok: false, code: 'FORBIDDEN' });

  const allowed = store.publish({ matchId: 'm2', actorUserId: 'mod-1', actorRole: 'MODERATOR' });
  assert.equal(allowed.ok, true);
});

test('reevaluation success transitions evaluating -> evaluated with attempts increment', () => {
  const store = new MatchStore([
    {
      id: 'm3',
      createdByUserId: 'owner-3',
      leftCharacterId: 'l3',
      rightCharacterId: 'r3',
      status: 'evaluation_failed',
      title: 'Retry me',
      description: null,
      publishedAt: null,
      createdAt: '2026-03-02T00:00:00.000Z',
      evaluationAttempts: 1,
      evaluationErrorCode: 'provider_timeout'
    }
  ]);

  const requested = store.requestReevaluation('m3');
  assert.equal(requested.ok, true);

  const done = store.completeEvaluationSuccess({
    matchId: 'm3',
    aiResult: { winner: 'left' },
    now: new Date('2026-03-02T03:00:00.000Z')
  });

  assert.equal(done.ok, true);
  if (done.ok) {
    assert.equal(done.match.status, 'evaluated');
    assert.equal(done.match.evaluationAttempts, 2);
    assert.equal(done.match.evaluationErrorCode, null);
    assert.deepEqual(done.match.aiResult, { winner: 'left' });
    assert.equal(done.match.evaluatedAt, '2026-03-02T03:00:00.000Z');
  }
});

test('non-final reevaluation failure keeps evaluating and does not set terminal error', () => {
  const store = new MatchStore([
    {
      id: 'm4',
      createdByUserId: 'owner-4',
      leftCharacterId: 'l4',
      rightCharacterId: 'r4',
      status: 'evaluated',
      title: 'May fail',
      description: null,
      publishedAt: null,
      createdAt: '2026-03-02T00:00:00.000Z',
      evaluationAttempts: 0
    }
  ]);

  const requested = store.requestReevaluation('m4');
  assert.equal(requested.ok, true);

  const failed = store.completeEvaluationFailure({
    matchId: 'm4',
    errorCode: 'provider_timeout',
    finalFailure: false,
    providerAttempted: true
  });

  assert.equal(failed.ok, true);
  if (failed.ok) {
    assert.equal(failed.match.status, 'evaluating');
    assert.equal(failed.match.evaluationAttempts, 1);
    assert.equal(failed.match.evaluationErrorCode, null);
  }
});
