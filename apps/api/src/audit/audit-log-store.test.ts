import test from 'node:test';
import assert from 'node:assert/strict';
import { AuditLogStore } from './audit-log-store.js';

test('append stores audit record when required metadata is present', () => {
  const store = new AuditLogStore();

  store.append({
    id: 'audit-1',
    targetType: 'report',
    targetId: 'report-1',
    action: 'hide',
    createdAt: '2026-03-05T00:00:00.000Z',
    metadata: {
      requestId: 'req-1',
      traceId: 'trace-1',
      actorRole: 'MODERATOR',
      reason: 'decision reviewed with sufficient evidence',
      before: { status: 'open' },
      after: { status: 'action_taken' }
    }
  });

  assert.equal(store.list().length, 1);
});

test('append rejects invalid metadata', () => {
  const store = new AuditLogStore();

  assert.throws(
    () =>
      store.append({
        id: 'audit-2',
        targetType: 'user',
        targetId: 'user-1',
        action: 'suspend_user',
        createdAt: '2026-03-05T00:00:00.000Z',
        metadata: {
          requestId: '',
          traceId: 'trace-1',
          actorRole: 'ADMIN',
          reason: 'too short'
        }
      }),
    /invalid_audit_metadata_required_fields/
  );
});
