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

const adminToken = `Bearer ${Buffer.from(
  JSON.stringify({ sessionId: 'admin-session', userId: '00000000-0000-0000-0000-0000000000aa' })
).toString('base64url')}`;

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('legal request create/list/resolve flow works for privacy officer admin with dual control', async () => {
  const createResponse = await fetch(`${baseUrl}/api/v1/admin/legal-requests`, {
    method: 'POST',
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      requestType: 'privacy_request',
      requester: 'privacy@example.com',
      targetType: 'user',
      targetId: '11111111-1111-4111-8111-111111111111',
      note: 'user requested erasure',
      reason: 'GDPR erasure request from verified account holder'
    })
  });

  assert.equal(createResponse.status, 201);
  const createBody = (await createResponse.json()) as {
    data: { id: string; status: string; dueAt: string | null; updatedAt: string; auditId: string };
  };
  assert.equal(createBody.data.status, 'received');
  assert.ok(createBody.data.dueAt);
  assert.ok(createBody.data.updatedAt);
  assert.ok(createBody.data.auditId);

  const listResponse = await fetch(`${baseUrl}/api/v1/admin/legal-requests?status=received&requestType=privacy_request`, {
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true'
    }
  });

  assert.equal(listResponse.status, 200);
  const listBody = (await listResponse.json()) as {
    data: { items: Array<{ id: string; status: string; requestType: string }> };
  };
  assert.ok(listBody.data.items.some((item) => item.id === createBody.data.id));

  await fetch(`${baseUrl}/api/v1/admin/changes/legal-resolve-${createBody.data.id}/approval-request`, {
    method: 'POST',
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'legal_resolve',
      targetId: createBody.data.id,
      reason: 'legal resolution needs second-admin confirmation'
    })
  });

  const approverToken = `Bearer ${Buffer.from(
    JSON.stringify({ sessionId: 'approver-session', userId: '00000000-0000-0000-0000-0000000000bb' })
  ).toString('base64url')}`;
  const approveResponse = await fetch(`${baseUrl}/api/v1/admin/changes/legal-resolve-${createBody.data.id}/approve`, {
    method: 'POST',
    headers: {
      authorization: approverToken,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'approved by a second admin for legal resolution' })
  });
  assert.equal(approveResponse.status, 200);
  const approveBody = (await approveResponse.json()) as { data: { approvalToken: string } };

  const resolveResponse = await fetch(`${baseUrl}/api/v1/admin/legal-requests/${createBody.data.id}/resolve`, {
    method: 'POST',
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'x-change-id': `legal-resolve-${createBody.data.id}`,
      'x-approval-token': approveBody.data.approvalToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      status: 'resolved',
      note: 'erasure completed',
      reason: 'validated request and completed processing'
    })
  });

  assert.equal(resolveResponse.status, 200);
  const resolveBody = (await resolveResponse.json()) as {
    data: { id: string; status: string; handledByUserId: string; updatedAt: string; auditId: string };
  };
  assert.equal(resolveBody.data.id, createBody.data.id);
  assert.equal(resolveBody.data.status, 'resolved');
  assert.equal(resolveBody.data.handledByUserId, '00000000-0000-0000-0000-0000000000aa');
  assert.ok(resolveBody.data.updatedAt);
  assert.ok(resolveBody.data.auditId);
});

test('legal request resolve requires dual-control approval headers', async () => {
  const createResponse = await fetch(`${baseUrl}/api/v1/admin/legal-requests`, {
    method: 'POST',
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      requestType: 'privacy_request',
      requester: 'dual-control@example.com',
      targetType: 'user',
      targetId: '11111111-1111-4111-8111-111111111118',
      note: 'needs dual control before resolution',
      reason: 'Privacy request requiring dual control approval'
    })
  });
  assert.equal(createResponse.status, 201);
  const createBody = (await createResponse.json()) as { data: { id: string } };

  const resolveResponse = await fetch(`${baseUrl}/api/v1/admin/legal-requests/${createBody.data.id}/resolve`, {
    method: 'POST',
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      status: 'resolved',
      note: 'should fail before state mutates',
      reason: 'missing second-admin approval should block legal resolve'
    })
  });

  assert.equal(resolveResponse.status, 412);
  const resolveBody = (await resolveResponse.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(resolveBody.error.code, 'PRECONDITION_REQUIRED');
  assert.equal(resolveBody.error.details?.reason, 'dual_control_required');
});

test('legal request endpoints deny non-privacy-officer admin', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/legal-requests`, {
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'false'
    }
  });

  assert.equal(response.status, 403);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'FORBIDDEN');
});

test('legal request cursor rejects filter mismatch when requestType changes', async () => {
  for (let i = 0; i < 2; i += 1) {
    const create = await fetch(`${baseUrl}/api/v1/admin/legal-requests`, {
      method: 'POST',
      headers: {
        authorization: adminToken,
        'x-actor-role': 'ADMIN',
        'x-privacy-officer': 'true',
        'x-confirm-action': 'true',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        requestType: 'privacy_request',
        requester: `privacy-${i}@example.com`,
        targetType: 'user',
        targetId: `11111111-1111-4111-8111-11111111111${i}`,
        note: 'cursor mismatch setup request',
        reason: 'Privacy request for cursor mismatch testing'
      })
    });
    assert.equal(create.status, 201);
  }

  const first = await fetch(`${baseUrl}/api/v1/admin/legal-requests?status=received&requestType=privacy_request&limit=1`, {
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true'
    }
  });

  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(
    `${baseUrl}/api/v1/admin/legal-requests?status=received&requestType=dmca&cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: adminToken,
        'x-actor-role': 'ADMIN',
        'x-privacy-officer': 'true'
      }
    }
  );

  assert.equal(second.status, 400);
  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('legal request cursor rejects endpoint mismatch when reused on admin reports', async () => {
  const create = await fetch(`${baseUrl}/api/v1/admin/legal-requests`, {
    method: 'POST',
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      requestType: 'privacy_request',
      requester: 'endpoint-mismatch@example.com',
      targetType: 'user',
      targetId: '11111111-1111-4111-8111-111111111119',
      note: 'cursor endpoint mismatch setup request',
      reason: 'Privacy request for endpoint mismatch testing'
    })
  });
  assert.equal(create.status, 201);

  const first = await fetch(`${baseUrl}/api/v1/admin/legal-requests?status=received&requestType=privacy_request&limit=1`, {
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true'
    }
  });
  assert.equal(first.status, 200);

  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(`${baseUrl}/api/v1/admin/reports?cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`, {
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true'
    }
  });
  assert.equal(second.status, 400);

  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_endpoint_mismatch');
});

test('legal request cursor is reproducible for identical cursor replay', async () => {
  for (let i = 0; i < 2; i += 1) {
    const create = await fetch(`${baseUrl}/api/v1/admin/legal-requests`, {
      method: 'POST',
      headers: {
        authorization: adminToken,
        'x-actor-role': 'ADMIN',
        'x-privacy-officer': 'true',
        'x-confirm-action': 'true',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        requestType: 'dmca',
        requester: `dmca-${i}@example.com`,
        targetType: 'match',
        targetId: `21111111-1111-4111-8111-11111111111${i}`,
        note: 'cursor replay setup request',
        reason: 'DMCA takedown request for cursor replay testing'
      })
    });
    assert.equal(create.status, 201);
  }

  const first = await fetch(`${baseUrl}/api/v1/admin/legal-requests?status=received&requestType=dmca&limit=1`, {
    headers: {
      authorization: adminToken,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true'
    }
  });
  assert.equal(first.status, 200);

  const firstBody = (await first.json()) as {
    meta: { nextCursor: string | null };
    data: { items: Array<{ id: string }> };
  };
  assert.ok(firstBody.meta.nextCursor);

  const cursor = firstBody.meta.nextCursor!;

  const replayA = await fetch(
    `${baseUrl}/api/v1/admin/legal-requests?status=received&requestType=dmca&cursor=${encodeURIComponent(cursor)}&limit=1`,
    {
      headers: {
        authorization: adminToken,
        'x-actor-role': 'ADMIN',
        'x-privacy-officer': 'true'
      }
    }
  );
  const replayB = await fetch(
    `${baseUrl}/api/v1/admin/legal-requests?status=received&requestType=dmca&cursor=${encodeURIComponent(cursor)}&limit=1`,
    {
      headers: {
        authorization: adminToken,
        'x-actor-role': 'ADMIN',
        'x-privacy-officer': 'true'
      }
    }
  );

  assert.equal(replayA.status, 200);
  assert.equal(replayB.status, 200);

  const replayBodyA = (await replayA.json()) as { data: { items: Array<{ id: string }> } };
  const replayBodyB = (await replayB.json()) as { data: { items: Array<{ id: string }> } };

  assert.deepEqual(
    replayBodyA.data.items.map((item) => item.id),
    replayBodyB.data.items.map((item) => item.id)
  );
});
