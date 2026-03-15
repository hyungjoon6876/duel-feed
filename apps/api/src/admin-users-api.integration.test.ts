import { after, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = 'd'.repeat(32);
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? 'integration-google-client';
process.env.GOOGLE_CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL ?? 'https://duel-api.example.com/api/v1/auth/google/callback';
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

function makeToken(userId: string) {
  return Buffer.from(JSON.stringify({ sessionId: `sid-${userId}`, userId })).toString('base64url');
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('PATCH /admin/users/:id/status requires admin + confirm header', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000001/status`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'suspended', reason: 'suspend this user for repeated abuse reports' })
  });

  assert.equal(response.status, 412);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'PRECONDITION_REQUIRED');
  assert.equal(body.error.details?.reason, 'confirm_action_required');
});

test('PATCH /admin/users/:id/status updates status', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000001/status`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'suspended', reason: 'suspend this user for repeated abuse reports' })
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as { data: { id: string; status: string; auditId: string } };
  assert.equal(body.data.id, '00000000-0000-0000-0000-000000000001');
  assert.equal(body.data.status, 'suspended');
  assert.ok(body.data.auditId);
});

test('PATCH /admin/users/:id/status rejects whitespace-only reason', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000001/status`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ status: 'suspended', reason: '   ' })
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'missing_required_fields');
});

test('POST /admin/users/:id/delete enforces dual-control approval token', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000001/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'delete account by user request', hardDelete: false })
  });

  assert.equal(response.status, 412);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'PRECONDITION_REQUIRED');
  assert.equal(body.error.details?.reason, 'dual_control_required');
});

test('POST /admin/users/:id/delete returns clear error for unknown approval change id', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000001/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'x-change-id': 'missing-change-id',
      'x-approval-token': 'not-a-real-token',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'delete account by user request', hardDelete: false })
  });

  assert.equal(response.status, 404);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'RESOURCE_NOT_FOUND');
  assert.equal(body.error.details?.reason, 'approval_change_not_found');
});

test('POST /admin/users/:id/delete accepts trimmed dual-control headers', async () => {
  await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-trim/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'user_delete',
      targetId: '00000000-0000-0000-0000-000000000002',
      reason: 'trim header regression check for delete flow'
    })
  });

  const approveResponse = await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-trim/approve`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('second-admin')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'approve trim regression path' })
  });

  assert.equal(approveResponse.status, 200);
  const approveBody = (await approveResponse.json()) as { data: { approvalToken: string } };

  const deleteResponse = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000002/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'x-change-id': '  change-user-delete-trim  ',
      'x-approval-token': `  ${approveBody.data.approvalToken}  `,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'delete account by user request', hardDelete: false })
  });

  assert.equal(deleteResponse.status, 404);
  const deleteBody = (await deleteResponse.json()) as { error: { code: string; message: string; details?: { reason?: string } } };
  assert.equal(deleteBody.error.code, 'RESOURCE_NOT_FOUND');
  assert.equal(deleteBody.error.message, 'User not found');
});

test('POST /admin/users/:id/delete rejects approval token target mismatch before user lookup', async () => {
  await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-target-mismatch/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'user_delete',
      targetId: '00000000-0000-0000-0000-000000000001',
      reason: 'validate token cannot delete a different user id'
    })
  });

  const approveResponse = await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-target-mismatch/approve`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('second-admin')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'approve mismatch guard test for delete flow' })
  });

  assert.equal(approveResponse.status, 200);
  const approveBody = (await approveResponse.json()) as { data: { approvalToken: string } };

  const deleteResponse = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000099/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'x-change-id': 'change-user-delete-target-mismatch',
      'x-approval-token': approveBody.data.approvalToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'delete account by user request', hardDelete: false })
  });

  assert.equal(deleteResponse.status, 409);
  const deleteBody = (await deleteResponse.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(deleteBody.error.code, 'INVALID_STATE_TRANSITION');
  assert.equal(deleteBody.error.details?.reason, 'approval_target_mismatch');
});

test('POST /admin/users/:id/delete keeps approval token reusable after target mismatch', async () => {
  await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-target-mismatch-retry/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'user_delete',
      targetId: 'admin-user',
      reason: 'bind approval token to one exact user delete target only'
    })
  });

  const approveResponse = await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-target-mismatch-retry/approve`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('second-admin')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'approve retryable mismatch guard test for delete flow' })
  });

  assert.equal(approveResponse.status, 200);
  const approveBody = (await approveResponse.json()) as { data: { approvalToken: string } };

  const mismatchedDelete = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000099/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'x-change-id': 'change-user-delete-target-mismatch-retry',
      'x-approval-token': approveBody.data.approvalToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'attempt mismatched delete first', hardDelete: false })
  });

  assert.equal(mismatchedDelete.status, 409);

  const retryDelete = await fetch(`${baseUrl}/api/v1/admin/users/admin-user/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'x-change-id': 'change-user-delete-target-mismatch-retry',
      'x-approval-token': approveBody.data.approvalToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'retry with the exact approved delete target', hardDelete: false })
  });

  assert.equal(retryDelete.status, 202);
  const retryBody = (await retryDelete.json()) as {
    data: { id: string; status: string; operationId: string; auditId: string; updatedAt: string };
    meta?: { links?: { status?: string } };
  };
  assert.equal(retryBody.data.id, 'admin-user');
  assert.equal(retryBody.data.status, 'deleted');
  assert.match(retryBody.data.operationId, /^[0-9a-f-]{36}$/i);
  assert.match(retryBody.data.auditId, /^[0-9a-f-]{36}$/i);
  assert.match(retryBody.data.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(retryBody.meta?.links?.status, `/api/v1/operations/${retryBody.data.operationId}`);
});

test('POST /admin/users/:id/delete rejects invalid approval token before user lookup', async () => {
  await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-invalid-token/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'user_delete',
      targetId: '00000000-0000-0000-0000-000000000099',
      reason: 'validate invalid approval token stays distinct from replay and expiry'
    })
  });

  const approveResponse = await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-invalid-token/approve`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('second-admin')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'approve invalid token guard test for delete flow' })
  });

  assert.equal(approveResponse.status, 200);

  const invalidAttempt = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000099/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'x-change-id': 'change-user-delete-invalid-token',
      'x-approval-token': 'definitely-not-the-issued-token',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'delete account by user request', hardDelete: false })
  });

  assert.equal(invalidAttempt.status, 401);
  const body = (await invalidAttempt.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'UNAUTHORIZED');
  assert.equal(body.error.details?.reason, 'approval_token_invalid');
});

test('POST /admin/users/:id/delete rejects expired approval token before user lookup', async () => {
  const originalDateNow = Date.now;

  try {
    Date.now = () => 1_000;

    await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-expired/approval-request`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${makeToken('admin-user')}`,
        'x-confirm-action': 'true',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        targetType: 'user_delete',
        targetId: '00000000-0000-0000-0000-000000000099',
        reason: 'validate expired approval token stays distinct from invalid and replay'
      })
    });

    const approveResponse = await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-expired/approve`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${makeToken('second-admin')}`,
        'x-confirm-action': 'true',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ reason: 'approve expiry guard test for delete flow' })
    });

    assert.equal(approveResponse.status, 200);
    const approveBody = (await approveResponse.json()) as { data: { approvalToken: string } };

    Date.now = () => 1_801_001;

    const expiredAttempt = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000099/delete`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${makeToken('admin-user')}`,
        'x-actor-role': 'ADMIN',
        'x-privacy-officer': 'true',
        'x-confirm-action': 'true',
        'x-change-id': 'change-user-delete-expired',
        'x-approval-token': approveBody.data.approvalToken,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ reason: 'delete account by user request', hardDelete: false })
    });

    assert.equal(expiredAttempt.status, 401);
    const body = (await expiredAttempt.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'APPROVAL_TOKEN_EXPIRED');
    assert.equal(body.error.details?.reason, 'approval_token_expired');
  } finally {
    Date.now = originalDateNow;
  }
});

test('POST /admin/users/:id/delete rejects approval token reuse before user lookup', async () => {
  await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-reuse/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'user_delete',
      targetId: '00000000-0000-0000-0000-000000000099',
      reason: 'validate approval token replay protection on delete flow'
    })
  });

  const approveResponse = await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-reuse/approve`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('second-admin')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'approve replay guard test for delete flow' })
  });

  assert.equal(approveResponse.status, 200);
  const approveBody = (await approveResponse.json()) as { data: { approvalToken: string } };

  const headers = {
    authorization: `Bearer ${makeToken('admin-user')}`,
    'x-actor-role': 'ADMIN',
    'x-privacy-officer': 'true',
    'x-confirm-action': 'true',
    'x-change-id': 'change-user-delete-reuse',
    'x-approval-token': approveBody.data.approvalToken,
    'content-type': 'application/json'
  };

  const firstAttempt = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000099/delete`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason: 'delete account by user request', hardDelete: false })
  });
  assert.equal(firstAttempt.status, 404);

  const secondAttempt = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000099/delete`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason: 'delete account by user request', hardDelete: false })
  });

  assert.equal(secondAttempt.status, 401);
  const body = (await secondAttempt.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'APPROVAL_TOKEN_REUSED');
  assert.equal(body.error.details?.reason, 'approval_token_reused');
});

test('POST /admin/users/:id/delete rejects whitespace-only reason after token validation', async () => {
  await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-whitespace/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'user_delete',
      targetId: '00000000-0000-0000-0000-000000000001',
      reason: 'need dual control before deleting user account'
    })
  });

  const approveResponse = await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete-whitespace/approve`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('second-admin')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'approved by second admin for whitespace validation' })
  });

  assert.equal(approveResponse.status, 200);
  const approveBody = (await approveResponse.json()) as { data: { approvalToken: string } };

  const deleteResponse = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000001/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'x-change-id': 'change-user-delete-whitespace',
      'x-approval-token': approveBody.data.approvalToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: '   ', hardDelete: false })
  });

  assert.equal(deleteResponse.status, 400);
  const deleteBody = (await deleteResponse.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(deleteBody.error.code, 'VALIDATION_ERROR');
  assert.equal(deleteBody.error.details?.reason, 'missing_required_fields');
});

test('POST /admin/users/:id/delete anonymizes user after approval token', async () => {
  await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete/approval-request`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'user_delete',
      targetId: '00000000-0000-0000-0000-000000000001',
      reason: 'need dual control before deleting user account'
    })
  });

  const approveResponse = await fetch(`${baseUrl}/api/v1/admin/changes/change-user-delete/approve`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('second-admin')}`,
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'approved by second admin for compliance workflow' })
  });

  assert.equal(approveResponse.status, 200);
  const approveBody = (await approveResponse.json()) as { data: { approvalToken: string } };

  const deleteResponse = await fetch(`${baseUrl}/api/v1/admin/users/00000000-0000-0000-0000-000000000001/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`,
      'x-actor-role': 'ADMIN',
      'x-privacy-officer': 'true',
      'x-confirm-action': 'true',
      'x-change-id': 'change-user-delete',
      'x-approval-token': approveBody.data.approvalToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ reason: 'delete account by user request', hardDelete: false })
  });

  assert.equal(deleteResponse.status, 202);
  const deleteBody = (await deleteResponse.json()) as {
    data: {
      id: string;
      status: string;
      updatedAt: string;
      operationId: string;
      auditId: string;
      piiAnonymized: boolean;
      piiAnonymizedFields: string[];
    };
    meta?: { links?: { status?: string } };
  };
  assert.equal(deleteBody.data.id, '00000000-0000-0000-0000-000000000001');
  assert.equal(deleteBody.data.status, 'deleted');
  assert.match(deleteBody.data.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(deleteBody.data.operationId, /^[0-9a-f-]{36}$/i);
  assert.match(deleteBody.data.auditId, /^[0-9a-f-]{36}$/i);
  assert.equal(deleteBody.meta?.links?.status, `/api/v1/operations/${deleteBody.data.operationId}`);
  assert.equal(deleteBody.data.piiAnonymized, true);
  assert.deepEqual(deleteBody.data.piiAnonymizedFields, ['email', 'displayName', 'oauthSubject']);

  const meResponse = await fetch(`${baseUrl}/api/v1/me`, {
    headers: {
      authorization: `Bearer ${makeToken('00000000-0000-0000-0000-000000000001')}`
    }
  });
  assert.equal(meResponse.status, 200);
  const meBody = (await meResponse.json()) as { data: { email: string; displayName: string; status: string } };
  assert.equal(meBody.data.status, 'deleted');
  assert.ok(meBody.data.email.endsWith('@deleted.local'));
  assert.ok(meBody.data.displayName.startsWith('deleted-user-'));
});
