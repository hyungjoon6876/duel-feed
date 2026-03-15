import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeApprovalStore } from './change-approval-store.js';

test('approval request + approval + consume happy path', () => {
  const store = new ChangeApprovalStore(30_000);

  const created = store.createApprovalRequest({
    changeId: 'chg-1',
    targetType: 'user_delete',
    targetId: '66f2f3b4-0b9b-44d4-9442-9a1a38b8a9c8',
    reason: 'delete request confirmed by incident playbook',
    requestedByUserId: 'user-requester'
  }, 1_000);

  assert.equal(created.ok, true);
  if (!created.ok) return;

  const approved = store.approveChange(
    {
      changeId: 'chg-1',
      approvedByUserId: 'user-approver',
      reason: 'second admin approves this high-risk action'
    },
    1_500
  );

  assert.equal(approved.ok, true);
  if (!approved.ok) return;

  const consumed = store.consumeApprovalToken({ changeId: 'chg-1', approvalToken: approved.approvalToken }, 2_000);
  assert.equal(consumed.ok, true);
});

test('self approval is forbidden', () => {
  const store = new ChangeApprovalStore();

  store.createApprovalRequest({
    changeId: 'chg-2',
    targetType: 'legal_resolve',
    reason: 'legal request needs dual control approval',
    requestedByUserId: 'same-admin'
  });

  const approved = store.approveChange({
    changeId: 'chg-2',
    approvedByUserId: 'same-admin',
    reason: 'trying to self approve should fail'
  });

  assert.deepEqual(approved, {
    ok: false,
    code: 'FORBIDDEN',
    reason: 'self_approval_not_allowed'
  });
});

test('approval token reuse returns unauthorized', () => {
  const store = new ChangeApprovalStore();

  store.createApprovalRequest({
    changeId: 'chg-3',
    targetType: 'queue_replay',
    reason: 'replay over 50 dlq jobs needs dual control',
    requestedByUserId: 'requester-1'
  }, 1_000);

  const approved = store.approveChange(
    {
      changeId: 'chg-3',
      approvedByUserId: 'approver-1',
      reason: 'approved by second admin with incident context'
    },
    1_100
  );

  assert.equal(approved.ok, true);
  if (!approved.ok) return;

  const first = store.consumeApprovalToken({ changeId: 'chg-3', approvalToken: approved.approvalToken }, 1_200);
  assert.equal(first.ok, true);

  const replay = store.consumeApprovalToken({ changeId: 'chg-3', approvalToken: approved.approvalToken }, 1_300);
  assert.deepEqual(replay, {
    ok: false,
    code: 'UNAUTHORIZED',
    reason: 'approval_token_reused'
  });
});

test('invalid approval token is rejected distinctly from expiry', () => {
  const store = new ChangeApprovalStore(1_000);

  store.createApprovalRequest({
    changeId: 'chg-4',
    targetType: 'queue_pause_resume',
    reason: 'pause queue for emergency investigation window',
    requestedByUserId: 'requester-2'
  }, 1_000);

  const approved = store.approveChange(
    {
      changeId: 'chg-4',
      approvedByUserId: 'approver-2',
      reason: 'dual control approved for temporary queue pause'
    },
    1_100
  );

  assert.equal(approved.ok, true);
  if (!approved.ok) return;

  const consumed = store.consumeApprovalToken({ changeId: 'chg-4', approvalToken: 'not-the-issued-token' }, 1_200);
  assert.deepEqual(consumed, {
    ok: false,
    code: 'UNAUTHORIZED',
    reason: 'approval_token_invalid'
  });
});

test('expired approval token is rejected and cleared from the record', () => {
  const store = new ChangeApprovalStore(1_000);

  store.createApprovalRequest({
    changeId: 'chg-4-expired',
    targetType: 'queue_pause_resume',
    reason: 'pause queue for emergency investigation window',
    requestedByUserId: 'requester-2'
  }, 1_000);

  const approved = store.approveChange(
    {
      changeId: 'chg-4-expired',
      approvedByUserId: 'approver-2',
      reason: 'dual control approved for temporary queue pause'
    },
    1_100
  );

  assert.equal(approved.ok, true);
  if (!approved.ok) return;

  const consumed = store.consumeApprovalToken({ changeId: 'chg-4-expired', approvalToken: approved.approvalToken }, 2_200);
  assert.deepEqual(consumed, {
    ok: false,
    code: 'UNAUTHORIZED',
    reason: 'approval_token_expired'
  });

  const tokenIndexSize = (store as unknown as { approvalTokenToChangeId: Map<string, string> }).approvalTokenToChangeId.size;
  assert.equal(tokenIndexSize, 0);

  const record = store.get('chg-4-expired', 2_200);
  assert.equal(record?.status, 'expired');
  assert.equal(record?.approvalTokenHash, undefined);
  assert.equal(record?.approvalTokenExpiresAtMs, undefined);
});

test('target mismatch does not consume a valid approval token', () => {
  const store = new ChangeApprovalStore();

  store.createApprovalRequest({
    changeId: 'chg-target-mismatch',
    targetType: 'user_delete',
    targetId: 'user-1',
    reason: 'delete request requires exact target binding',
    requestedByUserId: 'requester-target'
  }, 1_000);

  const approved = store.approveChange(
    {
      changeId: 'chg-target-mismatch',
      approvedByUserId: 'approver-target',
      reason: 'second admin approves exact user delete target'
    },
    1_100
  );

  assert.equal(approved.ok, true);
  if (!approved.ok) return;

  const mismatch = store.consumeApprovalToken(
    {
      changeId: 'chg-target-mismatch',
      approvalToken: approved.approvalToken,
      targetType: 'user_delete',
      targetId: 'user-2'
    },
    1_200
  );
  assert.deepEqual(mismatch, {
    ok: false,
    code: 'INVALID_STATE_TRANSITION',
    reason: 'approval_target_mismatch'
  });

  const recordAfterMismatch = store.get('chg-target-mismatch', 1_200);
  assert.equal(recordAfterMismatch?.status, 'approved');

  const consumed = store.consumeApprovalToken(
    {
      changeId: 'chg-target-mismatch',
      approvalToken: approved.approvalToken,
      targetType: 'user_delete',
      targetId: 'user-1'
    },
    1_300
  );
  assert.equal(consumed.ok, true);
});

test('expired pending request cannot be approved', () => {
  const store = new ChangeApprovalStore(1_000);

  store.createApprovalRequest({
    changeId: 'chg-5',
    targetType: 'legal_resolve',
    reason: 'legal decision requires second approver sign-off',
    requestedByUserId: 'requester-3'
  }, 1_000);

  const approved = store.approveChange(
    {
      changeId: 'chg-5',
      approvedByUserId: 'approver-3',
      reason: 'attempting approval after request TTL should fail'
    },
    2_100
  );

  assert.deepEqual(approved, {
    ok: false,
    code: 'INVALID_STATE_TRANSITION',
    reason: 'change_expired'
  });
});

test('can recreate approval request after previous request expired', () => {
  const store = new ChangeApprovalStore(1_000);

  const first = store.createApprovalRequest({
    changeId: 'chg-6',
    targetType: 'queue_replay',
    reason: 'first request for replay window confirmation',
    requestedByUserId: 'requester-4'
  }, 1_000);
  assert.equal(first.ok, true);

  const second = store.createApprovalRequest({
    changeId: 'chg-6',
    targetType: 'queue_replay',
    reason: 'reissued request after original approval window expired',
    requestedByUserId: 'requester-4'
  }, 2_100);

  assert.equal(second.ok, true);
});

test('unknown change id returns resource_not_found reason', () => {
  const store = new ChangeApprovalStore();

  const consumed = store.consumeApprovalToken({ changeId: 'missing-change', approvalToken: 'any-token' });
  assert.deepEqual(consumed, {
    ok: false,
    code: 'RESOURCE_NOT_FOUND',
    reason: 'approval_change_not_found'
  });
});
