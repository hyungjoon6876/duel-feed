import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeCursor } from '@duel-feed/types';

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
const { OperationStore } = await import('./operations/operation-store.js');
const server = createApiServer();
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

test('admin can list appeals with status/report filters and cursor pagination', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const firstSubmit = await fetch(`${baseUrl}/api/v1/reports/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'First appeal for list endpoint pagination and filtering coverage.'
    })
  });
  assert.equal(firstSubmit.status, 202);
  const firstBody = (await firstSubmit.json()) as { data: { appealId: string } };

  const secondReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20',
      type: 'spam',
      reason: 'Create a separate actionable report so we can seed a reviewed appeal row.'
    })
  });
  assert.equal(secondReport.status, 201);
  const secondReportBody = (await secondReport.json()) as { data: { id: string } };

  const secondReview = await fetch(`${baseUrl}/api/v1/admin/reports/${secondReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close seeded report before appeal list test.',
      evidenceUrls: ['https://evidence.example.com/admin-appeals-list-seed']
    })
  });
  assert.equal(secondReview.status, 200);

  const secondSubmit = await fetch(`${baseUrl}/api/v1/reports/${secondReportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Second appeal that will be accepted for filtered admin listing.',
      evidenceUrls: ['https://evidence.example.com/admin-appeals-submit-proof']
    })
  });
  assert.equal(secondSubmit.status, 202);
  const secondBody = (await secondSubmit.json()) as { data: { appealId: string; operationId: string; auditId: string } };

  const accepted = await fetch(`${baseUrl}/api/v1/admin/appeals/${secondBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accept the second appeal so the list filter can isolate reviewed rows.',
      evidenceUrls: ['https://evidence.example.com/admin-appeals-list-review']
    })
  });
  assert.equal(accepted.status, 200);

  const page1 = await fetch(`${baseUrl}/api/v1/admin/appeals?limit=1`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(page1.status, 200);
  const page1Body = (await page1.json()) as { data: { items: Array<{ appealId: string; id: string; createdAt: string }>; limit: number }; meta: { nextCursor: string | null } };
  assert.equal(page1Body.data.items.length, 1);
  assert.equal(page1Body.data.items[0]?.id, page1Body.data.items[0]?.appealId);
  assert.equal(page1Body.data.limit, 1);
  assert.ok(page1Body.meta.nextCursor);

  const page2 = await fetch(`${baseUrl}/api/v1/admin/appeals?limit=1&cursor=${encodeURIComponent(page1Body.meta.nextCursor!)}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(page2.status, 200);
  const page2Body = (await page2.json()) as { data: { items: Array<{ appealId: string; id: string }> } };
  assert.equal(page2Body.data.items.length, 1);
  assert.equal(page2Body.data.items[0]?.id, page2Body.data.items[0]?.appealId);
  assert.notEqual(page2Body.data.items[0]?.appealId, page1Body.data.items[0]?.appealId);

  const submittedOnly = await fetch(`${baseUrl}/api/v1/admin/appeals?status=submitted&reportStatus=escalated&sourceStatus=action_taken`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(submittedOnly.status, 200);
  const submittedBody = (await submittedOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        id: string;
        status: string;
        reviewDecision: string | null;
        reviewStatus: string | null;
        reviewState: string | null;
        reportStatus: string | null;
        sourceReportStatus: string;
        reportResolvedAt: string | null;
        submitAuditId: string;
        reviewedByUserId: string | null;
        reviewAuditId: string | null;
        reviewNote: string | null;
      }>;
    };
  };
  assert.ok(submittedBody.data.items.some((item) => item.appealId === firstBody.data.appealId));
  assert.ok(submittedBody.data.items.every((item) => item.id === item.appealId));
  assert.ok(submittedBody.data.items.every((item) => item.status === 'submitted'));
  assert.ok(submittedBody.data.items.every((item) => item.reviewDecision === null));
  assert.ok(submittedBody.data.items.every((item) => item.reviewStatus === null));
  assert.ok(submittedBody.data.items.every((item) => item.reviewState === null));
  assert.ok(submittedBody.data.items.every((item) => item.reportStatus === 'escalated'));
  assert.ok(submittedBody.data.items.every((item) => item.sourceReportStatus === 'action_taken'));
  assert.ok(submittedBody.data.items.every((item) => item.submitAuditId.length > 0));
  assert.ok(submittedBody.data.items.every((item) => item.reportResolvedAt));
  assert.ok(submittedBody.data.items.every((item) => item.reviewedByUserId === null));
  assert.ok(submittedBody.data.items.every((item) => item.reviewAuditId === null));
  assert.ok(submittedBody.data.items.every((item) => item.reviewNote === null));

  const acceptedOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&appealId=${secondBody.data.appealId}&reportStatus=action_taken&reportTargetType=match&reportTargetId=eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20&reportType=spam&subjectUserId=00000000-0000-0000-0000-000000000001&reporterUserId=00000000-0000-0000-0000-000000000001&reviewAction=restore&reportId=${secondReportBody.data.id}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(acceptedOnly.status, 200);
  const acceptedBody = (await acceptedOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        id: string;
        reportId: string;
        operationId: string;
        reason: string;
        evidenceUrls: string[];
        status: string;
        reviewDecision: string | null;
        reviewStatus: string | null;
        reviewState: string | null;
        reportStatus: string | null;
        reportTargetType: string | null;
        reportTargetId: string | null;
        reportType: string | null;
        subjectUserId: string | null;
        reporterUserId: string | null;
        reportResolvedAt: string | null;
        reviewAction: string | null;
        reviewNote: string | null;
        submitAuditId: string;
        reviewedByUserId: string | null;
        reviewedById: string | null;
        reviewedByUser: string | null;
        reviewedBy: string | null;
        reviewerUserId: string | null;
        reviewerId: string | null;
        reviewerUser: string | null;
        reviewer: string | null;
        reviewUserId: string | null;
        reviewUser: string | null;
        latestReviewUserId: string | null;
        latestReviewUser: string | null;
        latestReviewReviewedUserId: string | null;
        latestReviewReviewedUser: string | null;
        latestReviewerUserId: string | null;
        latestReviewerUser: string | null;
        latestReviewedByUserId: string | null;
        latestReviewedByUser: string | null;
        latestReviewedUserId: string | null;
        latestReviewedUser: string | null;
        latestUserId: string | null;
        latestUser: string | null;
        reviewedAt: string | null;
        reviewed: string | null;
        reviewReviewedAt: string | null;
        reviewReviewed: string | null;
        latestReviewedAt: string | null;
        latestReviewed: string | null;
        latestReviewAt: string | null;
        latestReviewReviewedAt: string | null;
        latestReviewReviewed: string | null;
        latestReviewCreatedAt: string | null;
        latestReviewCreated: string | null;
        latestCreatedAt: string | null;
        latestCreated: string | null;
        latestReviewNote: string | null;
        latestReason: string | null;
        latestReviewDecision: string | null;
        latestReviewStatus: string | null;
        latestReviewState: string | null;
        reviewEvidenceUrls: string[];
        latestReviewEvidenceUrls: string[];
        latestEvidenceUrls: string[];
        reviewId: string | null;
        latestReviewId: string | null;
        auditId: string | null;
        reviewAuditId: string | null;
        reviewAudit: string | null;
        latestReviewAuditId: string | null;
        latestReviewAudit: string | null;
        latestAuditId: string | null;
        latestAudit: string | null;
      }>;
    };
  };
  assert.ok(acceptedBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(acceptedBody.data.items.every((item) => item.id === item.appealId));
  assert.ok(acceptedBody.data.items.every((item) => item.reportId === secondReportBody.data.id));
  assert.ok(acceptedBody.data.items.some((item) => item.operationId === secondBody.data.operationId));
  assert.ok(acceptedBody.data.items.every((item) => item.status === 'accepted'));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewDecision === 'accepted'));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewStatus === item.reviewDecision));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewState === item.reviewDecision));
  assert.ok(acceptedBody.data.items.every((item) => item.reason.includes('accepted for filtered admin listing')));
  assert.ok(
    acceptedBody.data.items.every((item) => item.evidenceUrls.includes('https://evidence.example.com/admin-appeals-submit-proof'))
  );
  assert.ok(acceptedBody.data.items.every((item) => item.reportStatus === 'action_taken'));
  assert.ok(acceptedBody.data.items.every((item) => item.reportTargetType === 'match'));
  assert.ok(acceptedBody.data.items.every((item) => item.reportTargetId === 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20'));
  assert.ok(acceptedBody.data.items.every((item) => item.reportType === 'spam'));
  assert.ok(acceptedBody.data.items.every((item) => item.subjectUserId === '00000000-0000-0000-0000-000000000001'));
  assert.ok(acceptedBody.data.items.every((item) => item.reporterUserId === '00000000-0000-0000-0000-000000000001'));
  assert.ok(acceptedBody.data.items.some((item) => item.reviewAction === 'restore'));
  assert.ok(acceptedBody.data.items.every((item) => item.submitAuditId.length > 0));
  assert.ok(acceptedBody.data.items.every((item) => item.reportResolvedAt));
  assert.ok(acceptedBody.data.items.some((item) => item.reviewNote?.includes('Accept the second appeal')));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewedById === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewedByUser === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewedBy === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewerUserId === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewerId === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewerUser === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewer === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewUserId === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewUser === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewUserId === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewUser === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewerUserId === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewerUser === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewedByUserId === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewedByUser === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewReviewedUserId === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewReviewedUser === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewedUserId === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewedUser === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestUserId === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestUser === item.reviewedByUserId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewed === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewReviewedAt === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewReviewed === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewedAt === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewed === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewAt === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewReviewedAt === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewReviewed === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewCreatedAt === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewCreated === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestCreatedAt === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestCreated === item.reviewedAt));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewNote === item.reviewNote));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReason === item.reviewNote));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewDecision === item.reviewDecision));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewStatus === item.reviewDecision));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewState === item.reviewDecision));
  assert.ok(acceptedBody.data.items.every((item) => JSON.stringify(item.latestReviewEvidenceUrls) === JSON.stringify(item.reviewEvidenceUrls)));
  assert.ok(acceptedBody.data.items.every((item) => JSON.stringify(item.latestEvidenceUrls) === JSON.stringify(item.reviewEvidenceUrls)));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewId !== null));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewId === item.reviewId));
  assert.ok(acceptedBody.data.items.every((item) => item.auditId === item.reviewId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewAuditId === item.reviewId));
  assert.ok(acceptedBody.data.items.every((item) => item.reviewAudit === item.reviewId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewAuditId === item.reviewId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestReviewAudit === item.reviewId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestAuditId === item.reviewId));
  assert.ok(acceptedBody.data.items.every((item) => item.latestAudit === item.reviewId));

  const reasonFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reasonContains=${encodeURIComponent('accepted for filtered admin listing')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reasonFiltered.status, 200);
  const reasonFilteredBody = (await reasonFiltered.json()) as {
    data: {
      items: Array<{
        appealId: string;
      }>;
    };
  };
  assert.ok(reasonFilteredBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(reasonFilteredBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const submitReasonFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?submitReason=${encodeURIComponent('accepted for filtered admin listing')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(submitReasonFiltered.status, 200);
  const submitReasonFilteredBody = (await submitReasonFiltered.json()) as {
    data: {
      items: Array<{
        appealId: string;
      }>;
    };
  };
  assert.ok(submitReasonFilteredBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(submitReasonFilteredBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const reportReasonFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reportReasonContains=${encodeURIComponent('malicious content and repeated spam payload')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reportReasonFiltered.status, 200);
  const reportReasonFilteredBody = (await reportReasonFiltered.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reportReason: string | null;
      }>;
    };
  };
  assert.ok(reportReasonFilteredBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(
    reportReasonFilteredBody.data.items.every(
      (item) => item.reportReason?.toLowerCase().includes('malicious content and repeated spam payload') ?? false
    )
  );
  assert.ok(reportReasonFilteredBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const reviewNoteFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reviewReasonContains=${encodeURIComponent('SECOND APPEAL SO THE LIST FILTER')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewNoteFiltered.status, 200);
  const reviewNoteFilteredBody = (await reviewNoteFiltered.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reviewNote: string | null;
      }>;
    };
  };
  assert.ok(reviewNoteFilteredBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(reviewNoteFilteredBody.data.items.every((item) => item.reviewNote?.toLowerCase().includes('second appeal so the list filter') ?? false));
  assert.ok(reviewNoteFilteredBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const submitEvidenceFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?submitEvidenceContains=${encodeURIComponent('admin-appeals-submit-proof')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(submitEvidenceFiltered.status, 200);
  const submitEvidenceFilteredBody = (await submitEvidenceFiltered.json()) as {
    data: {
      items: Array<{
        appealId: string;
        evidenceUrls: string[];
      }>;
    };
  };
  assert.ok(submitEvidenceFilteredBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(
    submitEvidenceFilteredBody.data.items.every((item) =>
      item.evidenceUrls.some((evidenceUrl) => evidenceUrl.includes('admin-appeals-submit-proof'))
    )
  );
  assert.ok(submitEvidenceFilteredBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const appealEvidenceFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?appealEvidenceUrlContains=${encodeURIComponent('admin-appeals-submit-proof')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  const appealEvidenceAliasFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?appealEvidenceContains=${encodeURIComponent('admin-appeals-submit-proof')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(appealEvidenceAliasFiltered.status, 200);
  const appealEvidenceAliasFilteredBody = (await appealEvidenceAliasFiltered.json()) as {
    data: {
      items: Array<{
        appealId: string;
        evidenceUrls: string[];
      }>;
    };
  };
  assert.ok(appealEvidenceAliasFilteredBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(
    appealEvidenceAliasFilteredBody.data.items.every((item) =>
      item.evidenceUrls.some((evidenceUrl) => evidenceUrl.includes('admin-appeals-submit-proof'))
    )
  );
  assert.ok(appealEvidenceAliasFilteredBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));
  assert.equal(appealEvidenceFiltered.status, 200);
  const appealEvidenceFilteredBody = (await appealEvidenceFiltered.json()) as {
    data: {
      items: Array<{
        appealId: string;
        evidenceUrls: string[];
      }>;
    };
  };
  assert.ok(appealEvidenceFilteredBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(
    appealEvidenceFilteredBody.data.items.every((item) =>
      item.evidenceUrls.some((evidenceUrl) => evidenceUrl.includes('admin-appeals-submit-proof'))
    )
  );
  assert.ok(appealEvidenceFilteredBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const reviewEvidenceFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reviewEvidenceUrlContains=${encodeURIComponent('admin-appeals-list-seed')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewEvidenceFiltered.status, 200);
  const reviewEvidenceFilteredBody = (await reviewEvidenceFiltered.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reviewEvidenceUrls: string[];
      }>;
    };
  };
  assert.ok(reviewEvidenceFilteredBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(
    reviewEvidenceFilteredBody.data.items.every((item) =>
      item.reviewEvidenceUrls.some((evidenceUrl) => evidenceUrl.toLowerCase().includes('admin-appeals-list-seed'))
    )
  );
  assert.ok(reviewEvidenceFilteredBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const acceptedReviewedAt = acceptedBody.data.items.find((item) => item.appealId === secondBody.data.appealId)?.reviewedAt;
  assert.ok(acceptedReviewedAt);

  const reviewedWindowOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reviewedFrom=${encodeURIComponent(acceptedReviewedAt!)}&reviewedTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedWindowOnly.status, 200);
  const reviewedWindowBody = (await reviewedWindowOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reviewedByUserId: string | null;
      }>;
    };
  };
  assert.ok(reviewedWindowBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(reviewedWindowBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewedWindowBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const reviewedAtWindowOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reviewedAtFrom=${encodeURIComponent(acceptedReviewedAt!)}&reviewedAtTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedAtWindowOnly.status, 200);
  const reviewedAtWindowBody = (await reviewedAtWindowOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reviewedByUserId: string | null;
      }>;
    };
  };
  assert.ok(reviewedAtWindowBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(reviewedAtWindowBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewedAtWindowBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const reviewedAtExact = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reviewedAt=${encodeURIComponent(acceptedReviewedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedAtExact.status, 200);
  const reviewedAtExactBody = (await reviewedAtExact.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reviewedByUserId: string | null;
      }>;
    };
  };
  assert.ok(reviewedAtExactBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(reviewedAtExactBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewedAtExactBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  for (const query of [
    `latestReviewed=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewedAt=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewAt=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewCreatedAt=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewCreated=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestCreatedAt=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestCreated=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewReviewedAt=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewReviewed=${encodeURIComponent(acceptedReviewedAt!)}`,
    `reviewAt=${encodeURIComponent(acceptedReviewedAt!)}`,
    `reviewCreatedAt=${encodeURIComponent(acceptedReviewedAt!)}`,
    `reviewCreated=${encodeURIComponent(acceptedReviewedAt!)}`,
    `reviewReviewed=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewedAtFrom=${encodeURIComponent(acceptedReviewedAt!)}&latestReviewedAtTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewAtFrom=${encodeURIComponent(acceptedReviewedAt!)}&latestReviewAtTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewCreatedAtFrom=${encodeURIComponent(acceptedReviewedAt!)}&latestReviewCreatedAtTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewCreatedFrom=${encodeURIComponent(acceptedReviewedAt!)}&latestReviewCreatedTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestCreatedAtFrom=${encodeURIComponent(acceptedReviewedAt!)}&latestCreatedAtTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestCreatedFrom=${encodeURIComponent(acceptedReviewedAt!)}&latestCreatedTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewReviewedAtFrom=${encodeURIComponent(acceptedReviewedAt!)}&latestReviewReviewedAtTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewReviewedFrom=${encodeURIComponent(acceptedReviewedAt!)}&latestReviewReviewedTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `reviewAtFrom=${encodeURIComponent(acceptedReviewedAt!)}&reviewAtTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `reviewCreatedAtFrom=${encodeURIComponent(acceptedReviewedAt!)}&reviewCreatedAtTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `reviewCreatedFrom=${encodeURIComponent(acceptedReviewedAt!)}&reviewCreatedTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `reviewReviewedFrom=${encodeURIComponent(acceptedReviewedAt!)}&reviewReviewedTo=${encodeURIComponent(acceptedReviewedAt!)}`,
    `latestReviewedFrom=${encodeURIComponent(acceptedReviewedAt!)}&latestReviewedTo=${encodeURIComponent(acceptedReviewedAt!)}`
  ]) {
    const aliasResponse = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(aliasResponse.status, 200);
    const aliasBody = (await aliasResponse.json()) as {
      data: {
        items: Array<{
          appealId: string;
          reviewedByUserId: string | null;
        }>;
      };
    };
    assert.ok(aliasBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
    assert.ok(aliasBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
    assert.ok(aliasBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));
  }

  const createdWindowOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?createdFrom=${encodeURIComponent(page1Body.data.items[0]!.createdAt)}&createdTo=${encodeURIComponent(page1Body.data.items[0]!.createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(createdWindowOnly.status, 200);
  const createdWindowBody = (await createdWindowOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
      }>;
    };
  };
  assert.ok(createdWindowBody.data.items.some((item) => item.appealId === page1Body.data.items[0]!.appealId));
  assert.equal(createdWindowBody.data.items.length, 1);

  const appellantOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=submitted&appellantUserId=00000000-0000-0000-0000-000000000001`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(appellantOnly.status, 200);
  const appellantBody = (await appellantOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        status: string;
        appellantUserId: string;
      }>;
    };
  };
  assert.ok(appellantBody.data.items.some((item) => item.appealId === firstBody.data.appealId));
  assert.ok(appellantBody.data.items.every((item) => item.status === 'submitted'));
  assert.ok(appellantBody.data.items.every((item) => item.appellantUserId === '00000000-0000-0000-0000-000000000001'));
  assert.ok(appellantBody.data.items.every((item) => item.appealId !== secondBody.data.appealId));

  const reviewedByOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewedByUserId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedByOnly.status, 200);
  const reviewedByBody = (await reviewedByOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        status: string;
        reviewedByUserId: string | null;
      }>;
    };
  };
  assert.ok(reviewedByBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(reviewedByBody.data.items.every((item) => item.status === 'accepted'));
  assert.ok(reviewedByBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));

  const operationOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&operationId=${secondBody.data.operationId}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(operationOnly.status, 200);
  const operationBody = (await operationOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        operationId: string;
      }>;
    };
  };
  assert.ok(operationBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(operationBody.data.items.every((item) => item.operationId === secondBody.data.operationId));
  assert.ok(operationBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const submitAuditOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&submitAudit=${secondBody.data.auditId}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(submitAuditOnly.status, 200);
  const submitAuditBody = (await submitAuditOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        submitAuditId: string;
      }>;
    };
  };
  assert.ok(submitAuditBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(submitAuditBody.data.items.every((item) => item.submitAuditId === secondBody.data.auditId));
  assert.ok(submitAuditBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const appealAuditAliasOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&appealAudit=${secondBody.data.auditId}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(appealAuditAliasOnly.status, 200);
  const appealAuditAliasBody = (await appealAuditAliasOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        submitAuditId: string;
      }>;
    };
  };
  assert.ok(appealAuditAliasBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(appealAuditAliasBody.data.items.every((item) => item.submitAuditId === secondBody.data.auditId));
  assert.ok(appealAuditAliasBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  for (const query of [
    `submittedAuditId=${secondBody.data.auditId}`,
    `submissionAuditId=${secondBody.data.auditId}`,
    `submittedAudit=${secondBody.data.auditId}`,
    `submissionAudit=${secondBody.data.auditId}`
  ] as const) {
    const aliasOnly = await fetch(`${baseUrl}/api/v1/admin/appeals?status=accepted&${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(aliasOnly.status, 200);
    const aliasBody = (await aliasOnly.json()) as {
      data: {
        items: Array<{
          appealId: string;
          submitAuditId: string;
        }>;
      };
    };
    assert.ok(aliasBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
    assert.ok(aliasBody.data.items.every((item) => item.submitAuditId === secondBody.data.auditId));
    assert.ok(aliasBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));
  }

  const acceptedReviewAuditId = acceptedBody.data.items.find((item) => item.appealId === secondBody.data.appealId)?.reviewAuditId;
  assert.ok(acceptedReviewAuditId);

  const reviewAuditOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewAuditId=${acceptedReviewAuditId}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewAuditOnly.status, 200);
  const reviewAuditBody = (await reviewAuditOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reviewAuditId: string | null;
      }>;
    };
  };
  assert.ok(reviewAuditBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(reviewAuditBody.data.items.every((item) => item.reviewAuditId === acceptedReviewAuditId));
  assert.ok(reviewAuditBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const reviewAuditAliasOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewAudit=${acceptedReviewAuditId}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewAuditAliasOnly.status, 200);
  const reviewAuditAliasBody = (await reviewAuditAliasOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reviewAuditId: string | null;
      }>;
    };
  };
  assert.ok(reviewAuditAliasBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(reviewAuditAliasBody.data.items.every((item) => item.reviewAuditId === acceptedReviewAuditId));
  assert.ok(reviewAuditAliasBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const reviewIdOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewId=${acceptedReviewAuditId}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewIdOnly.status, 200);
  const reviewIdBody = (await reviewIdOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reviewAuditId: string | null;
      }>;
    };
  };
  assert.ok(reviewIdBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(reviewIdBody.data.items.every((item) => item.reviewAuditId === acceptedReviewAuditId));
  assert.ok(reviewIdBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));

  const auditIdOnly = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&auditId=${acceptedReviewAuditId}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(auditIdOnly.status, 200);
  const auditIdBody = (await auditIdOnly.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reviewAuditId: string | null;
      }>;
    };
  };
  assert.ok(auditIdBody.data.items.some((item) => item.appealId === secondBody.data.appealId));
  assert.ok(auditIdBody.data.items.every((item) => item.reviewAuditId === acceptedReviewAuditId));
  assert.ok(auditIdBody.data.items.every((item) => item.appealId !== firstBody.data.appealId));
});

test('admin appeals list accepts report status decision aliases', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reportDecision=action_taken&sourceReportDecision=action_taken`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: {
      items: Array<{
        status: string;
        reportStatus: string | null;
        sourceReportStatus: string | null;
      }>;
    };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.status === 'accepted'));
  assert.ok(body.data.items.every((item) => item.reportStatus === 'action_taken'));
  assert.ok(body.data.items.every((item) => item.sourceReportStatus === 'action_taken'));

  for (const query of ['sourceDecision=action_taken', 'sourceState=action_taken']) {
    const aliasResponse = await fetch(`${baseUrl}/api/v1/admin/appeals?status=accepted&${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(aliasResponse.status, 200);
    const aliasBody = (await aliasResponse.json()) as {
      data: {
        items: Array<{
          sourceReportStatus: string | null;
        }>;
      };
    };
    assert.ok(aliasBody.data.items.length > 0);
    assert.ok(aliasBody.data.items.every((item) => item.sourceReportStatus === 'action_taken'));
  }
});

test('admin appeals list rejects invalid source/report status aliases', async () => {
  for (const query of [
    'reportState=dismissed',
    'reportDecision=dismissed',
    'sourceReportStatus=dismissed',
    'sourceReportState=dismissed',
    'sourceState=dismissed',
    'sourceStatus=dismissed',
    'sourceReportDecision=dismissed',
    'sourceDecision=dismissed'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    const expectedReason = query.startsWith('reportState') || query.startsWith('reportDecision')
      ? 'invalid_appeal_report_status_filter'
      : 'invalid_appeal_source_report_status_filter';
    assert.equal(body.error.details?.reason, expectedReason);
  }
});

test('admin appeals list rejects invalid reportTargetType filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/appeals?reportTargetType=user`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_appeal_report_target_type_filter');
});

test('admin appeals list rejects invalid reportTargetId filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/appeals?reportTargetId=not-a-uuid`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_appeal_report_target_id_filter');
});

test('admin appeals list rejects invalid reportType filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/appeals?reportType=abuse`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_appeal_report_type_filter');
});

test('admin appeals list accepts target/type aliases for source report filters', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&targetType=match&targetId=eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20&type=spam`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: {
      items: Array<{
        status: string;
        reportTargetType: string | null;
        reportTargetId: string | null;
        reportType: string | null;
      }>;
    };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.status === 'accepted'));
  assert.ok(body.data.items.every((item) => item.reportTargetType === 'match'));
  assert.ok(body.data.items.every((item) => item.reportTargetId === 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20'));
  assert.ok(body.data.items.every((item) => item.reportType === 'spam'));
});

test('admin appeals list accepts sourceTargetType/sourceTargetId/sourceType aliases', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&sourceTargetType=match&sourceTargetId=eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20&sourceType=spam`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: {
      items: Array<{
        status: string;
        reportTargetType: string | null;
        reportTargetId: string | null;
        reportType: string | null;
      }>;
    };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.status === 'accepted'));
  assert.ok(body.data.items.every((item) => item.reportTargetType === 'match'));
  assert.ok(body.data.items.every((item) => item.reportTargetId === 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20'));
  assert.ok(body.data.items.every((item) => item.reportType === 'spam'));
});

test('admin appeals list accepts sourceReportTargetType/sourceReportTargetId/sourceReportType aliases', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&sourceReportTargetType=match&sourceReportTargetId=eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20&sourceReportType=spam`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: {
      items: Array<{
        status: string;
        reportTargetType: string | null;
        reportTargetId: string | null;
        reportType: string | null;
      }>;
    };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.status === 'accepted'));
  assert.ok(body.data.items.every((item) => item.reportTargetType === 'match'));
  assert.ok(body.data.items.every((item) => item.reportTargetId === 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20'));
  assert.ok(body.data.items.every((item) => item.reportType === 'spam'));
});

test('admin appeals list accepts reportTarget/sourceReportTarget/sourceTarget/target aliases for source report target id filter', async () => {
  for (const query of [
    'reportTarget=eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20',
    'sourceReportTarget=eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20',
    'sourceTarget=eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20',
    'target=eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?status=accepted&${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 200, query);

    const body = (await response.json()) as {
      data: {
        items: Array<{
          status: string;
          reportTargetId: string | null;
        }>;
      };
    };
    assert.ok(body.data.items.length > 0, query);
    assert.ok(body.data.items.every((item) => item.status === 'accepted'), query);
    assert.ok(body.data.items.every((item) => item.reportTargetId === 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20'), query);
  }
});

test('admin appeals list rejects invalid target/type filter aliases', async () => {
  for (const query of [
    'targetType=user',
    'targetId=not-a-uuid',
    'target=not-a-uuid',
    'type=abuse',
    'sourceTargetType=user',
    'sourceTargetId=not-a-uuid',
    'sourceTarget=not-a-uuid',
    'sourceType=abuse',
    'sourceReportTargetType=user',
    'sourceReportTargetId=not-a-uuid',
    'sourceReportTarget=not-a-uuid',
    'reportTarget=not-a-uuid',
    'sourceReportType=abuse'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    const expectedReason =
      query.startsWith('targetType=') || query.startsWith('sourceTargetType=') || query.startsWith('sourceReportTargetType=')
        ? 'invalid_appeal_report_target_type_filter'
        : query.startsWith('targetId=') ||
            query.startsWith('target=') ||
            query.startsWith('sourceTargetId=') ||
            query.startsWith('sourceTarget=') ||
            query.startsWith('sourceReportTargetId=') ||
            query.startsWith('sourceReportTarget=') ||
            query.startsWith('reportTarget=')
          ? 'invalid_appeal_report_target_id_filter'
          : 'invalid_appeal_report_type_filter';
    assert.equal(body.error.details?.reason, expectedReason);
  }
});

test('admin appeals list accepts action alias for reviewAction filter', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '8e5fd5c8-8b46-49b5-8f27-0eab77e41001',
      type: 'spam',
      reason: 'Create a report so action alias can filter the reviewed admin appeals list.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before creating an appeal review row for action alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/action-alias-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so action alias can filter the admin appeals list.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/action-alias-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted appeal review row used to verify action alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/action-alias-review']
    })
  });
  assert.equal(appealReview.status, 200);

  for (const query of ['action=restore', 'latestAction=restore']) {
    const filtered = await fetch(`${baseUrl}/api/v1/admin/appeals?status=accepted&${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(filtered.status, 200, query);
    const filteredBody = (await filtered.json()) as {
      data: { items: Array<{ appealId: string; reviewAction: string | null; status: string }> };
    };
    assert.ok(filteredBody.data.items.some((item) => item.appealId === submitBody.data.appealId), query);
    assert.ok(filteredBody.data.items.every((item) => item.reviewAction === 'restore'), query);
    assert.ok(filteredBody.data.items.every((item) => item.status === 'accepted'), query);
  }
});

test('admin appeals list rejects invalid reviewAction filter aliases', async () => {
  for (const query of ['reviewAction=hide', 'action=hide', 'latestAction=hide']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_action_filter');
  }
});

test('admin appeals list rejects invalid reportId/sourceReportId filters', async () => {
  for (const query of ['reportId=not-a-uuid', 'sourceReportId=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_report_id_filter');
  }
});

test('admin appeals list rejects invalid appealId/id/appeal filters', async () => {
  for (const query of ['appealId=not-a-uuid', 'id=not-a-uuid', 'appeal=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400, query);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_id_filter');
  }
});

test('admin appeals list accepts sourceReportId alias for reportId filter', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '0f8ce4fb-fab6-4c25-a9b3-4d0fcf463b5f',
      type: 'spam',
      reason: 'Create a report so sourceReportId alias can filter the admin appeals list by origin report.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'sourceReportId alias should map to the canonical admin appeals reportId filter.'
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const filtered = await fetch(`${baseUrl}/api/v1/admin/appeals?sourceReportId=${reportBody.data.id}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reportId: string;
      }>;
    };
  };

  assert.deepEqual(
    filteredBody.data.items.map((item) => item.appealId),
    [submitBody.data.appealId]
  );
  assert.ok(filteredBody.data.items.every((item) => item.reportId === reportBody.data.id));
});

test('admin appeals list rejects invalid operationId filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/appeals?operationId=not-a-uuid`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_appeal_operation_id_filter');
});

test('admin appeals list rejects invalid submitAuditId filter aliases', async () => {
  for (const query of [
    'submitAuditId=not-a-uuid',
    'submittedAuditId=not-a-uuid',
    'submissionAuditId=not-a-uuid',
    'submitAudit=not-a-uuid',
    'submittedAudit=not-a-uuid',
    'submissionAudit=not-a-uuid',
    'appealAuditId=not-a-uuid',
    'appealAudit=not-a-uuid'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_submit_audit_id_filter');
  }
});

test('admin appeals list rejects invalid reviewId filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/appeals?reviewId=not-a-uuid`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_appeal_review_id_filter');
});

test('admin appeals list rejects invalid reviewAuditId filter aliases', async () => {
  for (const query of ['latestReviewAuditId=not-a-uuid', 'latestReviewAudit=not-a-uuid', 'latestAuditId=not-a-uuid', 'latestAudit=not-a-uuid', 'reviewAuditId=not-a-uuid', 'auditId=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400, query);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_audit_id_filter');
  }
});

test('admin appeals list accepts id alias for appealId filter', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '8f8ce4fb-fab6-4c25-a9b3-4d0fcf463b5f',
      type: 'spam',
      reason: 'Create a report so id alias can filter the admin appeals list by appealId.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Appeal id alias should map to the canonical admin appeals appealId filter.'
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const filtered = await fetch(`${baseUrl}/api/v1/admin/appeals?id=${submitBody.data.appealId}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: {
      items: Array<{
        appealId: string;
      }>;
    };
  };

  assert.deepEqual(
    filteredBody.data.items.map((item) => item.appealId),
    [submitBody.data.appealId]
  );
});

test('admin appeals list accepts appeal alias for appealId filter', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '1f4e4d82-4da4-4fc0-bb9b-8114194f8c60',
      type: 'harassment',
      reason: 'Create a report so appeal alias can filter the admin appeals list by appealId.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Appeal alias should map to the canonical admin appeals appealId filter.'
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const filtered = await fetch(`${baseUrl}/api/v1/admin/appeals?appeal=${submitBody.data.appealId}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: {
      items: Array<{
        appealId: string;
      }>;
    };
  };

  assert.deepEqual(
    filteredBody.data.items.map((item) => item.appealId),
    [submitBody.data.appealId]
  );
});

test('admin appeals list accepts appealStatus/appealState/appealDecision aliases for status filter', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const submit = await fetch(`${baseUrl}/api/v1/reports/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Appeal status aliases should map to the canonical admin appeals status filter.'
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  for (const query of ['appealStatus=submitted', 'appealState=submitted', 'appealDecision=submitted']) {
    const filtered = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(filtered.status, 200);
    const filteredBody = (await filtered.json()) as {
      data: {
        items: Array<{
          appealId: string;
          status: string;
        }>;
      };
    };

    assert.ok(filteredBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
    assert.ok(filteredBody.data.items.every((item) => item.status === 'submitted'));
  }
});

test('admin appeals list accepts submittedByUserId alias for appellantUserId filter', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '11d41d66-c2ab-47ae-bf83-0e9d017b8001',
      type: 'spam',
      reason: 'Create a report so submittedByUserId alias can filter the admin appeals list.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before verifying submittedByUserId alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/submitted-by-alias-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so submittedByUserId alias can target this appellant row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/submitted-by-alias-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=submitted&submittedByUserId=00000000-0000-0000-0000-000000000001`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ appealId: string; appellantUserId: string; status: string }> };
  };
  assert.ok(filteredBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(filteredBody.data.items.every((item) => item.appellantUserId === '00000000-0000-0000-0000-000000000001'));
  assert.ok(filteredBody.data.items.every((item) => item.status === 'submitted'));
});

test('admin appeals list accepts submitterUserId alias for appellantUserId filter', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=submitted&submitterUserId=00000000-0000-0000-0000-000000000001`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { items: Array<{ appellantUserId: string; status: string }> };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.appellantUserId === '00000000-0000-0000-0000-000000000001'));
  assert.ok(body.data.items.every((item) => item.status === 'submitted'));
});

test('admin appeals list accepts submittedById/submittedByUser/submittedBy aliases for appellantUserId filter', async () => {
  for (const query of [
    'submittedById=00000000-0000-0000-0000-000000000001',
    'submittedByUser=00000000-0000-0000-0000-000000000001',
    'submittedBy=00000000-0000-0000-0000-000000000001'
  ]) {
    const response = await fetch(
      `${baseUrl}/api/v1/admin/appeals?status=submitted&${query}`,
      {
        headers: {
          authorization: makeToken('00000000-0000-0000-0000-000000000777'),
          'x-actor-role': 'ADMIN'
        }
      }
    );
    assert.equal(response.status, 200, query);

    const body = (await response.json()) as {
      data: { items: Array<{ appellantUserId: string; status: string }> };
    };
    assert.ok(body.data.items.length > 0, query);
    assert.ok(body.data.items.every((item) => item.appellantUserId === '00000000-0000-0000-0000-000000000001'), query);
    assert.ok(body.data.items.every((item) => item.status === 'submitted'), query);
  }
});

test('admin appeals list accepts submitterId/submitterUser/appealedBy*/appealUser*/appellantUser aliases for appellantUserId filter', async () => {
  for (const query of [
    'submitterId=00000000-0000-0000-0000-000000000001',
    'submitterUser=00000000-0000-0000-0000-000000000001',
    'appealedByUserId=00000000-0000-0000-0000-000000000001',
    'appealedByUser=00000000-0000-0000-0000-000000000001',
    'appealedById=00000000-0000-0000-0000-000000000001',
    'appealedBy=00000000-0000-0000-0000-000000000001',
    'appealUserId=00000000-0000-0000-0000-000000000001',
    'appealUser=00000000-0000-0000-0000-000000000001',
    'appealUserById=00000000-0000-0000-0000-000000000001',
    'appealUserBy=00000000-0000-0000-0000-000000000001',
    'appellantUser=00000000-0000-0000-0000-000000000001'
  ]) {
    const response = await fetch(
      `${baseUrl}/api/v1/admin/appeals?status=submitted&${query}`,
      {
        headers: {
          authorization: makeToken('00000000-0000-0000-0000-000000000777'),
          'x-actor-role': 'ADMIN'
        }
      }
    );
    assert.equal(response.status, 200, query);

    const body = (await response.json()) as {
      data: { items: Array<{ appellantUserId: string; status: string }> };
    };
    assert.ok(body.data.items.length > 0, query);
    assert.ok(body.data.items.every((item) => item.appellantUserId === '00000000-0000-0000-0000-000000000001'), query);
    assert.ok(body.data.items.every((item) => item.status === 'submitted'), query);
  }
});

test('admin appeals list accepts submitter alias for appellantUserId filter', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=submitted&submitter=00000000-0000-0000-0000-000000000001`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { items: Array<{ appellantUserId: string; status: string }> };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.appellantUserId === '00000000-0000-0000-0000-000000000001'));
  assert.ok(body.data.items.every((item) => item.status === 'submitted'));
});

test('admin appeals list accepts appellant alias for appellantUserId filter', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=submitted&appellant=00000000-0000-0000-0000-000000000001`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { items: Array<{ appellantUserId: string; status: string }> };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.appellantUserId === '00000000-0000-0000-0000-000000000001'));
  assert.ok(body.data.items.every((item) => item.status === 'submitted'));
});

test('admin appeals list accepts appellantId alias for appellantUserId filter', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=submitted&appellantId=00000000-0000-0000-0000-000000000001`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { items: Array<{ appellantUserId: string; status: string }> };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.appellantUserId === '00000000-0000-0000-0000-000000000001'));
  assert.ok(body.data.items.every((item) => item.status === 'submitted'));
});

test('admin appeals list accepts submittedFrom/submittedTo aliases for createdAt window filters', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?submittedFrom=${encodeURIComponent('2026-03-10T00:00:00.000Z')}&submittedTo=${encodeURIComponent('2026-03-10T23:59:59.999Z')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { items: Array<{ createdAt: string }> };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(
    body.data.items.every(
      (item) => item.createdAt >= '2026-03-10T00:00:00.000Z' && item.createdAt <= '2026-03-10T23:59:59.999Z'
    )
  );
});

test('admin appeals list accepts createdAtFrom/createdAtTo aliases for createdAt window filters', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?createdAtFrom=${encodeURIComponent('2026-03-10T00:00:00.000Z')}&createdAtTo=${encodeURIComponent('2026-03-10T23:59:59.999Z')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { items: Array<{ createdAt: string }> };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(
    body.data.items.every(
      (item) => item.createdAt >= '2026-03-10T00:00:00.000Z' && item.createdAt <= '2026-03-10T23:59:59.999Z'
    )
  );
});

test('admin appeals list accepts submittedAtFrom/submittedAtTo aliases for createdAt window filters', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?submittedAtFrom=${encodeURIComponent('2026-03-10T00:00:00.000Z')}&submittedAtTo=${encodeURIComponent('2026-03-10T23:59:59.999Z')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { items: Array<{ createdAt: string }> };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(
    body.data.items.every(
      (item) => item.createdAt >= '2026-03-10T00:00:00.000Z' && item.createdAt <= '2026-03-10T23:59:59.999Z'
    )
  );
});

test('admin appeals list accepts appealCreatedAt/appealCreatedAtFrom/appealCreatedAtTo aliases for createdAt filters', async () => {
  const exactResponse = await fetch(
    `${baseUrl}/api/v1/admin/appeals?appealCreatedAt=${encodeURIComponent('2026-03-10T11:00:00.000Z')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(exactResponse.status, 200);

  const exactBody = (await exactResponse.json()) as {
    data: { items: Array<{ createdAt: string }> };
  };
  assert.ok(exactBody.data.items.length > 0);
  assert.ok(exactBody.data.items.every((item) => item.createdAt === '2026-03-10T11:00:00.000Z'));

  const windowResponse = await fetch(
    `${baseUrl}/api/v1/admin/appeals?appealCreatedAtFrom=${encodeURIComponent('2026-03-10T00:00:00.000Z')}&appealCreatedAtTo=${encodeURIComponent('2026-03-10T23:59:59.999Z')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(windowResponse.status, 200);

  const windowBody = (await windowResponse.json()) as {
    data: { items: Array<{ createdAt: string }> };
  };
  assert.ok(windowBody.data.items.length > 0);
  assert.ok(
    windowBody.data.items.every(
      (item) => item.createdAt >= '2026-03-10T00:00:00.000Z' && item.createdAt <= '2026-03-10T23:59:59.999Z'
    )
  );
});

test('admin appeals list accepts submittedAt exact alias for createdAt filter', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?submittedAt=${encodeURIComponent('2026-03-10T09:00:00.000Z')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { items: Array<{ createdAt: string }> };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.createdAt === '2026-03-10T09:00:00.000Z'));
});

test('admin appeals list accepts createdAt exact alias for createdAt filter', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?createdAt=${encodeURIComponent('2026-03-10T09:00:00.000Z')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: { items: Array<{ createdAt: string }> };
  };
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.createdAt === '2026-03-10T09:00:00.000Z'));
});

test('admin appeals list rejects invalid appellantUserId filter aliases', async () => {
  for (const query of [
    'appellantUserId=not-a-uuid',
    'submittedByUserId=not-a-uuid',
    'submittedByUser=not-a-uuid',
    'submittedById=not-a-uuid',
    'submittedBy=not-a-uuid',
    'submitterUserId=not-a-uuid',
    'submitterUser=not-a-uuid',
    'submitterId=not-a-uuid',
    'submitter=not-a-uuid',
    'appealedByUserId=not-a-uuid',
    'appealedByUser=not-a-uuid',
    'appealedById=not-a-uuid',
    'appealedBy=not-a-uuid',
    'appealUserId=not-a-uuid',
    'appealUser=not-a-uuid',
    'appealUserById=not-a-uuid',
    'appealUserBy=not-a-uuid',
    'appellantUser=not-a-uuid',
    'appellant=not-a-uuid',
    'appellantId=not-a-uuid'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_appellant_user_id_filter');
  }
});

test('admin appeals list accepts reviewUser*/reviewer*/reviewedBy* aliases for reviewedByUserId filter', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '11d41d66-c2ab-47ae-bf83-0e9d017b8001',
      type: 'spam',
      reason: 'Create a report so reviewerUserId alias can target the reviewed appeal list row.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before creating an appeal review row for reviewer alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/reviewer-alias-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so reviewerUserId alias can filter the admin appeals list.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/reviewer-alias-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted appeal review row used to verify reviewerUserId alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/reviewer-alias-review']
    })
  });
  assert.equal(appealReview.status, 200);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewerUserId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ appealId: string; reviewedByUserId: string | null; status: string }> };
  };
  assert.ok(filteredBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(filteredBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(filteredBody.data.items.every((item) => item.status === 'accepted'));

  const reviewUserIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewUserId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewUserIdAlias.status, 200);
  const reviewUserIdAliasBody = (await reviewUserIdAlias.json()) as {
    data: { items: Array<{ appealId: string; reviewedByUserId: string | null; status: string }> };
  };
  assert.ok(reviewUserIdAliasBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(reviewUserIdAliasBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewUserIdAliasBody.data.items.every((item) => item.status === 'accepted'));

  const reviewUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewUser=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewUserAlias.status, 200);
  const reviewUserAliasBody = (await reviewUserAlias.json()) as {
    data: { items: Array<{ appealId: string; reviewedByUserId: string | null; status: string }> };
  };
  assert.ok(reviewUserAliasBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(reviewUserAliasBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewUserAliasBody.data.items.every((item) => item.status === 'accepted'));

  const reviewerUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewerUser=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewerUserAlias.status, 200);
  const reviewerUserAliasBody = (await reviewerUserAlias.json()) as {
    data: { items: Array<{ appealId: string; reviewedByUserId: string | null; status: string }> };
  };
  assert.ok(reviewerUserAliasBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(reviewerUserAliasBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewerUserAliasBody.data.items.every((item) => item.status === 'accepted'));

  const reviewerIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewerId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewerIdAlias.status, 200);
  const reviewerIdAliasBody = (await reviewerIdAlias.json()) as {
    data: { items: Array<{ appealId: string; reviewedByUserId: string | null; status: string }> };
  };
  assert.ok(reviewerIdAliasBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(reviewerIdAliasBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewerIdAliasBody.data.items.every((item) => item.status === 'accepted'));

  const reviewedByUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewedByUser=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedByUserAlias.status, 200);
  const reviewedByUserAliasBody = (await reviewedByUserAlias.json()) as {
    data: { items: Array<{ appealId: string; reviewedByUserId: string | null; status: string }> };
  };
  assert.ok(reviewedByUserAliasBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(reviewedByUserAliasBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewedByUserAliasBody.data.items.every((item) => item.status === 'accepted'));

  const reviewedByIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewedById=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedByIdAlias.status, 200);
  const reviewedByIdAliasBody = (await reviewedByIdAlias.json()) as {
    data: { items: Array<{ appealId: string; reviewedByUserId: string | null; status: string }> };
  };
  assert.ok(reviewedByIdAliasBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(reviewedByIdAliasBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewedByIdAliasBody.data.items.every((item) => item.status === 'accepted'));

  const reviewedByAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reviewedBy=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedByAlias.status, 200);
  const reviewedByAliasBody = (await reviewedByAlias.json()) as {
    data: { items: Array<{ appealId: string; reviewedByUserId: string | null; status: string }> };
  };
  assert.ok(reviewedByAliasBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(reviewedByAliasBody.data.items.every((item) => item.reviewedByUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewedByAliasBody.data.items.every((item) => item.status === 'accepted'));
});

test('admin appeals list rejects invalid reviewedByUserId filter aliases', async () => {
  for (const query of [
    'reviewedByUserId=not-a-uuid',
    'reviewUserId=not-a-uuid',
    'reviewUser=not-a-uuid',
    'reviewerUserId=not-a-uuid',
    'reviewerUser=not-a-uuid',
    'reviewerId=not-a-uuid',
    'reviewedByUser=not-a-uuid',
    'reviewedById=not-a-uuid',
    'reviewedBy=not-a-uuid',
    'reviewReviewerUserId=not-a-uuid',
    'reviewReviewerUser=not-a-uuid',
    'reviewReviewerId=not-a-uuid',
    'reviewReviewer=not-a-uuid',
    'reviewReviewedByUserId=not-a-uuid',
    'reviewReviewedByUser=not-a-uuid',
    'reviewReviewedById=not-a-uuid',
    'reviewReviewedBy=not-a-uuid',
    'latestReviewReviewerUserId=not-a-uuid',
    'latestReviewReviewerUser=not-a-uuid',
    'latestReviewReviewerId=not-a-uuid',
    'latestReviewReviewer=not-a-uuid',
    'latestReviewReviewedByUserId=not-a-uuid',
    'latestReviewReviewedByUser=not-a-uuid',
    'latestReviewReviewedById=not-a-uuid',
    'latestReviewReviewedBy=not-a-uuid',
    'latestReviewUserId=not-a-uuid',
    'latestReviewUser=not-a-uuid',
    'latestReviewerUserId=not-a-uuid',
    'latestReviewerUser=not-a-uuid',
    'latestReviewerId=not-a-uuid',
    'latestReviewer=not-a-uuid',
    'latestReviewedByUserId=not-a-uuid',
    'latestReviewedByUser=not-a-uuid',
    'latestReviewedById=not-a-uuid',
    'latestReviewedBy=not-a-uuid',
    'latestReviewedUserId=not-a-uuid',
    'latestReviewedUser=not-a-uuid',
    'latestReviewReviewedUserId=not-a-uuid',
    'latestReviewReviewedUser=not-a-uuid',
    'latestUserId=not-a-uuid',
    'latestUser=not-a-uuid'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_reviewed_by_user_id_filter');
  }
});

test('admin appeals list accepts decision alias for reviewed appeal filtering', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '2d4fa432-4b7d-4d7c-87c2-52bd82f6f300',
      type: 'spam',
      reason: 'Create a report so decision alias can filter the reviewed admin appeals list.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close report before creating the reviewed appeal row for decision alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/decision-alias-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so decision alias can target this reviewed row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/decision-alias-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted appeal review row used to verify decision alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/decision-alias-review']
    })
  });
  assert.equal(appealReview.status, 200);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/appeals?decision=accepted`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { items: Array<{ appealId: string; status: string }> };
  };
  assert.ok(filteredBody.data.items.some((item) => item.appealId === submitBody.data.appealId));
  assert.ok(filteredBody.data.items.every((item) => item.status === 'accepted'));
});

test('admin appeals list accepts latestDecision/latestStatus/latestState/reviewStatus/reviewState aliases for reviewed appeal filtering', async () => {
  for (const query of ['latestDecision=accepted', 'latestStatus=accepted', 'latestState=accepted', 'reviewStatus=accepted', 'reviewState=accepted']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 200);

    const body = (await response.json()) as {
      data: { items: Array<{ status: string }> };
    };
    assert.ok(body.data.items.every((item) => item.status === 'accepted'));
  }
});

test('admin appeals list rejects invalid decision aliases', async () => {
  for (const query of ['decision=submitted', 'latestDecision=submitted', 'latestStatus=submitted', 'latestState=submitted', 'reviewStatus=submitted', 'reviewState=submitted']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_decision_filter');
  }
});

test('admin appeals list accepts latestReview* aliases for reviewed appeal filters', async () => {
  const reportResponse = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000001'),
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '5f9f2a74-9d4d-4d9e-a31c-2dfec9ebf801',
      type: 'harassment',
      reason: 'Create an actionable report for latest review alias coverage.'
    })
  });
  assert.equal(reportResponse.status, 201);
  const reportBody = (await reportResponse.json()) as { data: { id: string } };

  const reportReviewResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'content-type': 'application/json',
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'Seed the source report before latest review alias coverage.',
      evidenceUrls: ['https://example.com/evidence/latest-review-source-report']
    })
  });
  assert.equal(reportReviewResponse.status, 200);

  const submitResponse = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000001'),
      'content-type': 'application/json',
      'x-confirm-action': 'true'
    },
    body: JSON.stringify({
      reason: 'Latest review alias coverage for admin appeal list filters.',
      evidenceUrls: ['https://example.com/evidence/latest-review-alias']
    })
  });
  assert.equal(submitResponse.status, 202);
  const submitBody = (await submitResponse.json()) as {
    data: { appealId: string; reportId: string; operationId: string; auditId: string };
  };

  const reviewResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'content-type': 'application/json',
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Latest review alias filter should find this accepted appeal.',
      evidenceUrls: ['https://example.com/evidence/latest-review-filter'],
      reportReason: 'restore account after manual verification'
    })
  });
  assert.equal(reviewResponse.status, 200);
  const reviewBody = (await reviewResponse.json()) as {
    data: { appealId: string; reviewId: string; auditId: string; reviewedByUserId: string | null; status: string };
  };

  for (const query of [
    'latestReviewDecision=accepted',
    'latestDecision=accepted',
    'latestStatus=accepted',
    'latestState=accepted',
    'latestReviewStatus=accepted',
    'latestReviewState=accepted',
    'latestReviewAction=restore',
    'latestAction=restore',
    `latestReviewId=${reviewBody.data.reviewId}`,
    `latestReview=${reviewBody.data.reviewId}`,
    `latestReviewAuditId=${reviewBody.data.auditId}`,
    `latestReviewAudit=${reviewBody.data.auditId}`,
    `latestAuditId=${reviewBody.data.auditId}`,
    `latestAudit=${reviewBody.data.auditId}`,
    `latestReviewReviewerUserId=${reviewBody.data.reviewedByUserId}`,
    `latestReviewReviewerUser=${reviewBody.data.reviewedByUserId}`,
    `latestReviewReviewerId=${reviewBody.data.reviewedByUserId}`,
    `latestReviewReviewer=${reviewBody.data.reviewedByUserId}`,
    `latestReviewReviewedByUserId=${reviewBody.data.reviewedByUserId}`,
    `latestReviewReviewedByUser=${reviewBody.data.reviewedByUserId}`,
    `latestReviewReviewedById=${reviewBody.data.reviewedByUserId}`,
    `latestReviewReviewedBy=${reviewBody.data.reviewedByUserId}`,
    `latestReviewUserId=${reviewBody.data.reviewedByUserId}`,
    `latestReviewUser=${reviewBody.data.reviewedByUserId}`,
    `latestReviewerUserId=${reviewBody.data.reviewedByUserId}`,
    `latestReviewerUser=${reviewBody.data.reviewedByUserId}`,
    `latestReviewerId=${reviewBody.data.reviewedByUserId}`,
    `latestReviewer=${reviewBody.data.reviewedByUserId}`,
    `latestReviewedByUserId=${reviewBody.data.reviewedByUserId}`,
    `latestReviewedByUser=${reviewBody.data.reviewedByUserId}`,
    `latestReviewedById=${reviewBody.data.reviewedByUserId}`,
    `latestReviewedBy=${reviewBody.data.reviewedByUserId}`,
    `latestReviewedUserId=${reviewBody.data.reviewedByUserId}`,
    `latestReviewedUser=${reviewBody.data.reviewedByUserId}`,
    `latestReviewReviewedUserId=${reviewBody.data.reviewedByUserId}`,
    `latestReviewReviewedUser=${reviewBody.data.reviewedByUserId}`,
    `latestUserId=${reviewBody.data.reviewedByUserId}`,
    `latestUser=${reviewBody.data.reviewedByUserId}`,
    `reviewReviewerUserId=${reviewBody.data.reviewedByUserId}`,
    `reviewReviewerUser=${reviewBody.data.reviewedByUserId}`,
    `reviewReviewerId=${reviewBody.data.reviewedByUserId}`,
    `reviewReviewer=${reviewBody.data.reviewedByUserId}`,
    `reviewReviewedByUserId=${reviewBody.data.reviewedByUserId}`,
    `reviewReviewedByUser=${reviewBody.data.reviewedByUserId}`,
    `reviewReviewedById=${reviewBody.data.reviewedByUserId}`,
    `reviewReviewedBy=${reviewBody.data.reviewedByUserId}`
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 200, query);

    const body = (await response.json()) as {
      data: {
        items: Array<{
          appealId: string;
          status: string;
          reviewId: string | null;
          reviewAuditId: string | null;
          reviewAction: string | null;
          reviewedByUserId: string | null;
        }>;
      };
    };
    assert.ok(body.data.items.some((item) => item.appealId === submitBody.data.appealId), query);
    assert.ok(body.data.items.every((item) => item.status === 'accepted'), query);
    if (query.startsWith('latestReviewAction=') || query.startsWith('latestAction=')) {
      assert.ok(body.data.items.every((item) => item.reviewAction === 'restore'), query);
    }
    if (query.startsWith('latestReviewId=') || query.startsWith('latestReview=')) {
      assert.ok(body.data.items.every((item) => item.reviewId === reviewBody.data.reviewId), query);
    }
    if (query.startsWith('latestReviewAuditId=') || query.startsWith('latestReviewAudit=') || query.startsWith('latestAudit=')) {
      assert.ok(body.data.items.every((item) => item.reviewAuditId === reviewBody.data.auditId), query);
    }
    if (
      query.startsWith('latestReviewReviewer')
      || query.startsWith('latestReviewReviewedBy')
      || query.startsWith('latestReviewUser')
      || query.startsWith('latestReviewer')
      || query.startsWith('latestReviewedBy')
      || query.startsWith('latestReviewedUser')
      || query.startsWith('latestUser')
      || query.startsWith('reviewReviewer')
      || query.startsWith('reviewReviewedBy')
    ) {
      assert.ok(body.data.items.every((item) => item.reviewedByUserId === reviewBody.data.reviewedByUserId), query);
    }
  }
});


test('admin appeals list accepts subjectId/subject/reportSubjectUserId/reportSubjectId/reportSubject/reporterId/reporter/reportReporterUserId/reportReporterId/reportReporter/sourceSubjectUserId/sourceReporterUserId aliases for subjectUserId and reporterUserId filters', async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&reportSubject=00000000-0000-0000-0000-000000000001&reportReporter=00000000-0000-0000-0000-000000000001`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: {
      items: Array<{
        appealId: string;
        status: string;
        subjectUserId: string | null;
        reporterUserId: string | null;
      }>;
    };
  };
  assert.ok(body.data.items.length >= 1);
  assert.ok(body.data.items.every((item) => item.status === 'accepted'));
  assert.ok(body.data.items.every((item) => item.subjectUserId === '00000000-0000-0000-0000-000000000001'));
  assert.ok(body.data.items.every((item) => item.reporterUserId === '00000000-0000-0000-0000-000000000001'));
});

test('admin appeals list rejects invalid subjectUserId/subjectId/subject/reportSubjectUserId/reportSubjectId/reportSubject/sourceSubjectUserId/sourceSubjectId filters', async () => {
  for (const query of ['subjectUserId=not-a-uuid', 'subjectId=not-a-uuid', 'subject=not-a-uuid', 'reportSubjectUserId=not-a-uuid', 'reportSubjectId=not-a-uuid', 'reportSubject=not-a-uuid', 'sourceSubjectUserId=not-a-uuid', 'sourceSubjectId=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_subject_user_id_filter');
  }
});

test('admin appeals list rejects invalid reporterUserId/reporterId/reporter/reportReporterUserId/reportReporterId/reportReporter/sourceReporterUserId/sourceReporterId filters', async () => {
  for (const query of ['reporterUserId=not-a-uuid', 'reporterId=not-a-uuid', 'reporter=not-a-uuid', 'reportReporterUserId=not-a-uuid', 'reportReporterId=not-a-uuid', 'reportReporter=not-a-uuid', 'sourceReporterUserId=not-a-uuid', 'sourceReporterId=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_reporter_user_id_filter');
  }
});

test('admin appeals list rejects invalid createdAt filters', async () => {
  for (const query of ['createdFrom=not-a-date', 'createdAt=not-a-date', 'createdAtFrom=not-a-date', 'submittedAtFrom=not-a-date', 'appealCreatedAt=not-a-date', 'appealCreatedAtFrom=not-a-date']) {
    const invalidFormat = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(invalidFormat.status, 400);

    const invalidFormatBody = (await invalidFormat.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(invalidFormatBody.error.code, 'VALIDATION_ERROR');
    assert.equal(invalidFormatBody.error.details?.reason, 'invalid_appeal_created_at_filter');
  }

  for (const query of [
    `createdFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&createdTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `createdAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&createdAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `submittedAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&submittedAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `appealCreatedAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&appealCreatedAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`
  ]) {
    const invalidRange = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(invalidRange.status, 400);

    const invalidRangeBody = (await invalidRange.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(invalidRangeBody.error.code, 'VALIDATION_ERROR');
    assert.equal(invalidRangeBody.error.details?.reason, 'invalid_appeal_created_at_range');
  }
});

test('admin appeals list rejects invalid reviewedAt filters', async () => {
  for (const query of [
    'reviewedFrom=not-a-date',
    'reviewedAtFrom=not-a-date',
    'latestReviewed=not-a-date',
    'latestReviewedAt=not-a-date',
    'latestReviewAt=not-a-date',
    'latestReviewCreatedAt=not-a-date',
    'latestReviewCreated=not-a-date',
    'latestCreatedAt=not-a-date',
    'latestCreated=not-a-date',
    'latestReviewReviewedAt=not-a-date',
    'latestReviewReviewed=not-a-date',
    'reviewAt=not-a-date',
    'reviewCreatedAt=not-a-date',
    'reviewCreated=not-a-date',
    'reviewReviewed=not-a-date',
    'latestReviewedAtFrom=not-a-date',
    'latestReviewAtFrom=not-a-date',
    'latestReviewCreatedAtFrom=not-a-date',
    'latestReviewCreatedFrom=not-a-date',
    'latestCreatedAtFrom=not-a-date',
    'latestCreatedFrom=not-a-date',
    'latestReviewReviewedAtFrom=not-a-date',
    'latestReviewReviewedFrom=not-a-date',
    'reviewAtFrom=not-a-date',
    'reviewCreatedAtFrom=not-a-date',
    'reviewCreatedFrom=not-a-date',
    'reviewReviewedFrom=not-a-date',
    'latestReviewedFrom=not-a-date'
  ]) {
    const invalidFormat = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(invalidFormat.status, 400);

    const invalidFormatBody = (await invalidFormat.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(invalidFormatBody.error.code, 'VALIDATION_ERROR');
    assert.equal(invalidFormatBody.error.details?.reason, 'invalid_appeal_reviewed_at_filter');
  }

  for (const query of [
    `reviewedFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&reviewedTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `reviewedAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&reviewedAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `latestReviewedAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&latestReviewedAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `latestReviewAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&latestReviewAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `latestReviewCreatedAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&latestReviewCreatedAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `latestReviewCreatedFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&latestReviewCreatedTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `latestCreatedAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&latestCreatedAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `latestCreatedFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&latestCreatedTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `latestReviewReviewedAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&latestReviewReviewedAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `latestReviewReviewedFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&latestReviewReviewedTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `reviewAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&reviewAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `reviewCreatedAtFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&reviewCreatedAtTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `reviewCreatedFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&reviewCreatedTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `reviewReviewedFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&reviewReviewedTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    `latestReviewedFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&latestReviewedTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`
  ]) {
    const invalidRange = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(invalidRange.status, 400);

    const invalidRangeBody = (await invalidRange.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(invalidRangeBody.error.code, 'VALIDATION_ERROR');
    assert.equal(invalidRangeBody.error.details?.reason, 'invalid_appeal_reviewed_at_range');
  }
});

test('admin appeals list filters by source report resolvedAt window and rejects invalid reportResolvedAt filters', async () => {
  const all = await fetch(`${baseUrl}/api/v1/admin/appeals`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(all.status, 200);

  const allBody = (await all.json()) as {
    data: {
      items: Array<{
        appealId: string;
        reportResolvedAt: string | null;
      }>;
    };
  };
  const resolvedAt = allBody.data.items.find((item) => item.reportResolvedAt !== null)?.reportResolvedAt;
  assert.ok(resolvedAt);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reportResolvedFrom=${encodeURIComponent(resolvedAt!)}&reportResolvedTo=${encodeURIComponent(resolvedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);

  const filteredBody = (await filtered.json()) as {
    data: {
      items: Array<{
        reportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(filteredBody.data.items.length >= 1);
  assert.ok(filteredBody.data.items.every((item) => item.reportResolvedAt === resolvedAt));

  const invalidFormat = await fetch(`${baseUrl}/api/v1/admin/appeals?reportResolvedFrom=not-a-date`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(invalidFormat.status, 400);

  const invalidFormatBody = (await invalidFormat.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(invalidFormatBody.error.code, 'VALIDATION_ERROR');
  assert.equal(invalidFormatBody.error.details?.reason, 'invalid_appeal_report_resolved_at_filter');

  const invalidRange = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reportResolvedFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&reportResolvedTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(invalidRange.status, 400);

  const invalidRangeBody = (await invalidRange.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(invalidRangeBody.error.code, 'VALIDATION_ERROR');
  assert.equal(invalidRangeBody.error.details?.reason, 'invalid_appeal_report_resolved_at_range');
});

test('admin appeals list accepts resolvedFrom/resolvedTo aliases for reportResolvedAt window', async () => {
  const all = await fetch(`${baseUrl}/api/v1/admin/appeals`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(all.status, 200);

  const allBody = (await all.json()) as {
    data: {
      items: Array<{
        reportResolvedAt: string | null;
      }>;
    };
  };
  const resolvedAt = allBody.data.items.find((item) => item.reportResolvedAt !== null)?.reportResolvedAt;
  assert.ok(resolvedAt);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?resolvedFrom=${encodeURIComponent(resolvedAt!)}&resolvedTo=${encodeURIComponent(resolvedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);

  const filteredBody = (await filtered.json()) as {
    data: {
      items: Array<{
        reportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(filteredBody.data.items.length >= 1);
  assert.ok(filteredBody.data.items.every((item) => item.reportResolvedAt === resolvedAt));
});

test('admin appeals list accepts reportResolvedAtFrom/reportResolvedAtTo aliases for reportResolvedAt window', async () => {
  const all = await fetch(`${baseUrl}/api/v1/admin/appeals`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(all.status, 200);

  const allBody = (await all.json()) as {
    data: {
      items: Array<{
        reportResolvedAt: string | null;
      }>;
    };
  };
  const resolvedAt = allBody.data.items.find((item) => item.reportResolvedAt !== null)?.reportResolvedAt;
  assert.ok(resolvedAt);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?reportResolvedAtFrom=${encodeURIComponent(resolvedAt!)}&reportResolvedAtTo=${encodeURIComponent(resolvedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);

  const filteredBody = (await filtered.json()) as {
    data: {
      items: Array<{
        reportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(filteredBody.data.items.length >= 1);
  assert.ok(filteredBody.data.items.every((item) => item.reportResolvedAt === resolvedAt));

  const resolvedAtAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals?resolvedAtFrom=${encodeURIComponent(resolvedAt!)}&resolvedAtTo=${encodeURIComponent(resolvedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(resolvedAtAlias.status, 200);

  const resolvedAtAliasBody = (await resolvedAtAlias.json()) as {
    data: {
      items: Array<{
        reportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(resolvedAtAliasBody.data.items.length >= 1);
  assert.ok(resolvedAtAliasBody.data.items.every((item) => item.reportResolvedAt === resolvedAt));

  const exactReportResolvedAt = await fetch(`${baseUrl}/api/v1/admin/appeals?reportResolvedAt=${encodeURIComponent(resolvedAt!)}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(exactReportResolvedAt.status, 200);

  const exactReportResolvedAtBody = (await exactReportResolvedAt.json()) as {
    data: {
      items: Array<{
        reportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(exactReportResolvedAtBody.data.items.length >= 1);
  assert.ok(exactReportResolvedAtBody.data.items.every((item) => item.reportResolvedAt === resolvedAt));

  const exactResolvedAtAlias = await fetch(`${baseUrl}/api/v1/admin/appeals?resolvedAt=${encodeURIComponent(resolvedAt!)}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(exactResolvedAtAlias.status, 200);

  const exactResolvedAtAliasBody = (await exactResolvedAtAlias.json()) as {
    data: {
      items: Array<{
        reportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(exactResolvedAtAliasBody.data.items.length >= 1);
  assert.ok(exactResolvedAtAliasBody.data.items.every((item) => item.reportResolvedAt === resolvedAt));

  for (const alias of ['resolved', 'reportResolved'] as const) {
    const exactAliasResponse: Response = await fetch(`${baseUrl}/api/v1/admin/appeals?${alias}=${encodeURIComponent(resolvedAt!)}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(exactAliasResponse.status, 200);

    const exactAliasBody = (await exactAliasResponse.json()) as {
      data: {
        items: Array<{
          reportResolvedAt: string | null;
        }>;
      };
    };
    assert.ok(exactAliasBody.data.items.length >= 1);
    assert.ok(exactAliasBody.data.items.every((item) => item.reportResolvedAt === resolvedAt));
  }
});

test('admin appeals list filters by immutable sourceReportResolvedAt window and rejects invalid sourceReportResolvedAt filters', async () => {
  const all = await fetch(`${baseUrl}/api/v1/admin/appeals`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(all.status, 200);

  const allBody = (await all.json()) as {
    data: {
      items: Array<{
        appealId: string;
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  const sourceResolvedAt = allBody.data.items.find((item) => item.sourceReportResolvedAt !== null)?.sourceReportResolvedAt;
  assert.ok(sourceResolvedAt);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?sourceReportResolvedFrom=${encodeURIComponent(sourceResolvedAt!)}&sourceReportResolvedTo=${encodeURIComponent(sourceResolvedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);

  const filteredBody = (await filtered.json()) as {
    data: {
      items: Array<{
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(filteredBody.data.items.length >= 1);
  assert.ok(filteredBody.data.items.every((item) => item.sourceReportResolvedAt === sourceResolvedAt));

  const sourceResolvedAtAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals?sourceResolvedAtFrom=${encodeURIComponent(sourceResolvedAt!)}&sourceResolvedAtTo=${encodeURIComponent(sourceResolvedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(sourceResolvedAtAlias.status, 200);

  const sourceResolvedAtAliasBody = (await sourceResolvedAtAlias.json()) as {
    data: {
      items: Array<{
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(sourceResolvedAtAliasBody.data.items.length >= 1);
  assert.ok(sourceResolvedAtAliasBody.data.items.every((item) => item.sourceReportResolvedAt === sourceResolvedAt));

  const invalidFormat = await fetch(`${baseUrl}/api/v1/admin/appeals?sourceReportResolvedFrom=not-a-date`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(invalidFormat.status, 400);

  const invalidFormatBody = (await invalidFormat.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(invalidFormatBody.error.code, 'VALIDATION_ERROR');
  assert.equal(invalidFormatBody.error.details?.reason, 'invalid_appeal_source_report_resolved_at_filter');

  const invalidRange = await fetch(
    `${baseUrl}/api/v1/admin/appeals?sourceReportResolvedFrom=${encodeURIComponent('2026-03-10T00:00:01.000Z')}&sourceReportResolvedTo=${encodeURIComponent('2026-03-10T00:00:00.000Z')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(invalidRange.status, 400);

  const invalidRangeBody = (await invalidRange.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(invalidRangeBody.error.code, 'VALIDATION_ERROR');
  assert.equal(invalidRangeBody.error.details?.reason, 'invalid_appeal_source_report_resolved_at_range');
});

test('admin appeals list accepts sourceResolvedFrom/sourceResolvedTo aliases for immutable sourceReportResolvedAt window', async () => {
  const all = await fetch(`${baseUrl}/api/v1/admin/appeals`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(all.status, 200);

  const allBody = (await all.json()) as {
    data: {
      items: Array<{
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  const sourceResolvedAt = allBody.data.items.find((item) => item.sourceReportResolvedAt !== null)?.sourceReportResolvedAt;
  assert.ok(sourceResolvedAt);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?sourceResolvedFrom=${encodeURIComponent(sourceResolvedAt!)}&sourceResolvedTo=${encodeURIComponent(sourceResolvedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);

  const filteredBody = (await filtered.json()) as {
    data: {
      items: Array<{
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(filteredBody.data.items.length >= 1);
  assert.ok(filteredBody.data.items.every((item) => item.sourceReportResolvedAt === sourceResolvedAt));

  const exactSourceReportResolvedAt = await fetch(
    `${baseUrl}/api/v1/admin/appeals?sourceReportResolvedAt=${encodeURIComponent(sourceResolvedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(exactSourceReportResolvedAt.status, 200);

  const exactSourceReportResolvedAtBody = (await exactSourceReportResolvedAt.json()) as {
    data: {
      items: Array<{
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(exactSourceReportResolvedAtBody.data.items.length >= 1);
  assert.ok(exactSourceReportResolvedAtBody.data.items.every((item) => item.sourceReportResolvedAt === sourceResolvedAt));

  const exactSourceResolvedAtAlias = await fetch(`${baseUrl}/api/v1/admin/appeals?sourceResolvedAt=${encodeURIComponent(sourceResolvedAt!)}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(exactSourceResolvedAtAlias.status, 200);

  const exactSourceResolvedAtAliasBody = (await exactSourceResolvedAtAlias.json()) as {
    data: {
      items: Array<{
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(exactSourceResolvedAtAliasBody.data.items.length >= 1);
  assert.ok(exactSourceResolvedAtAliasBody.data.items.every((item) => item.sourceReportResolvedAt === sourceResolvedAt));

  for (const alias of ['sourceResolved', 'sourceReportResolved'] as const) {
    const exactAliasResponse: Response = await fetch(`${baseUrl}/api/v1/admin/appeals?${alias}=${encodeURIComponent(sourceResolvedAt!)}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(exactAliasResponse.status, 200);

    const exactAliasBody = (await exactAliasResponse.json()) as {
      data: {
        items: Array<{
          sourceReportResolvedAt: string | null;
        }>;
      };
    };
    assert.ok(exactAliasBody.data.items.length >= 1);
    assert.ok(exactAliasBody.data.items.every((item) => item.sourceReportResolvedAt === sourceResolvedAt));
  }
});

test('admin appeals list accepts sourceReportResolvedAtFrom/sourceReportResolvedAtTo aliases for immutable sourceReportResolvedAt window', async () => {
  const all = await fetch(`${baseUrl}/api/v1/admin/appeals`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(all.status, 200);

  const allBody = (await all.json()) as {
    data: {
      items: Array<{
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  const sourceResolvedAt = allBody.data.items.find((item) => item.sourceReportResolvedAt !== null)?.sourceReportResolvedAt;
  assert.ok(sourceResolvedAt);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals?sourceReportResolvedAtFrom=${encodeURIComponent(sourceResolvedAt!)}&sourceReportResolvedAtTo=${encodeURIComponent(sourceResolvedAt!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);

  const filteredBody = (await filtered.json()) as {
    data: {
      items: Array<{
        sourceReportResolvedAt: string | null;
      }>;
    };
  };
  assert.ok(filteredBody.data.items.length >= 1);
  assert.ok(filteredBody.data.items.every((item) => item.sourceReportResolvedAt === sourceResolvedAt));
});

test('admin appeals list rejects empty reasonContains filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/appeals?reasonContains=%20%20`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_appeal_reason_filter');
});

test('admin appeals list rejects empty reviewNoteContains/reviewReasonContains filter', async () => {
  for (const query of ['reviewNoteContains=%20%20', 'reviewReasonContains=%20%20']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_note_filter');
  }
});

test('admin appeals list accepts note/reason/evidence aliases for review filters', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '76c0d815-33ca-441d-a23d-1953a990af11',
      type: 'other',
      reason: 'Create a reviewed appeal so note/evidence aliases can filter the admin appeals list.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Prepare the source report so appeal review alias filtering has a resolved report to inspect.',
      evidenceUrls: ['https://evidence.example.com/admin-appeal-alias-report-review']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so note/evidence aliases can filter the reviewed admin appeals list.',
      evidenceUrls: ['https://evidence.example.com/admin-appeal-alias-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Alias review note for admin appeals list filter regression coverage.',
      evidenceUrls: ['https://evidence.example.com/admin-appeal-alias-review-proof']
    })
  });
  assert.equal(appealReview.status, 200);

  for (const query of [
    `status=accepted&noteContains=${encodeURIComponent('alias review note')}&evidenceUrlContains=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReviewNoteContains=${encodeURIComponent('alias review note')}&latestReviewEvidenceUrlContains=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReviewNote=${encodeURIComponent('alias review note')}&latestReviewEvidenceUrl=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestNote=${encodeURIComponent('alias review note')}&latestEvidenceUrl=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReviewReasonContains=${encodeURIComponent('alias review note')}&latestReviewEvidenceUrl=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReasonContains=${encodeURIComponent('alias review note')}&latestReviewEvidenceUrl=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReviewReason=${encodeURIComponent('alias review note')}&reviewEvidenceUrl=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReason=${encodeURIComponent('alias review note')}&reviewEvidenceUrl=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReviewReason=${encodeURIComponent('alias review note')}&latestReviewEvidenceContains=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReason=${encodeURIComponent('alias review note')}&latestReviewEvidenceContains=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestNote=${encodeURIComponent('alias review note')}&latestEvidenceUrlContains=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestNote=${encodeURIComponent('alias review note')}&latestEvidenceContains=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReviewReason=${encodeURIComponent('alias review note')}&latestReviewEvidence=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&latestReason=${encodeURIComponent('alias review note')}&latestEvidence=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&reviewReasonContains=${encodeURIComponent('alias review note')}&evidenceUrl=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&reviewReason=${encodeURIComponent('alias review note')}&reviewEvidenceUrl=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&reason=${encodeURIComponent('alias review note')}&reviewEvidenceContains=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&reason=${encodeURIComponent('alias review note')}&reviewEvidence=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&reason=${encodeURIComponent('alias review note')}&evidenceContains=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&reason=${encodeURIComponent('alias review note')}&evidence=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&note=${encodeURIComponent('alias review note')}&evidenceUrl=${encodeURIComponent('alias-review-proof')}`,
    `status=accepted&reason=${encodeURIComponent('alias review note')}&evidenceUrl=${encodeURIComponent('alias-review-proof')}`
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 200);

    const body = (await response.json()) as {
      data: {
        items: Array<{ appealId: string }>;
      };
    };
    assert.equal(body.data.items.length, 1);
    assert.equal(body.data.items[0]?.appealId, submitBody.data.appealId);
  }
});

test('admin appeals list accepts submitNote/submitNoteContains/appealReason/appealReasonContains/appealNote/appealNoteContains/sourceReason/sourceReportReason/sourceReasonContains/sourceReportReasonContains aliases for submit/report reason filters', async () => {
  for (const query of [
    `submitNote=${encodeURIComponent('accepted for filtered admin listing')}&sourceReason=${encodeURIComponent('malicious content and repeated spam payload')}`,
    `submitNoteContains=${encodeURIComponent('accepted for filtered admin listing')}&sourceReason=${encodeURIComponent('malicious content and repeated spam payload')}`,
    `submitNoteContains=${encodeURIComponent('accepted for filtered admin listing')}&sourceReportReason=${encodeURIComponent('malicious content and repeated spam payload')}`,
    `submitNoteContains=${encodeURIComponent('accepted for filtered admin listing')}&sourceReasonContains=${encodeURIComponent('malicious content and repeated spam payload')}`,
    `submitNoteContains=${encodeURIComponent('accepted for filtered admin listing')}&sourceReportReasonContains=${encodeURIComponent('malicious content and repeated spam payload')}`,
    `appealReason=${encodeURIComponent('accepted for filtered admin listing')}&sourceReason=${encodeURIComponent('malicious content and repeated spam payload')}`,
    `appealReasonContains=${encodeURIComponent('accepted for filtered admin listing')}&sourceReason=${encodeURIComponent('malicious content and repeated spam payload')}`,
    `appealNote=${encodeURIComponent('accepted for filtered admin listing')}&sourceReason=${encodeURIComponent('malicious content and repeated spam payload')}`,
    `appealNoteContains=${encodeURIComponent('accepted for filtered admin listing')}&sourceReason=${encodeURIComponent('malicious content and repeated spam payload')}`
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 200);

    const body = (await response.json()) as {
      data: {
        items: Array<{ appealId: string }>;
      };
    };
    assert.equal(body.data.items.length, 1);
  }
});

test('admin appeals list rejects empty submitReasonContains/submitNote/submitNoteContains/appealReason/appealReasonContains/appealNote/appealNoteContains filters', async () => {
  for (const query of ['submitReasonContains=%20%20', 'submitNote=%20%20', 'submitNoteContains=%20%20', 'appealReason=%20%20', 'appealReasonContains=%20%20', 'appealNote=%20%20', 'appealNoteContains=%20%20']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_submit_reason_filter');
  }
});

test('admin appeals list rejects empty reportReasonContains/sourceReason/sourceReportReason/sourceReasonContains/sourceReportReasonContains filters', async () => {
  for (const query of ['reportReasonContains=%20%20', 'sourceReason=%20%20', 'sourceReportReason=%20%20', 'sourceReasonContains=%20%20', 'sourceReportReasonContains=%20%20']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_report_reason_filter');
  }
});

test('admin appeals list rejects empty submitEvidenceUrlContains/submitEvidenceContains/appealEvidence/appealEvidenceContains/appealEvidenceUrl/appealEvidenceUrlContains filters', async () => {
  for (const query of ['submitEvidenceUrlContains=%20%20', 'submitEvidenceContains=%20%20', 'appealEvidence=%20%20', 'appealEvidenceContains=%20%20', 'appealEvidenceUrl=%20%20', 'appealEvidenceUrlContains=%20%20']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_submit_evidence_url_filter');
  }
});

test('admin appeals list rejects empty reviewEvidenceUrlContains/reviewEvidenceContains/evidenceContains filters', async () => {
  for (const query of ['reviewEvidenceUrlContains=%20%20', 'reviewEvidenceContains=%20%20', 'evidenceContains=%20%20']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(response.status, 400);

    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_evidence_url_filter');
  }
});

test('admin appeals list rejects empty noteContains/evidenceUrlContains/latestReview* aliases', async () => {
  for (const query of [
    'noteContains=%20%20',
    'note=%20%20',
    'latestReviewNoteContains=%20%20',
    'latestReviewNote=%20%20',
    'latestNote=%20%20',
    'latestReviewReasonContains=%20%20',
    'latestReasonContains=%20%20',
    'latestReason=%20%20'
  ]) {
    const invalidNote = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(invalidNote.status, 400);

    const invalidNoteBody = (await invalidNote.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(invalidNoteBody.error.code, 'VALIDATION_ERROR');
    assert.equal(invalidNoteBody.error.details?.reason, 'invalid_appeal_review_note_filter');
  }

  for (const query of [
    'evidenceContains=%20%20',
    'evidenceUrlContains=%20%20',
    'latestReviewEvidenceUrlContains=%20%20',
    'latestReviewEvidenceContains=%20%20',
    'latestReviewEvidenceUrl=%20%20',
    'latestReviewEvidence=%20%20',
    'latestEvidenceUrlContains=%20%20',
    'latestEvidenceContains=%20%20',
    'latestEvidenceUrl=%20%20',
    'latestEvidence=%20%20',
    'reviewEvidence=%20%20',
    'evidence=%20%20'
  ]) {
    const invalidEvidence = await fetch(`${baseUrl}/api/v1/admin/appeals?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(invalidEvidence.status, 400);

    const invalidEvidenceBody = (await invalidEvidence.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(invalidEvidenceBody.error.code, 'VALIDATION_ERROR');
    assert.equal(invalidEvidenceBody.error.details?.reason, 'invalid_appeal_review_evidence_url_filter');
  }
});

test('admin appeals cursor rejects filter mismatch when filters change between requests', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: 'a1b2c3d4-1111-4222-8333-abcdefabcdef',
      type: 'other',
      reason: 'Seed a reviewed appeal row so cursor mismatch can cover reviewedByUserId filtering.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Prepare a reviewed appeal so reviewer filter cursor hashing can be regression tested.',
      evidenceUrls: ['https://evidence.example.com/reviewer-filter-proof']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Seed an appeal so admin list cursor filter mismatch can be regression tested.',
      evidenceUrls: ['https://evidence.example.com/appeal-submit-cursor-proof']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string; operationId: string; auditId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accept the seeded appeal so reviewer filter cursor hashing can be regression tested.',
      evidenceUrls: ['https://evidence.example.com/appeal-reviewer-filter-proof']
    })
  });
  assert.equal(appealReview.status, 200);
  const reviewBody = (await appealReview.json()) as { data: { auditId: string } };

  const first = await fetch(`${baseUrl}/api/v1/admin/appeals?status=accepted&sourceReportStatus=action_taken&reasonContains=${encodeURIComponent('cursor mismatch can be regression tested')}&submitReasonContains=${encodeURIComponent('admin list cursor filter mismatch can be regression tested')}&reportReasonContains=${encodeURIComponent('reviewed appeal row')}&submitEvidenceUrlContains=${encodeURIComponent('appeal-submit-cursor-proof')}&reviewNoteContains=${encodeURIComponent('reviewer filter cursor hashing')}&reviewEvidenceUrlContains=${encodeURIComponent('appeal-reviewer-filter-proof')}&reportId=${reportBody.data.id}&operationId=${submitBody.data.operationId}&submitAuditId=${submitBody.data.auditId}&reviewAuditId=${reviewBody.data.auditId}&appellantUserId=00000000-0000-0000-0000-000000000001&reviewedByUserId=00000000-0000-0000-0000-000000000777&createdFrom=${encodeURIComponent('2026-03-10T00:00:00.000Z')}&sourceReportResolvedFrom=${encodeURIComponent('2026-03-09T00:00:00.000Z')}&limit=1`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(first.status, 200);

  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=accepted&sourceReportStatus=escalated&reasonContains=${encodeURIComponent('different-reason-fragment')}&submitReasonContains=${encodeURIComponent('different-submit-reason-fragment')}&reportReasonContains=${encodeURIComponent('different-report-reason-fragment')}&submitEvidenceUrlContains=${encodeURIComponent('different-submit-evidence-fragment')}&reviewNoteContains=${encodeURIComponent('different breadcrumb')}&reviewEvidenceUrlContains=${encodeURIComponent('different-evidence-fragment')}&reportId=00000000-0000-0000-0000-000000000002&operationId=00000000-0000-0000-0000-000000000002&submitAuditId=00000000-0000-0000-0000-000000000002&reviewAuditId=00000000-0000-0000-0000-000000000002&appellantUserId=00000000-0000-0000-0000-000000000002&reviewedByUserId=00000000-0000-0000-0000-000000000777&createdFrom=${encodeURIComponent('2026-03-11T00:00:00.000Z')}&sourceReportResolvedFrom=${encodeURIComponent('2026-03-10T00:00:00.000Z')}&cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(second.status, 400);

  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('admin appeals cursor rejects endpoint mismatch from a different admin list', async () => {
  const mismatchedCursor = encodeCursor(
    {
      endpoint: 'GET:/admin/legal-requests',
      sortKey: '2026-03-10T00:00:00.000Z',
      id: '00000000-0000-0000-0000-000000000001',
      issuedAt: '2026-03-10T00:00:00.000Z',
      filterHash: createHash('sha256')
        .update(
          JSON.stringify({
            status: 'submitted',
            reportStatus: null,
            sourceReportStatus: null,
            reportTargetType: null,
            reportTargetId: null,
            reportType: null,
            subjectUserId: null,
            reporterUserId: null,
            reviewAction: null,
            reasonContains: null,
            submitReasonContains: null,
            reportReasonContains: null,
            submitEvidenceUrlContains: null,
            reviewNoteContains: null,
            reviewEvidenceUrlContains: null,
            reportId: null,
            operationId: null,
            submitAuditId: null,
            reviewAuditId: null,
            appellantUserId: null,
            reviewedByUserId: null,
            createdFrom: null,
            createdTo: null,
            reviewedFrom: null,
            reviewedTo: null,
            reportResolvedFrom: null,
            reportResolvedTo: null,
            sourceReportResolvedFrom: null,
            sourceReportResolvedTo: null
          })
        )
        .digest('hex')
    },
    process.env.CURSOR_SIGNING_SECRET!
  );

  const response = await fetch(
    `${baseUrl}/api/v1/admin/appeals?status=submitted&cursor=${encodeURIComponent(mismatchedCursor)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'cursor_endpoint_mismatch');
});

test('admin appeals cursor rejects expired cursors', async () => {
  const expiredCursor = encodeCursor(
    {
      endpoint: 'GET:/admin/appeals',
      sortKey: '2026-03-10T00:00:00.000Z',
      id: '00000000-0000-0000-0000-000000000001',
      issuedAt: '2026-03-08T00:00:00.000Z',
      filterHash: createHash('sha256')
        .update(
          JSON.stringify({
            status: 'submitted',
            reportStatus: null,
            sourceReportStatus: null,
            reportTargetType: null,
            reportTargetId: null,
            reportType: null,
            subjectUserId: null,
            reporterUserId: null,
            reviewAction: null,
            reasonContains: null,
            submitReasonContains: null,
            reportReasonContains: null,
            submitEvidenceUrlContains: null,
            reviewNoteContains: null,
            reviewEvidenceUrlContains: null,
            reportId: null,
            operationId: null,
            submitAuditId: null,
            reviewAuditId: null,
            appellantUserId: null,
            reviewedByUserId: null,
            createdFrom: null,
            createdTo: null,
            reviewedFrom: null,
            reviewedTo: null,
            reportResolvedFrom: null,
            reportResolvedTo: null,
            sourceReportResolvedFrom: null,
            sourceReportResolvedTo: null
          })
        )
        .digest('hex')
    },
    process.env.CURSOR_SIGNING_SECRET!
  );

  const response = await fetch(`${baseUrl}/api/v1/admin/appeals?status=submitted&cursor=${encodeURIComponent(expiredCursor)}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(response.status, 400);

  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'cursor_expired');
});

test('admin can fetch submitted appeal details', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');
  const submit = await fetch(`${baseUrl}/api/v1/reports/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Please inspect the submitted appeal details including evidence and status.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/admin-detail']
    })
  });

  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string; operationId: string; auditId: string } };

  const response = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    data: {
      appealId: string;
      id: string;
      reportId: string;
      appellantUserId: string;
      reason: string;
      evidenceUrls: string[];
      status: string;
      operationId: string;
      submitAuditId: string;
      reviewedByUserId: string | null;
      reviewedAt: string | null;
      reviewNote: string | null;
      reviewAction: string | null;
      reviewAuditId: string | null;
      reportReason: string | null;
      reportTargetType: string | null;
      reportTargetId: string | null;
      reportType: string | null;
      subjectUserId: string | null;
      reporterUserId: string | null;
      sourceReportStatus: string;
      reportStatus: string;
      reportResolvedAt: string | null;
    };
  };

  assert.equal(body.data.appealId, submitBody.data.appealId);
  assert.equal(body.data.id, body.data.appealId);
  assert.equal(body.data.appellantUserId, '00000000-0000-0000-0000-000000000001');
  assert.equal(body.data.status, 'submitted');
  assert.equal(body.data.operationId, submitBody.data.operationId);
  assert.equal(body.data.submitAuditId, submitBody.data.auditId);
  assert.deepEqual(body.data.evidenceUrls, ['https://evidence.duel-feed.local/appeals/admin-detail']);
  assert.equal(body.data.reviewedByUserId, null);
  assert.equal(body.data.reviewedAt, null);
  assert.equal(body.data.reviewNote, null);
  assert.equal(body.data.reviewAction, null);
  assert.equal(body.data.reviewAuditId, null);
  assert.equal(body.data.reportReason, 'Malicious content and repeated spam payload in match description');
  assert.equal(body.data.reportTargetType, 'match');
  assert.equal(body.data.reportTargetId, 'af58ca31-7d77-47cc-a371-ac0fd2fcefb2');
  assert.equal(body.data.reportType, 'spam');
  assert.equal(body.data.subjectUserId, '00000000-0000-0000-0000-000000000001');
  assert.equal(body.data.reporterUserId, '00000000-0000-0000-0000-000000000010');
  assert.equal(body.data.sourceReportStatus, 'action_taken');
  assert.equal(body.data.reportStatus, 'escalated');
  assert.ok(body.data.reportResolvedAt);
});

test('admin can fetch append-only appeal review history', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');
  const submit = await fetch(`${baseUrl}/api/v1/reports/4f4d57d3-f6eb-4f98-b4ad-678834f0ab71/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Seed one appeal so review history can expose the append-only decision row.'
    })
  });

  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const acceptedReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accept this appeal so the new history endpoint returns the persisted review row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/history-accepted']
    })
  });
  assert.equal(acceptedReview.status, 200);

  const response = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: {
      appealId: string;
      reportId: string;
      total: number;
      items: Array<{
        reviewId: string;
        auditId: string;
        appealId: string;
        reportId: string;
        reviewerUserId: string;
        decision: string;
        action: string;
        note: string;
        evidenceUrls: string[];
        createdAt: string;
      }>;
    };
  };
  assert.equal(body.data.appealId, submitBody.data.appealId);
  assert.equal(body.data.reportId, '4f4d57d3-f6eb-4f98-b4ad-678834f0ab71');
  assert.equal(body.data.total, 1);
  assert.equal(body.data.items.length, 1);
  assert.equal(body.data.items[0]?.appealId, submitBody.data.appealId);
  assert.equal(body.data.items[0]?.reviewerUserId, '00000000-0000-0000-0000-000000000777');
  assert.equal(body.data.items[0]?.decision, 'accepted');
  assert.equal(body.data.items[0]?.action, 'restore');
  assert.deepEqual(body.data.items[0]?.evidenceUrls, ['https://evidence.duel-feed.local/appeals/history-accepted']);
  assert.match(body.data.items[0]?.note ?? '', /history endpoint/i);
  assert.ok(body.data.items[0]?.reviewId);
  assert.equal(body.data.items[0]?.auditId, body.data.items[0]?.reviewId);
  assert.ok(body.data.items[0]?.createdAt);
});

test('admin appeal review history can filter by decision', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const firstReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d001',
      type: 'spam',
      reason: 'Create one actionable report whose appeal review will be accepted for decision filtering.'
    })
  });
  assert.equal(firstReport.status, 201);
  const firstReportBody = (await firstReport.json()) as { data: { id: string } };

  const firstReportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${firstReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the first report before seeding an accepted appeal review row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-accepted-report']
    })
  });
  assert.equal(firstReportReview.status, 200);

  const firstSubmit = await fetch(`${baseUrl}/api/v1/reports/${firstReportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit the accepted appeal row used by the review history decision filter.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-accepted-submit']
    })
  });
  assert.equal(firstSubmit.status, 202);
  const firstSubmitBody = (await firstSubmit.json()) as { data: { appealId: string } };

  const acceptedReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${firstSubmitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row for appeal history decision filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-accepted-review']
    })
  });
  assert.equal(acceptedReview.status, 200);

  const secondReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d002',
      type: 'spam',
      reason: 'Create a second actionable report whose appeal review will be rejected for decision filtering.'
    })
  });
  assert.equal(secondReport.status, 201);
  const secondReportBody = (await secondReport.json()) as { data: { id: string } };

  const secondReportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${secondReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the second report before seeding a rejected appeal review row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-rejected-report']
    })
  });
  assert.equal(secondReportReview.status, 200);

  const secondSubmit = await fetch(`${baseUrl}/api/v1/reports/${secondReportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit the rejected appeal row used by the review history decision filter.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-rejected-submit']
    })
  });
  assert.equal(secondSubmit.status, 202);
  const secondSubmitBody = (await secondSubmit.json()) as { data: { appealId: string } };

  const rejectedReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${secondSubmitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'rejected',
      note: 'Rejected review row for appeal history decision filtering.',
      evidenceUrls: []
    })
  });
  assert.equal(rejectedReview.status, 200);

  const acceptedOnly = await fetch(`${baseUrl}/api/v1/admin/appeals/${firstSubmitBody.data.appealId}/reviews?decision=accepted`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(acceptedOnly.status, 200);
  const acceptedOnlyBody = (await acceptedOnly.json()) as {
    data: { total: number; items: Array<{ decision: string; action: string; note: string }> };
  };
  assert.equal(acceptedOnlyBody.data.total, 1);
  assert.equal(acceptedOnlyBody.data.items.length, 1);
  assert.ok(acceptedOnlyBody.data.items.every((item) => item.decision === 'accepted'));
  assert.ok(acceptedOnlyBody.data.items.every((item) => item.action === 'restore'));

  const rejectedOnly = await fetch(`${baseUrl}/api/v1/admin/appeals/${secondSubmitBody.data.appealId}/reviews?decision=rejected`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(rejectedOnly.status, 200);
  const rejectedOnlyBody = (await rejectedOnly.json()) as {
    data: { total: number; items: Array<{ decision: string; action: string; note: string }> };
  };
  assert.equal(rejectedOnlyBody.data.total, 1);
  assert.equal(rejectedOnlyBody.data.items.length, 1);
  assert.ok(rejectedOnlyBody.data.items.every((item) => item.decision === 'rejected'));
  assert.ok(rejectedOnlyBody.data.items.every((item) => item.action === 'none'));

  for (const query of ['decision=accepted', 'status=accepted', 'state=accepted', 'reviewDecision=accepted', 'reviewStatus=accepted', 'reviewState=accepted']) {
    const acceptedByAlias = await fetch(`${baseUrl}/api/v1/admin/appeals/${firstSubmitBody.data.appealId}/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(acceptedByAlias.status, 200);
    const acceptedByAliasBody = (await acceptedByAlias.json()) as {
      data: { total: number; items: Array<{ decision: string; action: string }> };
    };
    assert.equal(acceptedByAliasBody.data.total, 1);
    assert.equal(acceptedByAliasBody.data.items.length, 1);
    assert.ok(acceptedByAliasBody.data.items.every((item) => item.decision === 'accepted'));
    assert.ok(acceptedByAliasBody.data.items.every((item) => item.action === 'restore'));
  }
});

test('admin appeal review history can filter by action', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d004',
      type: 'spam',
      reason: 'Create a report so action filtering can target a persisted appeal review row.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before seeding an action-specific appeal review row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-action-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so the review history can be filtered by action.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-action-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const acceptedReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row for appeal history action filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-action-review']
    })
  });
  assert.equal(acceptedReview.status, 200);

  const restoreOnly = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?action=restore`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(restoreOnly.status, 200);
  const restoreOnlyBody = (await restoreOnly.json()) as {
    data: { total: number; items: Array<{ action: string; decision: string }> };
  };
  assert.equal(restoreOnlyBody.data.total, 1);
  assert.equal(restoreOnlyBody.data.items.length, 1);
  assert.ok(restoreOnlyBody.data.items.every((item) => item.action === 'restore'));
  assert.ok(restoreOnlyBody.data.items.every((item) => item.decision === 'accepted'));

  const noneOnly = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?action=none`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(noneOnly.status, 200);
  const noneOnlyBody = (await noneOnly.json()) as { data: { total: number; items: Array<unknown> } };
  assert.equal(noneOnlyBody.data.total, 0);
  assert.equal(noneOnlyBody.data.items.length, 0);

  const restoreByAlias = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewAction=restore`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(restoreByAlias.status, 200);
  const restoreByAliasBody = (await restoreByAlias.json()) as {
    data: { total: number; items: Array<{ action: string; decision: string }> };
  };
  assert.equal(restoreByAliasBody.data.total, 1);
  assert.equal(restoreByAliasBody.data.items.length, 1);
  assert.ok(restoreByAliasBody.data.items.every((item) => item.action === 'restore'));
  assert.ok(restoreByAliasBody.data.items.every((item) => item.decision === 'accepted'));
});

test('admin appeal review history can filter by reviewId and auditId/reviewAuditId aliases', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d099',
      type: 'spam',
      reason: 'Create a report so reviewId filtering can target a persisted appeal review row.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before seeding a reviewId-specific appeal review row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-review-id-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so the review history can be filtered by reviewId.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-review-id-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row for reviewId filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-review-id-review']
    })
  });
  assert.equal(appealReview.status, 200);

  const allReviews = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(allReviews.status, 200);
  const allReviewsBody = (await allReviews.json()) as {
    data: {
      items: Array<{
        id: string;
        reviewId: string;
        auditId: string;
        reviewAuditId: string;
        reviewAudit: string;
        reviewerUserId: string;
        reviewerId: string;
        reviewerUser: string;
        reviewer: string;
        reviewedByUserId: string;
        reviewedById: string;
        reviewedByUser: string;
        reviewedBy: string;
        createdAt: string;
        reviewCreatedAt: string;
        reviewCreated: string;
        reviewedAt: string;
        reviewReviewedAt: string;
        reviewReviewed: string;
        decision: string;
        status: string;
        state: string;
        reviewDecision: string;
        action: string;
        reviewAction: string;
        note: string;
        reviewNote: string;
        evidenceUrls: string[];
        reviewEvidenceUrls: string[];
      }>;
    };
  };
  const reviewId = allReviewsBody.data.items[0]?.reviewId;
  const auditId = allReviewsBody.data.items[0]?.auditId;
  assert.ok(reviewId);
  assert.equal(allReviewsBody.data.items[0]?.id, reviewId);
  assert.equal(auditId, reviewId);
  assert.equal(allReviewsBody.data.items[0]?.reviewAuditId, reviewId);
  assert.equal(allReviewsBody.data.items[0]?.reviewAudit, reviewId);
  assert.equal(allReviewsBody.data.items[0]?.reviewedByUserId, allReviewsBody.data.items[0]?.reviewerUserId);
  assert.equal(allReviewsBody.data.items[0]?.reviewedById, allReviewsBody.data.items[0]?.reviewerUserId);
  assert.equal(allReviewsBody.data.items[0]?.reviewedByUser, allReviewsBody.data.items[0]?.reviewerUserId);
  assert.equal(allReviewsBody.data.items[0]?.reviewedBy, allReviewsBody.data.items[0]?.reviewerUserId);
  assert.equal(allReviewsBody.data.items[0]?.reviewerId, allReviewsBody.data.items[0]?.reviewerUserId);
  assert.equal(allReviewsBody.data.items[0]?.reviewerUser, allReviewsBody.data.items[0]?.reviewerUserId);
  assert.equal(allReviewsBody.data.items[0]?.reviewer, allReviewsBody.data.items[0]?.reviewerUserId);
  assert.equal(allReviewsBody.data.items[0]?.status, allReviewsBody.data.items[0]?.decision);
  assert.equal(allReviewsBody.data.items[0]?.state, allReviewsBody.data.items[0]?.decision);
  assert.equal(allReviewsBody.data.items[0]?.reviewDecision, allReviewsBody.data.items[0]?.decision);
  assert.equal(allReviewsBody.data.items[0]?.reviewAction, allReviewsBody.data.items[0]?.action);
  assert.equal(allReviewsBody.data.items[0]?.reviewNote, allReviewsBody.data.items[0]?.note);
  assert.deepEqual(allReviewsBody.data.items[0]?.reviewEvidenceUrls, allReviewsBody.data.items[0]?.evidenceUrls);
  assert.equal(allReviewsBody.data.items[0]?.reviewedAt, allReviewsBody.data.items[0]?.createdAt);
  assert.equal(allReviewsBody.data.items[0]?.reviewCreatedAt, allReviewsBody.data.items[0]?.createdAt);
  assert.equal(allReviewsBody.data.items[0]?.reviewCreated, allReviewsBody.data.items[0]?.createdAt);
  assert.equal(allReviewsBody.data.items[0]?.reviewReviewedAt, allReviewsBody.data.items[0]?.createdAt);
  assert.equal(allReviewsBody.data.items[0]?.reviewReviewed, allReviewsBody.data.items[0]?.createdAt);

  const filtered = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewId=${reviewId}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { total: number; items: Array<{ reviewId: string; decision: string }> };
  };
  assert.equal(filteredBody.data.total, 1);
  assert.equal(filteredBody.data.items.length, 1);
  assert.ok(filteredBody.data.items.every((item) => item.reviewId === reviewId));
  assert.ok(filteredBody.data.items.every((item) => item.decision === 'accepted'));

  const idAliasFiltered = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?id=${reviewId}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(idAliasFiltered.status, 200);
  const idAliasFilteredBody = (await idAliasFiltered.json()) as {
    data: { total: number; items: Array<{ reviewId: string; decision: string }> };
  };
  assert.equal(idAliasFilteredBody.data.total, 1);
  assert.equal(idAliasFilteredBody.data.items.length, 1);
  assert.ok(idAliasFilteredBody.data.items.every((item) => item.reviewId === reviewId));
  assert.ok(idAliasFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const auditFiltered = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?auditId=${auditId}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(auditFiltered.status, 200);
  const auditFilteredBody = (await auditFiltered.json()) as {
    data: { total: number; items: Array<{ reviewId: string; auditId: string; decision: string }> };
  };
  assert.equal(auditFilteredBody.data.total, 1);
  assert.equal(auditFilteredBody.data.items.length, 1);
  assert.ok(auditFilteredBody.data.items.every((item) => item.auditId === auditId));
  assert.ok(auditFilteredBody.data.items.every((item) => item.reviewId === reviewId));
  assert.ok(auditFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewAuditAliasFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewAuditId=${auditId}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewAuditAliasFiltered.status, 200);
  const reviewAuditAliasBody = (await reviewAuditAliasFiltered.json()) as {
    data: { total: number; items: Array<{ reviewId: string; auditId: string; decision: string }> };
  };
  assert.equal(reviewAuditAliasBody.data.total, 1);
  assert.equal(reviewAuditAliasBody.data.items.length, 1);
  assert.ok(reviewAuditAliasBody.data.items.every((item) => item.auditId === auditId));
  assert.ok(reviewAuditAliasBody.data.items.every((item) => item.reviewId === reviewId));
  assert.ok(reviewAuditAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewAuditShortAliasFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewAudit=${auditId}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewAuditShortAliasFiltered.status, 200);
  const reviewAuditShortAliasBody = (await reviewAuditShortAliasFiltered.json()) as {
    data: { total: number; items: Array<{ reviewId: string; auditId: string; decision: string }> };
  };
  assert.equal(reviewAuditShortAliasBody.data.total, 1);
  assert.equal(reviewAuditShortAliasBody.data.items.length, 1);
  assert.ok(reviewAuditShortAliasBody.data.items.every((item) => item.auditId === auditId));
  assert.ok(reviewAuditShortAliasBody.data.items.every((item) => item.reviewId === reviewId));
  assert.ok(reviewAuditShortAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const mismatchedReview = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewId=00000000-0000-0000-0000-000000000999`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(mismatchedReview.status, 200);
  const mismatchedBody = (await mismatchedReview.json()) as { data: { total: number; items: Array<unknown> } };
  assert.equal(mismatchedBody.data.total, 0);
  assert.equal(mismatchedBody.data.items.length, 0);
});

test('admin appeal review history accepts reviewUser*/reviewReviewer*/reviewReviewedBy* and reviewedBy/reviewer aliases for reviewer filter', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d003',
      type: 'spam',
      reason: 'Create a report so reviewer filtering can target a persisted appeal review row.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before seeding a reviewer-specific appeal review row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-reviewer-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so the review history can be filtered by reviewer.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-reviewer-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row for reviewerUserId filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-reviewer-review']
    })
  });
  assert.equal(appealReview.status, 200);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewerUserId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(filteredBody.data.total, 1);
  assert.equal(filteredBody.data.items.length, 1);
  assert.ok(filteredBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(filteredBody.data.items.every((item) => item.decision === 'accepted'));

  const aliasFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewedByUserId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(aliasFiltered.status, 200);
  const aliasFilteredBody = (await aliasFiltered.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(aliasFilteredBody.data.total, 1);
  assert.equal(aliasFilteredBody.data.items.length, 1);
  assert.ok(aliasFilteredBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(aliasFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewUserIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewUserId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewUserIdAlias.status, 200);
  const reviewUserIdAliasBody = (await reviewUserIdAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewUserIdAliasBody.data.total, 1);
  assert.equal(reviewUserIdAliasBody.data.items.length, 1);
  assert.ok(reviewUserIdAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewUserIdAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewUser=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewUserAlias.status, 200);
  const reviewUserAliasBody = (await reviewUserAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewUserAliasBody.data.total, 1);
  assert.equal(reviewUserAliasBody.data.items.length, 1);
  assert.ok(reviewUserAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewUserAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewReviewerUserIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewReviewerUserId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewReviewerUserIdAlias.status, 200);
  const reviewReviewerUserIdAliasBody = (await reviewReviewerUserIdAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewReviewerUserIdAliasBody.data.total, 1);
  assert.equal(reviewReviewerUserIdAliasBody.data.items.length, 1);
  assert.ok(reviewReviewerUserIdAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewReviewerUserIdAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewerUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewerUser=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewerUserAlias.status, 200);
  const reviewerUserAliasBody = (await reviewerUserAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewerUserAliasBody.data.total, 1);
  assert.equal(reviewerUserAliasBody.data.items.length, 1);
  assert.ok(reviewerUserAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewerUserAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewerIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewerId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewerIdAlias.status, 200);
  const reviewerIdAliasBody = (await reviewerIdAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewerIdAliasBody.data.total, 1);
  assert.equal(reviewerIdAliasBody.data.items.length, 1);
  assert.ok(reviewerIdAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewerIdAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewerAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewer=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewerAlias.status, 200);
  const reviewerAliasBody = (await reviewerAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewerAliasBody.data.total, 1);
  assert.equal(reviewerAliasBody.data.items.length, 1);
  assert.ok(reviewerAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewerAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewReviewedByUserIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewReviewedByUserId=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewReviewedByUserIdAlias.status, 200);
  const reviewReviewedByUserIdAliasBody = (await reviewReviewedByUserIdAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewReviewedByUserIdAliasBody.data.total, 1);
  assert.equal(reviewReviewedByUserIdAliasBody.data.items.length, 1);
  assert.ok(reviewReviewedByUserIdAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewReviewedByUserIdAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewedByUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewedByUser=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedByUserAlias.status, 200);
  const reviewedByUserAliasBody = (await reviewedByUserAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewedByUserAliasBody.data.total, 1);
  assert.equal(reviewedByUserAliasBody.data.items.length, 1);
  assert.ok(reviewedByUserAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewedByUserAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewedByIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewedById=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedByIdAlias.status, 200);
  const reviewedByIdAliasBody = (await reviewedByIdAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewedByIdAliasBody.data.total, 1);
  assert.equal(reviewedByIdAliasBody.data.items.length, 1);
  assert.ok(reviewedByIdAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewedByIdAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewedByAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewedBy=00000000-0000-0000-0000-000000000777`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedByAlias.status, 200);
  const reviewedByAliasBody = (await reviewedByAlias.json()) as {
    data: { total: number; items: Array<{ reviewerUserId: string; decision: string }> };
  };
  assert.equal(reviewedByAliasBody.data.total, 1);
  assert.equal(reviewedByAliasBody.data.items.length, 1);
  assert.ok(reviewedByAliasBody.data.items.every((item) => item.reviewerUserId === '00000000-0000-0000-0000-000000000777'));
  assert.ok(reviewedByAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const mismatchedReviewer = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewerUserId=00000000-0000-0000-0000-000000000999`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(mismatchedReviewer.status, 200);
  const mismatchedBody = (await mismatchedReviewer.json()) as { data: { total: number; items: Array<unknown> } };
  assert.equal(mismatchedBody.data.total, 0);
  assert.equal(mismatchedBody.data.items.length, 0);
});

test('admin appeal review history can filter by createdAt window', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d005',
      type: 'spam',
      reason: 'Create a report so review history can be filtered by createdAt window.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before seeding a createdAt-window appeal review row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-created-at-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so the review history can be filtered by createdAt window.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-created-at-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row for createdAt window filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-created-at-review']
    })
  });
  assert.equal(appealReview.status, 200);

  const allReviews = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(allReviews.status, 200);
  const allReviewsBody = (await allReviews.json()) as {
    data: { items: Array<{ createdAt: string; decision: string }> };
  };
  const createdAt = allReviewsBody.data.items[0]?.createdAt;
  assert.ok(createdAt);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?createdFrom=${encodeURIComponent(createdAt)}&createdTo=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(filteredBody.data.total, 1);
  assert.equal(filteredBody.data.items.length, 1);
  assert.ok(filteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(filteredBody.data.items.every((item) => item.decision === 'accepted'));

  const emptyWindow = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?createdFrom=2099-01-01T00:00:00.000Z`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(emptyWindow.status, 200);
  const emptyWindowBody = (await emptyWindow.json()) as { data: { total: number; items: Array<unknown> } };
  assert.equal(emptyWindowBody.data.total, 0);
  assert.equal(emptyWindowBody.data.items.length, 0);
});

test('admin appeal review history accepts reviewedFrom/reviewedTo aliases for createdAt window', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d105',
      type: 'spam',
      reason: 'Create a report so reviewedAt aliases can filter appeal review history.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before seeding an appeal review row for reviewedAt alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-reviewed-at-alias-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so reviewedAt aliases can target the review history row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-reviewed-at-alias-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row for reviewedAt alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-reviewed-at-alias-review']
    })
  });
  assert.equal(appealReview.status, 200);

  const allReviews = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(allReviews.status, 200);
  const allReviewsBody = (await allReviews.json()) as {
    data: { items: Array<{ createdAt: string; decision: string }> };
  };
  const createdAt = allReviewsBody.data.items[0]?.createdAt;
  assert.ok(createdAt);

  const filtered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewedFrom=${encodeURIComponent(createdAt)}&reviewedTo=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(filtered.status, 200);
  const filteredBody = (await filtered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(filteredBody.data.total, 1);
  assert.equal(filteredBody.data.items.length, 1);
  assert.ok(filteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(filteredBody.data.items.every((item) => item.decision === 'accepted'));
});

test('admin appeal review history accepts createdAt/reviewedAt exact-match aliases for createdAt window', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d155',
      type: 'spam',
      reason: 'Create a report so reviewedAt exact-match can target a single appeal review row.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before seeding an appeal review row for reviewedAt exact-match filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-reviewed-at-exact-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so reviewedAt exact-match can filter the review history row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-reviewed-at-exact-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row for reviewedAt exact-match filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-reviewed-at-exact-review']
    })
  });
  assert.equal(appealReview.status, 200);

  const allReviews = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(allReviews.status, 200);
  const allReviewsBody = (await allReviews.json()) as {
    data: { items: Array<{ createdAt: string; decision: string }> };
  };
  const createdAt = allReviewsBody.data.items[0]?.createdAt;
  assert.ok(createdAt);

  const createdAtFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?createdAt=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(createdAtFiltered.status, 200);
  const createdAtFilteredBody = (await createdAtFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(createdAtFilteredBody.data.total, 1);
  assert.equal(createdAtFilteredBody.data.items.length, 1);
  assert.ok(createdAtFilteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(createdAtFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewedAtFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewedAt=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedAtFiltered.status, 200);
  const reviewedAtFilteredBody = (await reviewedAtFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewedAtFilteredBody.data.total, 1);
  assert.equal(reviewedAtFilteredBody.data.items.length, 1);
  assert.ok(reviewedAtFilteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewedAtFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewAtFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewAt=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewAtFiltered.status, 200);
  const reviewAtFilteredBody = (await reviewAtFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewAtFilteredBody.data.total, 1);
  assert.equal(reviewAtFilteredBody.data.items.length, 1);
  assert.ok(reviewAtFilteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewAtFilteredBody.data.items.every((item) => item.decision === 'accepted'));
});

test('admin appeal review history accepts createdAtFrom/createdAtTo, reviewCreatedAtFrom/reviewCreatedAtTo, reviewCreatedFrom/reviewCreatedTo, reviewedAtFrom/reviewedAtTo, reviewReviewedAtFrom/reviewReviewedAtTo, reviewReviewedFrom/reviewReviewedTo, and reviewAtFrom/reviewAtTo aliases for createdAt window', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d205',
      type: 'spam',
      reason: 'Create a report so createdAt/reviewedAt aliases can filter appeal review history.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before seeding a review row for createdAt/reviewedAt alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-created-at-alt-alias-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so createdAt/reviewedAt aliases can target the review history row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-created-at-alt-alias-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row for createdAt/reviewedAt alias filtering.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-created-at-alt-alias-review']
    })
  });
  assert.equal(appealReview.status, 200);

  const allReviews = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(allReviews.status, 200);
  const allReviewsBody = (await allReviews.json()) as {
    data: { items: Array<{ createdAt: string; decision: string }> };
  };
  const createdAt = allReviewsBody.data.items[0]?.createdAt;
  assert.ok(createdAt);

  const createdAtFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?createdAtFrom=${encodeURIComponent(createdAt)}&createdAtTo=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(createdAtFiltered.status, 200);
  const createdAtFilteredBody = (await createdAtFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(createdAtFilteredBody.data.total, 1);
  assert.equal(createdAtFilteredBody.data.items.length, 1);
  assert.ok(createdAtFilteredBody.data.items.every((item) => item.createdAt === createdAt));

  const createdExactAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?created=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(createdExactAlias.status, 200);
  const createdExactAliasBody = (await createdExactAlias.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(createdExactAliasBody.data.total, 1);
  assert.equal(createdExactAliasBody.data.items.length, 1);
  assert.ok(createdExactAliasBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(createdExactAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewCreatedExactAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewCreated=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewCreatedExactAlias.status, 200);
  const reviewCreatedExactAliasBody = (await reviewCreatedExactAlias.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewCreatedExactAliasBody.data.total, 1);
  assert.equal(reviewCreatedExactAliasBody.data.items.length, 1);
  assert.ok(reviewCreatedExactAliasBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewCreatedExactAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewCreatedAtFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewCreatedAtFrom=${encodeURIComponent(createdAt)}&reviewCreatedAtTo=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewCreatedAtFiltered.status, 200);
  const reviewCreatedAtFilteredBody = (await reviewCreatedAtFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewCreatedAtFilteredBody.data.total, 1);
  assert.equal(reviewCreatedAtFilteredBody.data.items.length, 1);
  assert.ok(reviewCreatedAtFilteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewCreatedAtFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewCreatedFromFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewCreatedFrom=${encodeURIComponent(createdAt)}&reviewCreatedTo=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewCreatedFromFiltered.status, 200);
  const reviewCreatedFromFilteredBody = (await reviewCreatedFromFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewCreatedFromFilteredBody.data.total, 1);
  assert.equal(reviewCreatedFromFilteredBody.data.items.length, 1);
  assert.ok(reviewCreatedFromFilteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewCreatedFromFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewedAtFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewedAtFrom=${encodeURIComponent(createdAt)}&reviewedAtTo=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedAtFiltered.status, 200);
  const reviewedAtFilteredBody = (await reviewedAtFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewedAtFilteredBody.data.total, 1);
  assert.equal(reviewedAtFilteredBody.data.items.length, 1);
  assert.ok(reviewedAtFilteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewedAtFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewedExactAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewed=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewedExactAlias.status, 200);
  const reviewedExactAliasBody = (await reviewedExactAlias.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewedExactAliasBody.data.total, 1);
  assert.equal(reviewedExactAliasBody.data.items.length, 1);
  assert.ok(reviewedExactAliasBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewedExactAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewReviewedExactAlias = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewReviewed=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewReviewedExactAlias.status, 200);
  const reviewReviewedExactAliasBody = (await reviewReviewedExactAlias.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewReviewedExactAliasBody.data.total, 1);
  assert.equal(reviewReviewedExactAliasBody.data.items.length, 1);
  assert.ok(reviewReviewedExactAliasBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewReviewedExactAliasBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewReviewedAtFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewReviewedAtFrom=${encodeURIComponent(createdAt)}&reviewReviewedAtTo=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewReviewedAtFiltered.status, 200);
  const reviewReviewedAtFilteredBody = (await reviewReviewedAtFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewReviewedAtFilteredBody.data.total, 1);
  assert.equal(reviewReviewedAtFilteredBody.data.items.length, 1);
  assert.ok(reviewReviewedAtFilteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewReviewedAtFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewReviewedFromFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewReviewedFrom=${encodeURIComponent(createdAt)}&reviewReviewedTo=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewReviewedFromFiltered.status, 200);
  const reviewReviewedFromFilteredBody = (await reviewReviewedFromFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewReviewedFromFilteredBody.data.total, 1);
  assert.equal(reviewReviewedFromFilteredBody.data.items.length, 1);
  assert.ok(reviewReviewedFromFilteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewReviewedFromFilteredBody.data.items.every((item) => item.decision === 'accepted'));

  const reviewAtFiltered = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?reviewAtFrom=${encodeURIComponent(createdAt)}&reviewAtTo=${encodeURIComponent(createdAt)}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(reviewAtFiltered.status, 200);
  const reviewAtFilteredBody = (await reviewAtFiltered.json()) as {
    data: { total: number; items: Array<{ createdAt: string; decision: string }> };
  };
  assert.equal(reviewAtFilteredBody.data.total, 1);
  assert.equal(reviewAtFilteredBody.data.items.length, 1);
  assert.ok(reviewAtFilteredBody.data.items.every((item) => item.createdAt === createdAt));
  assert.ok(reviewAtFilteredBody.data.items.every((item) => item.decision === 'accepted'));
});

test('admin appeal review history accepts reviewNote/reviewNoteContains/reviewReason/reviewReasonContains/reason/reasonContains/reviewEvidenceUrl/reviewEvidenceUrlContains/reviewEvidenceContains/reviewEvidence/evidenceContains/evidence aliases', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '86ad1fb5-242a-4b2f-bcbf-72db53cf6bbb',
      type: 'spam',
      reason: 'Create a report so reviewNote/reviewNoteContains/reviewReason/reviewReasonContains/reason/reasonContains/reviewEvidenceUrl/reviewEvidenceUrlContains/evidenceContains/evidence aliases can filter appeal review history.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before seeding alias-specific appeal review history filters.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-review-alias-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so review aliases can filter the appeal review history.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-review-alias-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row with alias breadcrumb for alias-based substring filtering.',
      evidenceUrls: [
        'https://evidence.duel-feed.local/appeals/filter-review-alias-evidence',
        'https://cdn.duel-feed.local/evidence/review-alias-breadcrumb'
      ]
    })
  });
  assert.equal(appealReview.status, 200);

  for (const query of [
    `reviewReasonContains=${encodeURIComponent('alias breadcrumb')}`,
    `reviewReason=${encodeURIComponent('alias breadcrumb')}`,
    `reviewNote=${encodeURIComponent('alias breadcrumb')}`,
    `reason=${encodeURIComponent('alias breadcrumb')}`,
    `reasonContains=${encodeURIComponent('alias breadcrumb')}`
  ]) {
    const byNoteAlias = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(byNoteAlias.status, 200, query);
    const byNoteAliasBody = (await byNoteAlias.json()) as {
      data: { total: number; items: Array<{ note: string; decision: string }> };
    };
    assert.equal(byNoteAliasBody.data.total, 1, query);
    assert.equal(byNoteAliasBody.data.items.length, 1, query);
    assert.ok(byNoteAliasBody.data.items.every((item) => item.note.includes('alias breadcrumb')), query);
    assert.ok(byNoteAliasBody.data.items.every((item) => item.decision === 'accepted'), query);
  }

  for (const query of [
    `reviewEvidenceUrlContains=${encodeURIComponent('review-alias-breadcrumb')}`,
    `reviewEvidenceContains=${encodeURIComponent('review-alias-breadcrumb')}`,
    `reviewEvidenceUrl=${encodeURIComponent('review-alias-breadcrumb')}`,
    `reviewEvidence=${encodeURIComponent('review-alias-breadcrumb')}`,
    `evidenceContains=${encodeURIComponent('review-alias-breadcrumb')}`,
    `evidenceUrl=${encodeURIComponent('review-alias-breadcrumb')}`,
    `evidence=${encodeURIComponent('review-alias-breadcrumb')}`
  ]) {
    const byEvidenceAlias = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(byEvidenceAlias.status, 200, query);
    const byEvidenceAliasBody = (await byEvidenceAlias.json()) as {
      data: { total: number; items: Array<{ evidenceUrls: string[]; decision: string }> };
    };
    assert.equal(byEvidenceAliasBody.data.total, 1, query);
    assert.equal(byEvidenceAliasBody.data.items.length, 1, query);
    assert.ok(
      byEvidenceAliasBody.data.items.every((item) => item.evidenceUrls.some((url) => url.includes('review-alias-breadcrumb'))),
      query
    );
    assert.ok(byEvidenceAliasBody.data.items.every((item) => item.decision === 'accepted'), query);
  }
});

test('admin appeal review history can filter by noteContains and evidenceUrlContains', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');

  const report = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4e4b6d4e-2dad-4d68-9f04-e0a8d802d006',
      type: 'spam',
      reason: 'Create a report so appeal review history can be filtered by note and evidence.'
    })
  });
  assert.equal(report.status, 201);
  const reportBody = (await report.json()) as { data: { id: string } };

  const reportReview = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Close the report before seeding a note/evidence-specific appeal review row.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-note-evidence-report']
    })
  });
  assert.equal(reportReview.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${reportBody.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Submit an appeal so the review history can be filtered by note and evidence.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/filter-note-evidence-submit']
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const appealReview = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review row with note breadcrumb for substring filtering.',
      evidenceUrls: [
        'https://evidence.duel-feed.local/appeals/filter-note-evidence-review',
        'https://cdn.duel-feed.local/evidence/note-breadcrumb'
      ]
    })
  });
  assert.equal(appealReview.status, 200);

  const byNote = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?noteContains=${encodeURIComponent('breadcrumb')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(byNote.status, 200);
  const byNoteBody = (await byNote.json()) as {
    data: { total: number; items: Array<{ note: string; decision: string }> };
  };
  assert.equal(byNoteBody.data.total, 1);
  assert.equal(byNoteBody.data.items.length, 1);
  assert.ok(byNoteBody.data.items.every((item) => item.note.includes('breadcrumb')));
  assert.ok(byNoteBody.data.items.every((item) => item.decision === 'accepted'));

  const byEvidenceUrl = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?evidenceUrlContains=${encodeURIComponent('note-breadcrumb')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(byEvidenceUrl.status, 200);
  const byEvidenceUrlBody = (await byEvidenceUrl.json()) as {
    data: { total: number; items: Array<{ evidenceUrls: string[]; decision: string }> };
  };
  assert.equal(byEvidenceUrlBody.data.total, 1);
  assert.equal(byEvidenceUrlBody.data.items.length, 1);
  assert.ok(
    byEvidenceUrlBody.data.items.every((item) => item.evidenceUrls.some((url) => url.includes('note-breadcrumb')))
  );
  assert.ok(byEvidenceUrlBody.data.items.every((item) => item.decision === 'accepted'));

  const noMatch = await fetch(
    `${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/reviews?noteContains=${encodeURIComponent('missing-fragment')}`,
    {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    }
  );
  assert.equal(noMatch.status, 200);
  const noMatchBody = (await noMatch.json()) as { data: { total: number; items: Array<unknown> } };
  assert.equal(noMatchBody.data.total, 0);
  assert.equal(noMatchBody.data.items.length, 0);
});

test('admin appeal review history rejects invalid noteContains filter aliases', async () => {
  for (const query of ['noteContains=%20%20%20', 'reviewNoteContains=%20%20%20', 'reviewReasonContains=%20%20%20', 'reviewNote=%20%20%20', 'reviewReason=%20%20%20', 'reason=%20%20%20', 'reasonContains=%20%20%20', 'note=%20%20%20']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_note_filter');
  }
});

test('admin appeal review history rejects invalid evidenceUrlContains filter aliases', async () => {
  for (const query of ['evidenceContains=%20%20%20', 'evidenceUrlContains=%20%20%20', 'reviewEvidenceUrlContains=%20%20%20', 'reviewEvidenceContains=%20%20%20', 'reviewEvidenceUrl=%20%20%20', 'reviewEvidence=%20%20%20', 'evidenceUrl=%20%20%20', 'evidence=%20%20%20']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_evidence_url_filter');
  }
});

test('admin appeal review history rejects invalid decision filter', async () => {
  for (const query of ['decision=pending', 'status=pending', 'state=pending', 'reviewDecision=pending', 'reviewStatus=pending', 'reviewState=pending']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_decision_filter');
  }
});

test('admin appeal review history rejects invalid action filter', async () => {
  for (const query of ['action=hide', 'reviewAction=hide']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_action_filter');
  }
});

test('admin appeal review history rejects invalid reviewId filter', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/appeals/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/reviews?reviewId=not-a-uuid`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.equal(body.error.details?.reason, 'invalid_appeal_review_id_filter');
});

test('admin appeal review history rejects invalid auditId/reviewAuditId filter', async () => {
  for (const query of ['auditId=not-a-uuid', 'reviewAuditId=not-a-uuid', 'reviewAudit=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_audit_id_filter');
  }
});

test('admin appeal review history rejects invalid reviewer filter aliases', async () => {
  for (const query of ['reviewerUserId=not-a-uuid', 'reviewUserId=not-a-uuid', 'reviewReviewerUserId=not-a-uuid', 'reviewerUser=not-a-uuid', 'reviewUser=not-a-uuid', 'reviewReviewerUser=not-a-uuid', 'reviewedByUserId=not-a-uuid', 'reviewReviewedByUserId=not-a-uuid', 'reviewedByUser=not-a-uuid', 'reviewReviewedByUser=not-a-uuid', 'reviewerId=not-a-uuid', 'reviewReviewerId=not-a-uuid', 'reviewer=not-a-uuid', 'reviewReviewer=not-a-uuid', 'reviewedById=not-a-uuid', 'reviewReviewedById=not-a-uuid', 'reviewedBy=not-a-uuid', 'reviewReviewedBy=not-a-uuid']) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_reviewer_user_id_filter');
  }
});

test('admin appeal review history rejects invalid createdAt filter aliases', async () => {
  for (const query of [
    'created=not-a-date',
    'reviewed=not-a-date',
    'createdFrom=not-a-date',
    'reviewedFrom=not-a-date',
    'reviewReviewedAt=not-a-date',
    'reviewCreated=not-a-date',
    'reviewReviewed=not-a-date',
    'createdAtFrom=not-a-date',
    'reviewCreatedAtFrom=not-a-date',
    'reviewCreatedFrom=not-a-date',
    'reviewAtFrom=not-a-date',
    'reviewedAtFrom=not-a-date',
    'reviewReviewedAtFrom=not-a-date',
    'reviewReviewedFrom=not-a-date'
  ]) {
    const response = await fetch(`${baseUrl}/api/v1/admin/appeals/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/reviews?${query}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_created_at_filter');
  }
});

test('admin appeal review history rejects inverted createdAt range aliases', async () => {
  for (const query of [
    'createdFrom=2026-03-10T00:00:00.000Z&createdTo=2026-03-09T00:00:00.000Z',
    'reviewedFrom=2026-03-10T00:00:00.000Z&reviewedTo=2026-03-09T00:00:00.000Z',
    'createdAtFrom=2026-03-10T00:00:00.000Z&createdAtTo=2026-03-09T00:00:00.000Z',
    'reviewCreatedAtFrom=2026-03-10T00:00:00.000Z&reviewCreatedAtTo=2026-03-09T00:00:00.000Z',
    'reviewCreatedFrom=2026-03-10T00:00:00.000Z&reviewCreatedTo=2026-03-09T00:00:00.000Z',
    'reviewAtFrom=2026-03-10T00:00:00.000Z&reviewAtTo=2026-03-09T00:00:00.000Z',
    'reviewedAtFrom=2026-03-10T00:00:00.000Z&reviewedAtTo=2026-03-09T00:00:00.000Z',
    'reviewReviewedAtFrom=2026-03-10T00:00:00.000Z&reviewReviewedAtTo=2026-03-09T00:00:00.000Z',
    'reviewReviewedFrom=2026-03-10T00:00:00.000Z&reviewReviewedTo=2026-03-09T00:00:00.000Z'
  ]) {
    const response = await fetch(
      `${baseUrl}/api/v1/admin/appeals/94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1/reviews?${query}`,
      {
        headers: {
          authorization: makeToken('00000000-0000-0000-0000-000000000777'),
          'x-actor-role': 'ADMIN'
        }
      }
    );

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details?.reason, 'invalid_appeal_review_created_at_range');
  }
});

test('admin can review submitted appeal as accepted', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');
  const submit = await fetch(`${baseUrl}/api/v1/reports/4f4d57d3-f6eb-4f98-b4ad-678834f0ab71/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'I want a review because the evidence context was missed by moderator.'
    })
  });

  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string; operationId: string } };

  const admin = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Appeal accepted after verifying additional evidence and timeline details.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/review-accepted']
    })
  });

  assert.equal(admin.status, 200);
  const body = (await admin.json()) as {
    data: {
      appealId: string;
      reportId: string;
      status: string;
      reviewedAt: string;
      reviewAuditId: string;
      operationId: string;
      actionApplied: string;
      reportStatusAfter: string;
      auditId: string;
      updatedAt: string;
    };
  };

  assert.equal(body.data.appealId, submitBody.data.appealId);
  assert.equal(body.data.reportId, '4f4d57d3-f6eb-4f98-b4ad-678834f0ab71');
  assert.equal(body.data.status, 'accepted');
  assert.equal(body.data.operationId, submitBody.data.operationId);
  assert.equal(body.data.actionApplied, 'restore');
  assert.equal(body.data.reportStatusAfter, 'action_taken');
  assert.equal(body.data.reviewAuditId, body.data.auditId);
  assert.equal(body.data.updatedAt, body.data.reviewedAt);
  assert.ok(body.data.auditId);

  const detailResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(detailResponse.status, 200);
  const detailBody = (await detailResponse.json()) as {
    data: {
      status: string;
      reviewDecision: string | null;
      reviewStatus: string | null;
      reviewState: string | null;
      reviewedByUserId: string | null;
      reviewedById: string | null;
      reviewedByUser: string | null;
      reviewedBy: string | null;
      reviewerUserId: string | null;
      reviewerId: string | null;
      reviewerUser: string | null;
      reviewer: string | null;
      reviewUserId: string | null;
      reviewUser: string | null;
      latestReviewUserId: string | null;
      latestReviewUser: string | null;
      latestReviewReviewedUserId: string | null;
      latestReviewReviewedUser: string | null;
      latestReviewerUserId: string | null;
      latestReviewerUser: string | null;
      latestReviewedByUserId: string | null;
      latestReviewedByUser: string | null;
      latestReviewedUserId: string | null;
      latestReviewedUser: string | null;
      latestUserId: string | null;
      latestUser: string | null;
      reviewedAt: string | null;
      reviewed: string | null;
      reviewReviewedAt: string | null;
      reviewReviewed: string | null;
      latestReviewedAt: string | null;
      latestReviewed: string | null;
      latestReviewAt: string | null;
      latestReviewReviewedAt: string | null;
      latestReviewReviewed: string | null;
      latestReviewCreatedAt: string | null;
      latestReviewCreated: string | null;
      latestCreatedAt: string | null;
      latestCreated: string | null;
      reviewNote: string | null;
      latestReviewNote: string | null;
      latestReason: string | null;
      reviewAction: string | null;
      reviewEvidenceUrls: string[];
      latestReviewEvidenceUrls: string[];
      latestEvidenceUrls: string[];
      submitAuditId: string;
      reviewId: string | null;
      latestReviewId: string | null;
      auditId: string | null;
      reviewAuditId: string | null;
      reviewAudit: string | null;
      latestReviewAuditId: string | null;
      latestReviewAudit: string | null;
      latestAuditId: string | null;
      latestAudit: string | null;
      reportStatus: string;
    };
  };
  assert.equal(detailBody.data.status, 'accepted');
  assert.equal(detailBody.data.reviewDecision, 'accepted');
  assert.equal(detailBody.data.reviewStatus, detailBody.data.reviewDecision);
  assert.equal(detailBody.data.reviewState, detailBody.data.reviewDecision);
  assert.equal(detailBody.data.reviewedByUserId, '00000000-0000-0000-0000-000000000777');
  assert.equal(detailBody.data.reviewedById, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.reviewedByUser, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.reviewedBy, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.reviewerUserId, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.reviewerId, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.reviewerUser, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.reviewer, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.reviewUserId, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.reviewUser, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewUserId, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewUser, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewReviewedUserId, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewReviewedUser, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewerUserId, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewerUser, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewedByUserId, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewedByUser, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewedUserId, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestReviewedUser, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestUserId, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.latestUser, detailBody.data.reviewedByUserId);
  assert.equal(detailBody.data.reviewAction, 'restore');
  assert.deepEqual(detailBody.data.reviewEvidenceUrls, ['https://evidence.duel-feed.local/appeals/review-accepted']);
  assert.deepEqual(detailBody.data.latestReviewEvidenceUrls, detailBody.data.reviewEvidenceUrls);
  assert.deepEqual(detailBody.data.latestEvidenceUrls, detailBody.data.reviewEvidenceUrls);
  assert.ok(detailBody.data.submitAuditId);
  assert.equal(detailBody.data.reviewId, body.data.auditId);
  assert.equal(detailBody.data.latestReviewId, body.data.auditId);
  assert.equal(detailBody.data.auditId, body.data.auditId);
  assert.equal(detailBody.data.reviewAuditId, body.data.auditId);
  assert.equal(detailBody.data.reviewAudit, body.data.auditId);
  assert.equal(detailBody.data.latestReviewAuditId, body.data.auditId);
  assert.equal(detailBody.data.latestReviewAudit, body.data.auditId);
  assert.equal(detailBody.data.latestAuditId, body.data.auditId);
  assert.equal(detailBody.data.latestAudit, body.data.auditId);
  assert.equal(detailBody.data.reportStatus, 'action_taken');
  assert.ok(detailBody.data.reviewedAt);
  assert.equal(detailBody.data.reviewed, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.reviewReviewedAt, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.reviewReviewed, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.latestReviewedAt, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.latestReviewed, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.latestReviewAt, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.latestReviewReviewedAt, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.latestReviewReviewed, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.latestReviewCreatedAt, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.latestReviewCreated, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.latestCreatedAt, detailBody.data.reviewedAt);
  assert.equal(detailBody.data.latestCreated, detailBody.data.reviewedAt);
  assert.match(detailBody.data.reviewNote ?? '', /additional evidence/i);
  assert.equal(detailBody.data.latestReviewNote, detailBody.data.reviewNote);
  assert.equal(detailBody.data.latestReason, detailBody.data.reviewNote);

  const operationResponse = await fetch(`${baseUrl}/api/v1/operations/${submitBody.data.operationId}`, {
    headers: {
      authorization: subjectToken
    }
  });

  assert.equal(operationResponse.status, 200);
  const operationBody = (await operationResponse.json()) as {
    data: {
      status: string;
      progress: number;
      completedAt: string;
      result: { appealId: string; decision: string; actionApplied: string; reportStatusAfter: string };
    };
  };
  assert.equal(operationBody.data.status, 'succeeded');
  assert.equal(operationBody.data.progress, 100);
  assert.equal(operationBody.data.result.appealId, submitBody.data.appealId);
  assert.equal(operationBody.data.result.decision, 'accepted');
  assert.equal(operationBody.data.result.actionApplied, 'restore');
  assert.equal(operationBody.data.result.reportStatusAfter, 'action_taken');
  assert.ok(operationBody.data.completedAt);
});

test('appeal review keeps submitted state when operation completion fails', async () => {
  class FailingCompletionOperationStore extends OperationStore {
    override updateProgress(input: Parameters<InstanceType<typeof OperationStore>['updateProgress']>[0]) {
      if (input.status === 'succeeded') {
        return {
          ok: false as const,
          code: 'INVALID_STATE_TRANSITION' as const,
          reason: 'forced_completion_failure'
        };
      }

      return super.updateProgress(input);
    }
  }

  const failingOperationStore = new FailingCompletionOperationStore();
  const isolatedServer = createApiServer({ operationStore: failingOperationStore });
  await new Promise<void>((resolve) => isolatedServer.listen(0, resolve));
  const isolatedAddress = isolatedServer.address();
  if (!isolatedAddress || typeof isolatedAddress === 'string') {
    throw new Error('Failed to bind isolated integration server');
  }
  const isolatedBaseUrl = `http://127.0.0.1:${isolatedAddress.port}`;

  try {
    const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');
    const submit = await fetch(`${isolatedBaseUrl}/api/v1/reports/4f4d57d3-f6eb-4f98-b4ad-678834f0ab71/appeal`, {
      method: 'POST',
      headers: {
        authorization: subjectToken,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        reason: 'Keep the appeal submitted if the async operation cannot transition to succeeded.'
      })
    });
    assert.equal(submit.status, 202);
    const submitBody = (await submit.json()) as { data: { appealId: string } };

    const review = await fetch(`${isolatedBaseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
      method: 'POST',
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN',
        'x-confirm-action': 'true',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        decision: 'rejected',
        note: 'Force the operation completion step to fail after validation passes.',
        evidenceUrls: ['https://evidence.duel-feed.local/appeals/forced-completion-failure']
      })
    });

    assert.equal(review.status, 409);
    const reviewBody = (await review.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(reviewBody.error.code, 'INVALID_STATE_TRANSITION');
    assert.equal(reviewBody.error.details?.reason, 'forced_completion_failure');

    const detail = await fetch(`${isolatedBaseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}`, {
      headers: {
        authorization: makeToken('00000000-0000-0000-0000-000000000777'),
        'x-actor-role': 'ADMIN'
      }
    });
    assert.equal(detail.status, 200);
    const detailBody = (await detail.json()) as {
      data: {
        status: string;
        reviewDecision: string | null;
        reviewedByUserId: string | null;
        reviewedAt: string | null;
        reviewAuditId: string | null;
        reportStatus: string;
      };
    };
    assert.equal(detailBody.data.status, 'submitted');
    assert.equal(detailBody.data.reviewDecision, null);
    assert.equal(detailBody.data.reviewedByUserId, null);
    assert.equal(detailBody.data.reviewedAt, null);
    assert.equal(detailBody.data.reviewAuditId, null);
    assert.equal(detailBody.data.reportStatus, 'escalated');
  } finally {
    await new Promise<void>((resolve, reject) => {
      isolatedServer.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('rejected appeal restores the original terminal report status and resolved timestamp', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');
  const submit = await fetch(`${baseUrl}/api/v1/reports/4f4d57d3-f6eb-4f98-b4ad-678834f0ab71/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Reject this appeal and ensure the report returns to its original terminal state.'
    })
  });

  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string; operationId: string } };

  const escalatedDetailResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(escalatedDetailResponse.status, 200);
  const escalatedDetailBody = (await escalatedDetailResponse.json()) as {
    data: { sourceReportResolvedAt: string | null; reportResolvedAt: string | null; reportStatus: string };
  };
  assert.equal(escalatedDetailBody.data.reportStatus, 'escalated');
  assert.equal(escalatedDetailBody.data.reportResolvedAt, escalatedDetailBody.data.sourceReportResolvedAt);

  const response = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'rejected',
      note: 'Appeal rejected after rechecking the original moderation evidence.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/reject-after-recheck']
    })
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    data: {
      reportId: string;
      status: string;
      reviewedAt: string;
      reviewAuditId: string;
      operationId: string;
      reportStatusAfter: string;
      actionApplied: string;
      auditId: string;
      updatedAt: string;
    };
  };
  assert.equal(body.data.reportId, '4f4d57d3-f6eb-4f98-b4ad-678834f0ab71');
  assert.equal(body.data.status, 'rejected');
  assert.equal(body.data.operationId, submitBody.data.operationId);
  assert.equal(body.data.reportStatusAfter, 'action_taken');
  assert.equal(body.data.actionApplied, 'none');
  assert.equal(body.data.reviewAuditId, body.data.auditId);
  assert.equal(body.data.updatedAt, body.data.reviewedAt);
  assert.ok(body.data.auditId);

  const detailResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN'
    }
  });
  assert.equal(detailResponse.status, 200);
  const detailBody = (await detailResponse.json()) as {
    data: {
      sourceReportStatus: string;
      sourceReportResolvedAt: string | null;
      reportStatus: string;
      reportResolvedAt: string | null;
    };
  };
  assert.equal(detailBody.data.sourceReportStatus, 'action_taken');
  assert.equal(detailBody.data.reportStatus, 'action_taken');
  assert.equal(detailBody.data.reportResolvedAt, detailBody.data.sourceReportResolvedAt);

  const operationResponse = await fetch(`${baseUrl}/api/v1/operations/${submitBody.data.operationId}`, {
    headers: {
      authorization: subjectToken
    }
  });
  assert.equal(operationResponse.status, 200);
  const operationBody = (await operationResponse.json()) as {
    data: { status: string; result: { decision: string; reportStatusAfter: string; actionApplied: string } };
  };
  assert.equal(operationBody.data.status, 'succeeded');
  assert.equal(operationBody.data.result.decision, 'rejected');
  assert.equal(operationBody.data.result.reportStatusAfter, 'action_taken');
  assert.equal(operationBody.data.result.actionApplied, 'none');
});

test('accepted decision without action is rejected', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');
  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20',
      type: 'spam',
      reason: 'Escalate this report first so the appeal review validation can run on a fresh actionable record.'
    })
  });
  assert.equal(createReport.status, 201);
  const createdReport = (await createReport.json()) as { data: { id: string } };

  const reviewReport = await fetch(`${baseUrl}/api/v1/admin/reports/${createdReport.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Closing this new report so the follow-up appeal remains eligible for admin validation.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/validation-seed']
    })
  });
  assert.equal(reviewReport.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${createdReport.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Please reopen this moderation decision with additional context for this second appeal test.'
    })
  });

  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const response = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      note: 'Accepted decision without action should fail validation before update.'
    })
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
});

test('accepted decision without evidence is rejected', async () => {
  const subjectToken = makeToken('00000000-0000-0000-0000-000000000001');
  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: 'd2277e96-80b5-47d6-a52f-a6a0f5f8c321',
      type: 'spam',
      reason: 'Create another actionable report so accepted appeal evidence validation can run cleanly.'
    })
  });
  assert.equal(createReport.status, 201);
  const createdReport = (await createReport.json()) as { data: { id: string } };

  const reviewReport = await fetch(`${baseUrl}/api/v1/admin/reports/${createdReport.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: 'Prime report for accepted appeal evidence validation.',
      evidenceUrls: ['https://evidence.duel-feed.local/appeals/validation-seed-2']
    })
  });
  assert.equal(reviewReport.status, 200);

  const submit = await fetch(`${baseUrl}/api/v1/reports/${createdReport.data.id}/appeal`, {
    method: 'POST',
    headers: {
      authorization: subjectToken,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reason: 'Need a fresh appeal so accepted review evidence validation can be checked.'
    })
  });
  assert.equal(submit.status, 202);
  const submitBody = (await submit.json()) as { data: { appealId: string } };

  const response = await fetch(`${baseUrl}/api/v1/admin/appeals/${submitBody.data.appealId}/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000777'),
      'x-actor-role': 'ADMIN',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'accepted',
      action: 'restore',
      note: 'Accepted review without evidence should fail closed for traceability.'
    })
  });

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; details?: { fieldErrors?: Array<{ field: string; reason: string }> } } };
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.ok(body.error.details?.fieldErrors?.some((issue) => issue.field === 'evidenceUrls'));
});

test('non-admin actor cannot fetch or review appeals', async () => {
  const detailResponse = await fetch(`${baseUrl}/api/v1/admin/appeals/any`, {
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000222'),
      'x-actor-role': 'MODERATOR'
    }
  });

  assert.equal(detailResponse.status, 403);
  const detailBody = (await detailResponse.json()) as { error: { code: string } };
  assert.equal(detailBody.error.code, 'FORBIDDEN');

  const response = await fetch(`${baseUrl}/api/v1/admin/appeals/any/review`, {
    method: 'POST',
    headers: {
      authorization: makeToken('00000000-0000-0000-0000-000000000222'),
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'rejected',
      note: 'Rejecting after review due to insufficient contradictory evidence.'
    })
  });

  assert.equal(response.status, 403);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'FORBIDDEN');
});
