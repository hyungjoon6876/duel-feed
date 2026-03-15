import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSupportedJobVersion,
  matchEvaluationJobSchema,
  notificationDeliveryJobSchema,
  reportTriageJobSchema
} from '../index.js';

test('supported job versions', () => {
  assert.equal(isSupportedJobVersion(1), true);
  assert.equal(isSupportedJobVersion(2), false);
});

test('match evaluation job schema validates required fields', () => {
  const parsed = matchEvaluationJobSchema.parse({
    jobVersion: 1,
    matchId: '1aa1fe2d-cc09-4d33-bf8b-f52e8d74f545',
    requestedBy: '90cbf2ba-bf89-4236-8fdf-5e3ebf286e6a',
    requestedAt: '2026-03-01T00:00:00.000Z',
    source: 'create_match',
    idempotencyKey: 'match:1aa1fe2d-cc09-4d33-bf8b-f52e8d74f545:eval:v1',
    traceId: 'a5f0de4b-eec5-4707-8887-5f5bcde34623',
    operationId: '95f584af-aee3-4250-8f17-a8eb95de628f',
    priority: 'normal'
  });

  assert.equal(parsed.jobVersion, 1);
});

test('report triage + notification queue schemas reject invalid payloads', () => {
  const triageResult = reportTriageJobSchema.safeParse({ jobVersion: 2 });
  assert.equal(triageResult.success, false);

  const notificationResult = notificationDeliveryJobSchema.safeParse({
    jobVersion: 1,
    eventId: 'not-a-uuid'
  });
  assert.equal(notificationResult.success, false);
});
