import { after, test } from 'node:test';
import assert from 'node:assert/strict';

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
const server = createApiServer();
await new Promise<void>((resolve) => server.listen(0, resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;

const subjectToken = `Bearer ${Buffer.from(
  JSON.stringify({ sessionId: 'user-session', userId: '00000000-0000-0000-0000-000000000001' })
).toString('base64url')}`;

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('submit appeal for actionable report returns queued operation that can be polled', async () => {
  const reportId = '94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1';
  const response = await fetch(`${baseUrl}/api/v1/reports/${reportId}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'I want to appeal because the action was applied without enough context.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/1']
    })
  });

  assert.equal(response.status, 202);
  const body = (await response.json()) as {
    data: { appealId: string; reportId: string; status: string; operationId: string; auditId: string };
    meta: { links: { status: string } };
  };
  assert.equal(body.data.reportId, reportId);
  assert.equal(body.data.status, 'escalated');
  assert.ok(body.data.appealId);
  assert.ok(body.data.operationId);
  assert.ok(body.data.auditId);
  assert.equal(body.meta.links.status, `/api/v1/operations/${body.data.operationId}`);

  const operationResponse = await fetch(`${baseUrl}${body.meta.links.status}`, {
    headers: {
      authorization: subjectToken
    }
  });

  assert.equal(operationResponse.status, 200);
  const operationBody = (await operationResponse.json()) as {
    data: { operationType: string; status: string; progress: number; result: { reportId: string; appealStatus: string } };
  };
  assert.equal(operationBody.data.operationType, 'appeal_review');
  assert.equal(operationBody.data.status, 'queued');
  assert.equal(operationBody.data.progress, 0);
  assert.equal(operationBody.data.result.reportId, reportId);
  assert.equal(operationBody.data.result.appealStatus, 'submitted');
});

test('appellant can fetch submitted appeal detail by report id', async () => {
  const reportId = '4f4d57d3-f6eb-4f98-b4ad-678834f0ab71';
  const submitResponse = await fetch(`${baseUrl}/api/v1/reports/${reportId}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Please let me review the appeal status from the report detail screen.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/self-status']
    })
  });

  assert.equal(submitResponse.status, 202);
  const submitBody = (await submitResponse.json()) as {
    data: { appealId: string; operationId: string; auditId: string };
    meta: { links: { status: string } };
  };

  const detailResponse = await fetch(`${baseUrl}/api/v1/reports/${reportId}/appeal`, {
    headers: {
      authorization: subjectToken
    }
  });

  assert.equal(detailResponse.status, 200);
  const detailBody = (await detailResponse.json()) as {
    data: {
      appealId: string;
      reportId: string;
      status: string;
      operationId: string;
      submitAuditId: string;
      reviewedAt: string | null;
      reviewAction: string | null;
      reviewNote: string | null;
      reviewAuditId: string | null;
      sourceReportStatus: string;
      reportStatus: string;
    };
    meta: { links: { status: string } };
  };

  assert.equal(detailBody.data.appealId, submitBody.data.appealId);
  assert.equal(detailBody.data.reportId, reportId);
  assert.equal(detailBody.data.status, 'submitted');
  assert.equal(detailBody.data.operationId, submitBody.data.operationId);
  assert.equal(detailBody.data.submitAuditId, submitBody.data.auditId);
  assert.equal(detailBody.data.reviewedAt, null);
  assert.equal(detailBody.data.reviewAction, null);
  assert.equal(detailBody.data.reviewNote, null);
  assert.equal(detailBody.data.reviewAuditId, null);
  assert.equal(detailBody.data.sourceReportStatus, 'action_taken');
  assert.equal(detailBody.data.reportStatus, 'escalated');
  assert.equal(detailBody.meta.links.status, submitBody.meta.links.status);
});

test('appellant detail reflects reviewed appeal status and current report status', async () => {
  const subjectToken = `Bearer ${Buffer.from(
    JSON.stringify({ sessionId: 'user-session-review', userId: '00000000-0000-0000-0000-000000000001' })
  ).toString('base64url')}`;
  const reportId = '94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1';
  const submitResponse = await fetch(`${baseUrl}/api/v1/reports/${reportId}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Show the final review outcome back on the user-facing appeal detail view.'
    })
  });

  assert.equal(submitResponse.status, 202);
  const submitBody = (await submitResponse.json()) as { data: { appealId: string; auditId: string } };

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${Buffer.from(
        JSON.stringify({ sessionId: 'admin-session-review', userId: '00000000-0000-0000-0000-000000000777' })
      ).toString('base64url')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'rejected',
      note: 'Appeal rejected after validating the original moderation outcome again.'
    })
  });
  assert.equal(reviewResponse.status, 200);
  const reviewBody = (await reviewResponse.json()) as { data: { auditId: string } };

  const detailResponse = await fetch(`${baseUrl}/api/v1/reports/${reportId}/appeal`, {
    headers: {
      authorization: subjectToken
    }
  });

  assert.equal(detailResponse.status, 200);
  const detailBody = (await detailResponse.json()) as {
    data: {
      status: string;
      submitAuditId: string;
      reviewAction: string | null;
      reviewNote: string | null;
      reviewEvidenceUrls: string[];
      reviewedAt: string | null;
      reviewAuditId: string | null;
      sourceReportStatus: string;
      reportStatus: string;
    };
  };

  assert.equal(detailBody.data.status, 'rejected');
  assert.equal(detailBody.data.submitAuditId, submitBody.data.auditId);
  assert.equal(detailBody.data.reviewAction, 'none');
  assert.deepEqual(detailBody.data.reviewEvidenceUrls, []);
  assert.equal(detailBody.data.reviewAuditId, reviewBody.data.auditId);
  assert.match(detailBody.data.reviewNote ?? '', /rejected/i);
  assert.ok(detailBody.data.reviewedAt);
  assert.equal(detailBody.data.sourceReportStatus, 'action_taken');
  assert.equal(detailBody.data.reportStatus, 'action_taken');
});

test('duplicate appeal for same report and user is rejected', async () => {
  const response = await fetch(`${baseUrl}/api/v1/reports/4f4d57d3-f6eb-4f98-b4ad-678834f0ab71/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Please review my case again with additional context and attached evidence.'
    })
  });

  assert.equal(response.status, 409);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'APPEAL_ALREADY_SUBMITTED');
});

test('character report appeal is limited to the character owner via resolved subjectUserId', async () => {
  const createReportResponse = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${Buffer.from(
        JSON.stringify({ sessionId: 'character-reporter', userId: '00000000-0000-0000-0000-000000000099' })
      ).toString('base64url')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'character',
      targetId: '11111111-aaaa-4a7f-b6ef-f3db6af7ba20',
      type: 'other',
      reason: 'Character moderation decision should remain appealable only by the owner.'
    })
  });

  assert.equal(createReportResponse.status, 201);
  const created = (await createReportResponse.json()) as { data: { id: string } };

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${created.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${Buffer.from(
        JSON.stringify({ sessionId: 'character-admin', userId: '00000000-0000-0000-0000-000000000777' })
      ).toString('base64url')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'archive',
      note: 'Resolve the character report before checking appeal ownership enforcement.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/character-owner']
    })
  });
  assert.equal(reviewResponse.status, 200);

  const forbiddenAppeal = await fetch(`${baseUrl}/api/v1/reports/${created.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${Buffer.from(
        JSON.stringify({ sessionId: 'non-owner-user', userId: '00000000-0000-0000-0000-000000000123' })
      ).toString('base64url')}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Non-owner should not be able to appeal this character moderation action.'
    })
  });

  assert.equal(forbiddenAppeal.status, 403);
  const forbiddenBody = (await forbiddenAppeal.json()) as { error: { code: string } };
  assert.equal(forbiddenBody.error.code, 'FORBIDDEN');

  const ownerAppeal = await fetch(`${baseUrl}/api/v1/reports/${created.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Character owner can still submit the appeal after subject resolution is enforced.'
    })
  });

  assert.equal(ownerAppeal.status, 202);
});

test('appeal on non-terminal report is blocked with INVALID_STATE_TRANSITION', async () => {
  const createReportResponse = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '11111111-1111-4111-8111-111111111111',
      type: 'spam',
      reason: 'This is a spam comment with repeated promotional links.'
    })
  });

  assert.equal(createReportResponse.status, 201);
  const created = (await createReportResponse.json()) as { data: { id: string } };

  const appealResponse = await fetch(`${baseUrl}/api/v1/reports/${created.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'I still want to appeal this but it should be blocked by status.'
    })
  });

  assert.equal(appealResponse.status, 409);
  const body = (await appealResponse.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'INVALID_STATE_TRANSITION');
});
