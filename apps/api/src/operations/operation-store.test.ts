import test from 'node:test';
import assert from 'node:assert/strict';
import { OperationStore } from './operation-store.js';

test('running -> succeeded transition works', () => {
  const store = new OperationStore();
  store.seed({
    id: 'op-1',
    operationType: 're_evaluate_match',
    status: 'queued',
    progress: 0,
    requestedByUserId: 'user-1',
    completedAt: null,
    result: null,
    errorCode: null,
    errorMessage: null
  });

  const running = store.updateProgress({ id: 'op-1', status: 'running', progress: 10 });
  assert.equal(running.ok, true);

  const success = store.updateProgress({ id: 'op-1', status: 'succeeded', result: { ok: true } });
  assert.equal(success.ok, true);
  if (success.ok) {
    assert.equal(success.record.status, 'succeeded');
    assert.equal(success.record.progress, 100);
    assert.deepEqual(success.record.result, { ok: true });
    assert.ok(success.record.completedAt);
  }
});

test('failed requires errorCode', () => {
  const store = new OperationStore();
  store.seed({
    id: 'op-2',
    operationType: 'appeal_review',
    status: 'queued',
    progress: 0,
    requestedByUserId: 'user-1',
    completedAt: null,
    result: null,
    errorCode: null,
    errorMessage: null
  });

  const failed = store.updateProgress({ id: 'op-2', status: 'failed' });
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.code, 'VALIDATION_ERROR');
    assert.equal(failed.reason, 'error_code_required');
  }
});

test('running progress must start from 10+', () => {
  const store = new OperationStore();
  store.seed({
    id: 'op-2b',
    operationType: 're_evaluate_match',
    status: 'queued',
    progress: 0,
    requestedByUserId: 'user-1',
    completedAt: null,
    result: null,
    errorCode: null,
    errorMessage: null
  });

  const running = store.updateProgress({ id: 'op-2b', status: 'running', progress: 5 });
  assert.equal(running.ok, false);
  if (!running.ok) {
    assert.equal(running.code, 'VALIDATION_ERROR');
    assert.equal(running.reason, 'invalid_running_progress');
  }
});

test('running progress cannot go backwards', () => {
  const store = new OperationStore();
  store.seed({
    id: 'op-3',
    operationType: 'user_delete',
    status: 'running',
    progress: 60,
    requestedByUserId: 'user-1',
    completedAt: null,
    result: null,
    errorCode: null,
    errorMessage: null
  });

  const retry = store.updateProgress({ id: 'op-3', status: 'running', progress: 50 });
  assert.equal(retry.ok, false);
  if (!retry.ok) {
    assert.equal(retry.code, 'INVALID_STATE_TRANSITION');
    assert.equal(retry.reason, 'running_progress_regression');
  }
});

test('queued/running operation can be canceled', () => {
  const store = new OperationStore();
  store.seed({
    id: 'op-4',
    operationType: 'user_delete',
    status: 'queued',
    progress: 0,
    requestedByUserId: 'user-1',
    completedAt: null,
    result: null,
    errorCode: null,
    errorMessage: null
  });

  const canceled = store.updateProgress({ id: 'op-4', status: 'canceled' });
  assert.equal(canceled.ok, true);
  if (canceled.ok) {
    assert.equal(canceled.record.status, 'canceled');
    assert.equal(canceled.record.progress, 0);
    assert.equal(canceled.record.errorCode, null);
    assert.ok(canceled.record.completedAt);
  }
});

test('terminal operation cannot be updated', () => {
  const store = new OperationStore();
  store.seed({
    id: 'op-5',
    operationType: 'user_delete',
    status: 'succeeded',
    progress: 100,
    requestedByUserId: 'user-1',
    completedAt: '2026-03-01T00:00:00.000Z',
    result: { ok: true },
    errorCode: null,
    errorMessage: null
  });

  const retry = store.updateProgress({ id: 'op-5', status: 'running', progress: 50 });
  assert.equal(retry.ok, false);
  if (!retry.ok) {
    assert.equal(retry.code, 'INVALID_STATE_TRANSITION');
  }
});
