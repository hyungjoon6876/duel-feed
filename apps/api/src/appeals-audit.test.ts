import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { AuditLogStore } from './audit/audit-log-store.js';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = process.env.CURSOR_SIGNING_SECRET ?? 'd'.repeat(32);
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? 'integration-google-client';
process.env.GOOGLE_CALLBACK_URL =
  process.env.GOOGLE_CALLBACK_URL ?? 'https://duel-api.example.com/api/v1/auth/google/callback';
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://integration';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://integration';
process.env.QUEUE_PREFIX = process.env.QUEUE_PREFIX ?? 'duel';
process.env.QUEUE_ENV_SUFFIX = process.env.QUEUE_ENV_SUFFIX ?? 'dev';
process.env.AI_API_KEY = process.env.AI_API_KEY ?? 'integration-ai-key';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'x'.repeat(32);
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'y'.repeat(32);

const { createApiServer } = await import('./main.js');
const auditLogStore = new AuditLogStore();
const server = createApiServer({ auditLogStore });
await new Promise<void>((resolve) => server.listen(0, resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;

function makeToken(userId: string) {
  return `Bearer ${Buffer.from(JSON.stringify({ sessionId: `session-${userId}`, userId })).toString('base64url')}`;
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('appeal submission writes an appeal-targeted audit record', async () => {
  const response = await fetch(`${baseUrl}/api/v1/reports/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/appeal`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000001'),
      'content-type': 'application/json',
      'x-request-id': 'req-appeal-submit',
      'x-trace-id': 'trace-appeal-submit'
    },
    body: JSON.stringify({
      reason: 'Submit appeal audit trail should target the appeal entity directly.'
    })
  });

  assert.equal(response.status, 202);
  const body = (await response.json()) as { data: { appealId: string; auditId: string } };
  const record = auditLogStore.list().find((entry) => entry.id === body.data.auditId);
  assert.ok(record);
  assert.equal(record.targetType, 'appeal');
  assert.equal(record.targetId, body.data.appealId);
  assert.equal(record.action, 'appeal_submit');
  assert.equal(record.metadata.requestId, 'req-appeal-submit');
  assert.equal(record.metadata.traceId, 'trace-appeal-submit');
  assert.equal(record.metadata.after?.reportId, '94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1');
});

test('appeal review writes accepted/rejected audit actions against the appeal', async () => {
  const submit = await fetch(`${baseUrl}/api/v1/reports/4f4d57d3-f6eb-4f98-b4ad-678834f0ab71/appeal`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000001'),
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Prepare an appeal so admin review audit mapping can be verified end-to-end.'
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const review = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json',
      'x-request-id': 'req-appeal-review',
      'x-trace-id': 'trace-appeal-review'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accept this appeal so the audit record reflects an appeal-specific action.',
      evidenceUrls: ['https://example.com/evidence/appeal-review']
    })
  });

  assert.equal(review.status, 200);
  const body = (await review.json()) as { data: { appealId: string; auditId: string } };
  const record = [...auditLogStore.list()]
    .reverse()
    .find((entry) => entry.targetType === 'appeal' && entry.targetId === body.data.appealId && entry.action === 'appeal_accept');
  assert.ok(record);
  assert.equal(record.targetType, 'appeal');
  assert.equal(record.targetId, body.data.appealId);
  assert.equal(record.action, 'appeal_accept');
  assert.equal(record.metadata.requestId, 'req-appeal-review');
  assert.equal(record.metadata.traceId, 'trace-appeal-review');
  assert.equal(record.metadata.before?.reportStatus, 'escalated');
  assert.equal(record.metadata.after?.reportStatus, 'action_taken');
});
