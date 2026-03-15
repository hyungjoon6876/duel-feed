import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthSessionStore } from './session-store.js';

test('refresh rotation returns new token and revokes old one', () => {
  const store = new AuthSessionStore();
  const initial = store.issue('user-1', 1_000);

  const rotated = store.rotate(initial.refreshToken, 2_000);
  assert.equal(rotated.ok, true);
  if (!rotated.ok) return;

  const replay = store.rotate(initial.refreshToken, 2_100);
  assert.deepEqual(replay, { ok: false, reason: 'REFRESH_TOKEN_REUSED' });
});

test('invalid refresh token is unauthorized', () => {
  const store = new AuthSessionStore();
  const result = store.rotate('not-a-real-token');
  assert.deepEqual(result, { ok: false, reason: 'UNAUTHORIZED' });
});

test('issuing above max sessions revokes the oldest active session at the supplied time', () => {
  const store = new AuthSessionStore(2);

  const first = store.issue('user-1', 1_000);
  store.issue('user-1', 2_000);
  store.issue('user-1', 3_000);

  const sessions = (store as unknown as {
    sessions: Map<string, { revokedAtMs: number | null; revokedReason: string | null }>;
  }).sessions;
  assert.equal(sessions.get(first.session.id)?.revokedAtMs, 3_000);
  assert.equal(sessions.get(first.session.id)?.revokedReason, 'session_limit');

  const replayOldest = store.rotate(first.refreshToken, 3_100);
  assert.deepEqual(replayOldest, { ok: false, reason: 'UNAUTHORIZED' });
});

test('logout-revoked refresh token is unauthorized instead of replay escalation', () => {
  const store = new AuthSessionStore();
  const initial = store.issue('user-1', 1_000);

  store.revokeByRefreshToken(initial.refreshToken, 1_500);

  const afterLogout = store.rotate(initial.refreshToken, 2_000);
  assert.deepEqual(afterLogout, { ok: false, reason: 'UNAUTHORIZED' });
});
