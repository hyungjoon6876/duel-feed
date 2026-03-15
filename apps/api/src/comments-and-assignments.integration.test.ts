import { after, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = 'c'.repeat(32);
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? 'integration-google-client';
process.env.GOOGLE_CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL ?? 'https://duel-api.example.com/api/v1/auth/google/callback';
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://integration';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://integration';
process.env.QUEUE_PREFIX = process.env.QUEUE_PREFIX ?? 'duel';
process.env.QUEUE_ENV_SUFFIX = process.env.QUEUE_ENV_SUFFIX ?? 'dev';
process.env.AI_API_KEY = process.env.AI_API_KEY ?? 'integration-ai-key';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'x'.repeat(32);
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'y'.repeat(32);
process.env.METRICS_INTERNAL_TOKEN = process.env.METRICS_INTERNAL_TOKEN ?? 'integration-metrics-token';

const { createApiServer } = await import('./main.js');
const server = createApiServer();
await new Promise<void>((resolve) => server.listen(0, resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

function makeToken(userId: string) {
  return Buffer.from(JSON.stringify({ sessionId: 'session-1', userId })).toString('base64url');
}

test('GET /comments includeDeleted=true is restricted to MODERATOR+', async () => {
  const userToken = makeToken('00000000-0000-0000-0000-00000000abcd');

  const createComment = await fetch(`${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${userToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ content: '삭제 테스트용 댓글입니다.' })
  });
  assert.equal(createComment.status, 201);
  const created = (await createComment.json()) as { data: { id: string } };

  const deleteComment = await fetch(`${baseUrl}/api/v1/comments/${created.data.id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${userToken}` }
  });
  assert.equal(deleteComment.status, 204);

  const forbidden = await fetch(
    `${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments?includeDeleted=true`,
    {
      headers: { authorization: `Bearer ${userToken}` }
    }
  );
  assert.equal(forbidden.status, 403);

  const moderatorView = await fetch(
    `${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments?includeDeleted=true`,
    {
      headers: {
        authorization: `Bearer ${userToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(moderatorView.status, 200);
  const moderatorBody = (await moderatorView.json()) as {
    data: { items: Array<{ id: string; status: string; deletedAt: string | null }> };
  };
  const deletedRecord = moderatorBody.data.items.find((item) => item.id === created.data.id);
  assert.ok(deletedRecord);
  assert.equal(deletedRecord?.status, 'deleted');
  assert.ok(deletedRecord?.deletedAt);
});

test('comments cursor rejects filter mismatch when includeDeleted changes', async () => {
  const userToken = makeToken('00000000-0000-0000-0000-00000000a090');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000a091');

  const createVisible = await fetch(`${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${userToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ content: 'cursor mismatch visible comment' })
  });
  assert.equal(createVisible.status, 201);

  const createDeleted = await fetch(`${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${userToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ content: 'cursor mismatch deleted comment' })
  });
  assert.equal(createDeleted.status, 201);
  const createdDeletedBody = (await createDeleted.json()) as { data: { id: string } };

  const deleteDeleted = await fetch(`${baseUrl}/api/v1/comments/${createdDeletedBody.data.id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${userToken}` }
  });
  assert.equal(deleteDeleted.status, 204);

  const first = await fetch(
    `${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments?includeDeleted=true&limit=1`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as { meta: { nextCursor: string | null } };
  assert.ok(firstBody.meta.nextCursor);

  const second = await fetch(
    `${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments?cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(second.status, 400);
  const secondBody = (await second.json()) as { error: { code: string; details?: { reason?: string } } };
  assert.equal(secondBody.error.code, 'VALIDATION_ERROR');
  assert.equal(secondBody.error.details?.reason, 'cursor_filter_mismatch');
});

test('DELETE /comments/:id allows MODERATOR to delete other user comment', async () => {
  const commentAuthorToken = makeToken('00000000-0000-0000-0000-00000000a101');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000a102');

  const createComment = await fetch(`${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${commentAuthorToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ content: '모더레이터 삭제 권한 테스트 댓글입니다.' })
  });
  assert.equal(createComment.status, 201);
  const created = (await createComment.json()) as { data: { id: string } };

  const moderatorDelete = await fetch(`${baseUrl}/api/v1/comments/${created.data.id}`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(moderatorDelete.status, 204);

  const visibleList = await fetch(`${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments`, {
    headers: { authorization: `Bearer ${commentAuthorToken}` }
  });
  assert.equal(visibleList.status, 200);
  const visibleBody = (await visibleList.json()) as { data: { items: Array<{ id: string }> } };
  assert.equal(visibleBody.data.items.some((item) => item.id === created.data.id), false);

  const moderatorList = await fetch(
    `${baseUrl}/api/v1/matches/eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20/comments?includeDeleted=true`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(moderatorList.status, 200);
  const moderatorBody = (await moderatorList.json()) as { data: { items: Array<{ id: string; status: string }> } };
  const deleted = moderatorBody.data.items.find((item) => item.id === created.data.id);
  assert.ok(deleted);
  assert.equal(deleted?.status, 'deleted');
});

test('POST /admin/reports/:id/assign requires confirm header and returns assignment payload', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000cafe');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000beef');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: '4f0e5ef1-b1ff-44be-b1e9-0b6aa3d58f25',
      type: 'spam',
      reason: '운영 할당 테스트를 위한 신고 사유입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const reportBody = (await createReport.json()) as { data: { id: string } };

  const missingConfirm = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ assigneeUserId: 'admin-user', reason: '수동 할당' })
  });
  assert.equal(missingConfirm.status, 412);

  const assigned = await fetch(`${baseUrl}/api/v1/admin/reports/${reportBody.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ assigneeUserId: 'admin-user', reason: '수동 할당', priority: 'high' })
  });
  assert.equal(assigned.status, 200);

  const assignedBody = (await assigned.json()) as {
    data: { reportId: string; assigneeUserId: string; priority: string; assignmentId: string };
  };

  assert.equal(assignedBody.data.reportId, reportBody.data.id);
  assert.equal(assignedBody.data.assigneeUserId, 'admin-user');
  assert.equal(assignedBody.data.priority, 'high');
  assert.ok(assignedBody.data.assignmentId);
});

test('POST /admin/reports/:id/assign rejects missing or non-moderator assignee', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000d010');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000d011');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '9f4d57d3-f6eb-4f98-b4ad-678834f0ab72',
      type: 'spam',
      reason: '부적절한 assignee 검증 회귀 테스트용 신고입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const missingAssignee = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ assigneeUserId: 'missing-moderator', reason: '없는 운영자에게 할당' })
  });
  assert.equal(missingAssignee.status, 404);

  const invalidRoleAssignee = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ assigneeUserId: '00000000-0000-0000-0000-000000000001', reason: '일반 사용자에게 할당 시도' })
  });
  assert.equal(invalidRoleAssignee.status, 403);
});

test('GET /metrics is internal-only and exposes assignment SLA metrics with token', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000d001');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000d002');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '9f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'spam',
      reason: 'SLA metrics 샘플 생성용 신고 사유입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const assigned = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ assigneeUserId: 'admin-user', reason: 'SLA metrics 측정 할당' })
  });
  assert.equal(assigned.status, 200);

  const forbiddenMetrics = await fetch(`${baseUrl}/metrics`);
  assert.equal(forbiddenMetrics.status, 403);

  const metrics = await fetch(`${baseUrl}/metrics`, {
    headers: { 'x-metrics-internal-token': 'integration-metrics-token' }
  });
  assert.equal(metrics.status, 200);
  const body = await metrics.text();

  assert.match(body, /^report_assignment_latency_ms\s+\d+/m);
  assert.match(body, /^report_assignment_samples_total\s+[1-9]\d*/m);
  assert.match(body, /^report_assignment_sla_breach_total\s+\d+/m);
  assert.match(body, /^report_assignment_sla_overdue_unassigned_total\s+\d+/m);
});

test('POST /admin/reports/:id/review validates payload and closes report', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-000000001234');
  const moderatorToken = makeToken('00000000-0000-0000-0000-000000005678');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'match',
      targetId: 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20',
      type: 'harassment',
      reason: '운영 리뷰 검증을 위해 생성한 신고 사유입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const invalidReview = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      note: '증거 없음 케이스',
      evidenceUrls: []
    })
  });
  assert.equal(invalidReview.status, 400);

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'limit',
      note: '정책 위반으로 매치 제한 조치합니다.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/1']
    })
  });
  assert.equal(reviewed.status, 200);
  const reviewedBody = (await reviewed.json()) as { data: { status: string; actionApplied: string; auditId: string } };
  assert.equal(reviewedBody.data.status, 'action_taken');
  assert.equal(reviewedBody.data.actionApplied, 'limit');
  assert.ok(reviewedBody.data.auditId);
});

test('GET /admin/reports/:id/review returns persisted review history', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000f001');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000f002');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '9f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'harassment',
      reason: '리뷰 이력 조회 API 검증용 신고 사유입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const reviewed = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: '증거 확인 후 코멘트를 숨김 처리합니다.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/review-history-1']
    })
  });
  assert.equal(reviewed.status, 200);

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(history.status, 200);

  const historyBody = (await history.json()) as {
    data: {
      reportId: string;
      total: number;
      items: Array<{
        reviewId: string;
        fromStatus: string;
        toStatus: string;
        decision: string;
        action: string | null;
        reviewerUserId: string;
        reviewedByUserId: string;
        evidenceUrls: string[];
      }>;
    };
  };

  assert.equal(historyBody.data.reportId, report.data.id);
  assert.equal(historyBody.data.total, 1);
  assert.equal(historyBody.data.items.length, 1);
  assert.ok(historyBody.data.items[0]?.reviewId);
  assert.equal(historyBody.data.items[0]?.fromStatus, 'open');
  assert.equal(historyBody.data.items[0]?.toStatus, 'action_taken');
  assert.equal(historyBody.data.items[0]?.decision, 'action_taken');
  assert.equal(historyBody.data.items[0]?.action, 'hide');
  assert.equal(historyBody.data.items[0]?.reviewerUserId, '00000000-0000-0000-0000-00000000f002');
  assert.equal(historyBody.data.items[0]?.reviewedByUserId, '00000000-0000-0000-0000-00000000f002');
  assert.deepEqual(historyBody.data.items[0]?.evidenceUrls, ['https://evidence.duel-feed.local/report/review-history-1']);
});

test('GET /admin/reports/:id/reviews aliases history endpoint and supports id/reviewer/note/evidence/date filters', async () => {
  const reporterToken = makeToken('00000000-0000-4000-8000-00000000f011');
  const moderatorToken = makeToken('00000000-0000-4000-8000-00000000f012');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '8f4d57d3-f6eb-4f98-b4ad-678834f0ab72',
      type: 'harassment',
      reason: '리뷰 히스토리 alias/filter 검증용 신고 사유입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const secondReview = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'dismissed',
      note: '후속 확인 결과 dismiss 판단으로 종료합니다.',
      evidenceUrls: []
    })
  });
  assert.equal(secondReview.status, 200);
  const secondReviewBody = (await secondReview.json()) as { data: { auditId: string; updatedAt: string } };

  const filteredHistory = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?decision=dismissed`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(filteredHistory.status, 200);

  const filteredBody = (await filteredHistory.json()) as {
    data: {
      reportId: string;
      total: number;
      items: Array<{ decision: string }>;
    };
  };

  assert.equal(filteredBody.data.reportId, report.data.id);
  assert.equal(filteredBody.data.total, 1);
  assert.deepEqual(filteredBody.data.items.map((item) => item.decision), ['dismissed']);

  for (const query of ['reviewDecision=dismissed', 'reviewStatus=dismissed', 'reviewState=dismissed', 'status=dismissed', 'state=dismissed']) {
    const aliasResponse = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(aliasResponse.status, 200, query);
    const aliasBody = (await aliasResponse.json()) as {
      data: {
        total: number;
        items: Array<{ decision: string }>;
      };
    };
    assert.equal(aliasBody.data.total, 1, query);
    assert.deepEqual(aliasBody.data.items.map((item) => item.decision), ['dismissed'], query);
  }

  const actionReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '7f4d57d3-f6eb-4f98-b4ad-678834f0ab73',
      type: 'spam',
      reason: 'action filter 회귀 테스트용 신고 사유입니다.'
    })
  });
  assert.equal(actionReport.status, 201);
  const actionReportBody = (await actionReport.json()) as { data: { id: string } };

  const actionReview = await fetch(`${baseUrl}/api/v1/admin/reports/${actionReportBody.data.id}/review`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision: 'action_taken',
      action: 'hide',
      note: 'action filter 회귀를 위해 hide 조치를 남깁니다.',
      evidenceUrls: ['https://evidence.duel-feed.local/report/review-history-action-hide']
    })
  });
  assert.equal(actionReview.status, 200);
  const actionReviewBody = (await actionReview.json()) as { data: { auditId: string; updatedAt: string } };

  const byAction = await fetch(`${baseUrl}/api/v1/admin/reports/${actionReportBody.data.id}/reviews?action=hide`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(byAction.status, 200);
  const byActionBody = (await byAction.json()) as {
    data: {
      total: number;
      items: Array<{ action: string | null; decision: string }>;
    };
  };
  assert.equal(byActionBody.data.total, 1);
  assert.deepEqual(byActionBody.data.items.map((item) => item.action), ['hide']);
  assert.deepEqual(byActionBody.data.items.map((item) => item.decision), ['action_taken']);

  const byReviewActionAlias = await fetch(`${baseUrl}/api/v1/admin/reports/${actionReportBody.data.id}/reviews?reviewAction=hide`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(byReviewActionAlias.status, 200);
  const byReviewActionAliasBody = (await byReviewActionAlias.json()) as {
    data: {
      total: number;
      items: Array<{ action: string | null; decision: string }>;
    };
  };
  assert.equal(byReviewActionAliasBody.data.total, 1);
  assert.deepEqual(byReviewActionAliasBody.data.items.map((item) => item.action), ['hide']);
  assert.deepEqual(byReviewActionAliasBody.data.items.map((item) => item.decision), ['action_taken']);

  const byReviewer = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewerId=00000000-0000-4000-8000-00000000f012`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewer.status, 200);
  const byReviewerBody = (await byReviewer.json()) as {
    data: {
      total: number;
      items: Array<{ reviewerUserId: string; id: string }>;
    };
  };
  assert.equal(byReviewerBody.data.total, 1);
  assert.deepEqual(byReviewerBody.data.items.map((item) => item.reviewerUserId), ['00000000-0000-4000-8000-00000000f012']);

  const byReviewerAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewer=00000000-0000-4000-8000-00000000f012`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewerAlias.status, 200);
  const byReviewerAliasBody = (await byReviewerAlias.json()) as {
    data: {
      total: number;
      items: Array<{ reviewerUserId: string; id: string }>;
    };
  };
  assert.equal(byReviewerAliasBody.data.total, 1);
  assert.deepEqual(byReviewerAliasBody.data.items.map((item) => item.reviewerUserId), ['00000000-0000-4000-8000-00000000f012']);

  const byReviewerUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewerUser=00000000-0000-4000-8000-00000000f012`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewerUserAlias.status, 200);
  const byReviewerUserAliasBody = (await byReviewerUserAlias.json()) as {
    data: {
      total: number;
      items: Array<{ reviewerUserId: string; id: string }>;
    };
  };
  assert.equal(byReviewerUserAliasBody.data.total, 1);
  assert.deepEqual(byReviewerUserAliasBody.data.items.map((item) => item.reviewerUserId), ['00000000-0000-4000-8000-00000000f012']);

  const byReviewUserIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewUserId=00000000-0000-4000-8000-00000000f012`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewUserIdAlias.status, 200);
  const byReviewUserIdAliasBody = (await byReviewUserIdAlias.json()) as {
    data: {
      total: number;
      items: Array<{ reviewerUserId: string; id: string }>;
    };
  };
  assert.equal(byReviewUserIdAliasBody.data.total, 1);
  assert.deepEqual(byReviewUserIdAliasBody.data.items.map((item) => item.reviewerUserId), ['00000000-0000-4000-8000-00000000f012']);

  const byReviewUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewUser=00000000-0000-4000-8000-00000000f012`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewUserAlias.status, 200);
  const byReviewUserAliasBody = (await byReviewUserAlias.json()) as {
    data: {
      total: number;
      items: Array<{ reviewerUserId: string; id: string }>;
    };
  };
  assert.equal(byReviewUserAliasBody.data.total, 1);
  assert.deepEqual(byReviewUserAliasBody.data.items.map((item) => item.reviewerUserId), ['00000000-0000-4000-8000-00000000f012']);

  const byReviewedByUserIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewedByUserId=00000000-0000-4000-8000-00000000f012`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewedByUserIdAlias.status, 200);
  const byReviewedByUserIdAliasBody = (await byReviewedByUserIdAlias.json()) as {
    data: {
      total: number;
      items: Array<{ reviewerUserId: string; id: string }>;
    };
  };
  assert.equal(byReviewedByUserIdAliasBody.data.total, 1);
  assert.deepEqual(byReviewedByUserIdAliasBody.data.items.map((item) => item.reviewerUserId), ['00000000-0000-4000-8000-00000000f012']);

  const byReviewId = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewId=${secondReviewBody.data.auditId}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewId.status, 200);
  const byReviewIdBody = (await byReviewId.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; reviewId: string; auditId: string; decision: string }>;
    };
  };
  assert.equal(byReviewIdBody.data.total, 1);
  assert.deepEqual(byReviewIdBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewIdBody.data.items.map((item) => item.reviewId), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewIdBody.data.items.map((item) => item.auditId), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewIdBody.data.items.map((item) => item.decision), ['dismissed']);

  const byIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?id=${secondReviewBody.data.auditId}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byIdAlias.status, 200);
  const byIdAliasBody = (await byIdAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; reviewId: string }>;
    };
  };
  assert.equal(byIdAliasBody.data.total, 1);
  assert.deepEqual(byIdAliasBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byIdAliasBody.data.items.map((item) => item.reviewId), [secondReviewBody.data.auditId]);

  const byAuditId = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?auditId=${secondReviewBody.data.auditId}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byAuditId.status, 200);
  const byAuditIdBody = (await byAuditId.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; reviewId: string; auditId: string; reviewAuditId: string; decision: string; reviewedAt: string }>;
    };
  };
  assert.equal(byAuditIdBody.data.total, 1);
  assert.deepEqual(byAuditIdBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byAuditIdBody.data.items.map((item) => item.reviewId), [secondReviewBody.data.auditId]);
  assert.deepEqual(byAuditIdBody.data.items.map((item) => item.auditId), [secondReviewBody.data.auditId]);
  assert.deepEqual(byAuditIdBody.data.items.map((item) => item.reviewAuditId), [secondReviewBody.data.auditId]);
  assert.deepEqual(byAuditIdBody.data.items.map((item) => item.decision), ['dismissed']);
  assert.deepEqual(byAuditIdBody.data.items.map((item) => item.reviewedAt), [secondReviewBody.data.updatedAt]);


  const byReviewAuditId = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewAuditId=${secondReviewBody.data.auditId}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewAuditId.status, 200);
  const byReviewAuditIdBody = (await byReviewAuditId.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; reviewId: string; auditId: string; reviewAuditId: string; decision: string }>;
    };
  };
  assert.equal(byReviewAuditIdBody.data.total, 1);
  assert.deepEqual(byReviewAuditIdBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewAuditIdBody.data.items.map((item) => item.reviewAuditId), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewAuditIdBody.data.items.map((item) => item.reviewId), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewAuditIdBody.data.items.map((item) => item.auditId), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewAuditIdBody.data.items.map((item) => item.decision), ['dismissed']);

  const byReviewAuditAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewAudit=${secondReviewBody.data.auditId}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewAuditAlias.status, 200);
  const byReviewAuditAliasBody = (await byReviewAuditAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; reviewId: string; auditId: string }>;
    };
  };
  assert.equal(byReviewAuditAliasBody.data.total, 1);
  assert.deepEqual(byReviewAuditAliasBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewAuditAliasBody.data.items.map((item) => item.reviewId), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewAuditAliasBody.data.items.map((item) => item.auditId), [secondReviewBody.data.auditId]);

  const byNote = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?noteContains=${encodeURIComponent('dismiss 판단')}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byNote.status, 200);
  const byNoteBody = (await byNote.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; note: string }>;
    };
  };
  assert.equal(byNoteBody.data.total, 1);
  assert.deepEqual(byNoteBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.ok(byNoteBody.data.items[0]?.note.includes('dismiss 판단'));

  const byReviewNoteAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewNoteContains=${encodeURIComponent('dismiss 판단')}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewNoteAlias.status, 200);
  const byReviewNoteAliasBody = (await byReviewNoteAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; note: string }>;
    };
  };
  assert.equal(byReviewNoteAliasBody.data.total, 1);
  assert.deepEqual(byReviewNoteAliasBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.ok(byReviewNoteAliasBody.data.items[0]?.note.includes('dismiss 판단'));

  const byReviewReasonAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewReasonContains=${encodeURIComponent('dismiss 판단')}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewReasonAlias.status, 200);
  const byReviewReasonAliasBody = (await byReviewReasonAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; note: string }>;
    };
  };
  assert.equal(byReviewReasonAliasBody.data.total, 1);
  assert.deepEqual(byReviewReasonAliasBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.ok(byReviewReasonAliasBody.data.items[0]?.note.includes('dismiss 판단'));

  for (const query of [
    `reviewReason=${encodeURIComponent('dismiss 판단')}`,
    `reason=${encodeURIComponent('dismiss 판단')}`,
    `reviewNote=${encodeURIComponent('dismiss 판단')}`,
    `note=${encodeURIComponent('dismiss 판단')}`
  ]) {
    const byDirectNoteAlias = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(byDirectNoteAlias.status, 200, query);
    const byDirectNoteAliasBody = (await byDirectNoteAlias.json()) as {
      data: {
        total: number;
        items: Array<{ id: string; note: string }>;
      };
    };
    assert.equal(byDirectNoteAliasBody.data.total, 1, query);
    assert.deepEqual(byDirectNoteAliasBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId], query);
    assert.ok(byDirectNoteAliasBody.data.items[0]?.note.includes('dismiss 판단'), query);
  }

  const byReasonAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reasonContains=${encodeURIComponent('dismiss 판단')}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReasonAlias.status, 200);
  const byReasonAliasBody = (await byReasonAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; note: string }>;
    };
  };
  assert.equal(byReasonAliasBody.data.total, 1);
  assert.deepEqual(byReasonAliasBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.ok(byReasonAliasBody.data.items[0]?.note.includes('dismiss 판단'));

  const byEvidenceUrl = await fetch(
    `${baseUrl}/api/v1/admin/reports/${actionReportBody.data.id}/reviews?evidenceUrlContains=${encodeURIComponent('action-hide')}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byEvidenceUrl.status, 200);
  const byEvidenceUrlBody = (await byEvidenceUrl.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; evidenceUrls: string[] }>;
    };
  };
  assert.equal(byEvidenceUrlBody.data.total, 1);
  assert.deepEqual(byEvidenceUrlBody.data.items.map((item) => item.id), [actionReviewBody.data.auditId]);
  assert.ok(byEvidenceUrlBody.data.items[0]?.evidenceUrls.some((url) => url.includes('action-hide')));

  const byReviewEvidenceAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${actionReportBody.data.id}/reviews?reviewEvidenceUrlContains=${encodeURIComponent('action-hide')}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewEvidenceAlias.status, 200);
  const byReviewEvidenceAliasBody = (await byReviewEvidenceAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; evidenceUrls: string[] }>;
    };
  };
  assert.equal(byReviewEvidenceAliasBody.data.total, 1);
  assert.deepEqual(byReviewEvidenceAliasBody.data.items.map((item) => item.id), [actionReviewBody.data.auditId]);
  assert.ok(byReviewEvidenceAliasBody.data.items[0]?.evidenceUrls.some((url) => url.includes('action-hide')));

  for (const query of [
    `reviewEvidenceContains=${encodeURIComponent('action-hide')}`,
    `reviewEvidenceUrl=${encodeURIComponent('action-hide')}`,
    `reviewEvidence=${encodeURIComponent('action-hide')}`,
    `evidenceContains=${encodeURIComponent('action-hide')}`,
    `evidenceUrl=${encodeURIComponent('action-hide')}`,
    `evidence=${encodeURIComponent('action-hide')}`
  ]) {
    const byDirectEvidenceAlias = await fetch(`${baseUrl}/api/v1/admin/reports/${actionReportBody.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(byDirectEvidenceAlias.status, 200, query);
    const byDirectEvidenceAliasBody = (await byDirectEvidenceAlias.json()) as {
      data: {
        total: number;
        items: Array<{ id: string; evidenceUrls: string[] }>;
      };
    };
    assert.equal(byDirectEvidenceAliasBody.data.total, 1, query);
    assert.deepEqual(byDirectEvidenceAliasBody.data.items.map((item) => item.id), [actionReviewBody.data.auditId], query);
    assert.ok(byDirectEvidenceAliasBody.data.items[0]?.evidenceUrls.some((url) => url.includes('action-hide')), query);
  }

  const byCreatedAt = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?createdAtFrom=${encodeURIComponent(secondReviewBody.data.updatedAt)}&createdAtTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byCreatedAt.status, 200);
  const byCreatedAtBody = (await byCreatedAt.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; createdAt: string }>;
    };
  };
  assert.equal(byCreatedAtBody.data.total, 1);
  assert.deepEqual(byCreatedAtBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byCreatedAtBody.data.items.map((item) => item.createdAt), [secondReviewBody.data.updatedAt]);

  const byCreatedAtExact = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?createdAt=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byCreatedAtExact.status, 200);
  const byCreatedAtExactBody = (await byCreatedAtExact.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; createdAt: string }>;
    };
  };
  assert.equal(byCreatedAtExactBody.data.total, 1);
  assert.deepEqual(byCreatedAtExactBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byCreatedAtExactBody.data.items.map((item) => item.createdAt), [secondReviewBody.data.updatedAt]);

  const byReviewedAtAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewedAtFrom=${encodeURIComponent(secondReviewBody.data.updatedAt)}&reviewedAtTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewedAtAlias.status, 200);
  const byReviewedAtAliasBody = (await byReviewedAtAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; createdAt: string }>;
    };
  };
  assert.equal(byReviewedAtAliasBody.data.total, 1);
  assert.deepEqual(byReviewedAtAliasBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewedAtAliasBody.data.items.map((item) => item.createdAt), [secondReviewBody.data.updatedAt]);

  const byReviewedAtExact = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewedAt=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewedAtExact.status, 200);
  const byReviewedAtExactBody = (await byReviewedAtExact.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; createdAt: string }>;
    };
  };
  assert.equal(byReviewedAtExactBody.data.total, 1);
  assert.deepEqual(byReviewedAtExactBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewedAtExactBody.data.items.map((item) => item.createdAt), [secondReviewBody.data.updatedAt]);

  const byReviewAtExact = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewAt=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewAtExact.status, 200);
  const byReviewAtExactBody = (await byReviewAtExact.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; createdAt: string }>;
    };
  };
  assert.equal(byReviewAtExactBody.data.total, 1);
  assert.deepEqual(byReviewAtExactBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId]);
  assert.deepEqual(byReviewAtExactBody.data.items.map((item) => item.createdAt), [secondReviewBody.data.updatedAt]);

  for (const query of [
    `created=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewed=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewCreatedAt=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewCreated=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewReviewed=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewReviewedAt=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewCreatedAtFrom=${encodeURIComponent(secondReviewBody.data.updatedAt)}&reviewCreatedAtTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewAtFrom=${encodeURIComponent(secondReviewBody.data.updatedAt)}&reviewAtTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewReviewedAtFrom=${encodeURIComponent(secondReviewBody.data.updatedAt)}&reviewReviewedAtTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewCreatedFrom=${encodeURIComponent(secondReviewBody.data.updatedAt)}&reviewCreatedTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewReviewedFrom=${encodeURIComponent(secondReviewBody.data.updatedAt)}&reviewReviewedTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`
  ]) {
    const byReviewCreatedAtAlias = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(byReviewCreatedAtAlias.status, 200, query);
    const byReviewCreatedAtAliasBody = (await byReviewCreatedAtAlias.json()) as {
      data: {
        total: number;
        items: Array<{ id: string; createdAt: string }>;
      };
    };
    assert.equal(byReviewCreatedAtAliasBody.data.total, 1, query);
    assert.deepEqual(byReviewCreatedAtAliasBody.data.items.map((item) => item.id), [secondReviewBody.data.auditId], query);
    assert.deepEqual(byReviewCreatedAtAliasBody.data.items.map((item) => item.createdAt), [secondReviewBody.data.updatedAt], query);
  }

  const byReviewedByIdAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewedById=00000000-0000-4000-8000-00000000f012`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewedByIdAlias.status, 200);
  const byReviewedByIdAliasBody = (await byReviewedByIdAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; reviewedByUserId: string }>;
    };
  };
  assert.equal(byReviewedByIdAliasBody.data.total, 1);
  assert.deepEqual(
    byReviewedByIdAliasBody.data.items.map((item) => item.reviewedByUserId),
    Array(byReviewedByIdAliasBody.data.total).fill('00000000-0000-4000-8000-00000000f012')
  );

  const byReviewedByAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewedBy=00000000-0000-4000-8000-00000000f012`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewedByAlias.status, 200);
  const byReviewedByAliasBody = (await byReviewedByAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; reviewedByUserId: string }>;
    };
  };
  assert.equal(byReviewedByAliasBody.data.total, 1);
  assert.deepEqual(
    byReviewedByAliasBody.data.items.map((item) => item.reviewedByUserId),
    Array(byReviewedByAliasBody.data.total).fill('00000000-0000-4000-8000-00000000f012')
  );

  const byReviewedByUserAlias = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewedByUser=00000000-0000-4000-8000-00000000f012`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(byReviewedByUserAlias.status, 200);
  const byReviewedByUserAliasBody = (await byReviewedByUserAlias.json()) as {
    data: {
      total: number;
      items: Array<{ id: string; reviewedByUserId: string }>;
    };
  };
  assert.equal(byReviewedByUserAliasBody.data.total, 1);
  assert.deepEqual(
    byReviewedByUserAliasBody.data.items.map((item) => item.reviewedByUserId),
    Array(byReviewedByUserAliasBody.data.total).fill('00000000-0000-4000-8000-00000000f012')
  );

  for (const query of [
    'reviewReviewerUserId=00000000-0000-4000-8000-00000000f012',
    'reviewReviewerUser=00000000-0000-4000-8000-00000000f012',
    'reviewReviewerId=00000000-0000-4000-8000-00000000f012',
    'reviewReviewer=00000000-0000-4000-8000-00000000f012',
    'reviewReviewedByUserId=00000000-0000-4000-8000-00000000f012',
    'reviewReviewedByUser=00000000-0000-4000-8000-00000000f012',
    'reviewReviewedById=00000000-0000-4000-8000-00000000f012',
    'reviewReviewedBy=00000000-0000-4000-8000-00000000f012'
  ]) {
    const byReviewReviewerAlias = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(byReviewReviewerAlias.status, 200, query);
    const byReviewReviewerAliasBody = (await byReviewReviewerAlias.json()) as {
      data: {
        total: number;
        items: Array<{ id: string; reviewedByUserId: string }>;
      };
    };
    assert.equal(byReviewReviewerAliasBody.data.total, 1, query);
    assert.deepEqual(
      byReviewReviewerAliasBody.data.items.map((item) => item.reviewedByUserId),
      Array(byReviewReviewerAliasBody.data.total).fill('00000000-0000-4000-8000-00000000f012'),
      query
    );
  }

  for (const query of ['decision=pending', 'status=pending', 'state=pending', 'reviewDecision=pending', 'reviewStatus=pending', 'reviewState=pending']) {
    const invalidDecision = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidDecision.status, 400);
    const invalidDecisionBody = (await invalidDecision.json()) as { error: { details?: { reason?: string } } };
    assert.equal(invalidDecisionBody.error.details?.reason, 'invalid_report_review_decision_filter');
  }

  const invalidAction = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?action=dismissed`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(invalidAction.status, 400);
  const invalidActionBody = (await invalidAction.json()) as { error: { details?: { reason?: string } } };
  assert.equal(invalidActionBody.error.details?.reason, 'invalid_report_review_action_filter');

  const invalidReviewId = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewId=not-a-uuid`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(invalidReviewId.status, 400);
  const invalidReviewIdBody = (await invalidReviewId.json()) as { error: { details?: { reason?: string } } };
  assert.equal(invalidReviewIdBody.error.details?.reason, 'invalid_report_review_id_filter');

  const invalidAuditId = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?auditId=not-a-uuid`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(invalidAuditId.status, 400);
  const invalidAuditIdBody = (await invalidAuditId.json()) as { error: { details?: { reason?: string } } };
  assert.equal(invalidAuditIdBody.error.details?.reason, 'invalid_report_review_audit_id_filter');


  const invalidReviewAuditId = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reviewAuditId=not-a-uuid`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(invalidReviewAuditId.status, 400);
  const invalidReviewAuditIdBody = (await invalidReviewAuditId.json()) as { error: { details?: { reason?: string } } };
  assert.equal(invalidReviewAuditIdBody.error.details?.reason, 'invalid_report_review_audit_id_filter');

  for (const query of [
    'reviewerId=not-a-uuid',
    'reviewerUser=not-a-uuid',
    'reviewer=not-a-uuid',
    'reviewedByUser=not-a-uuid',
    'reviewedBy=not-a-uuid',
    'reviewReviewerUserId=not-a-uuid',
    'reviewReviewerUser=not-a-uuid',
    'reviewReviewerId=not-a-uuid',
    'reviewReviewer=not-a-uuid',
    'reviewUserId=not-a-uuid',
    'reviewUser=not-a-uuid',
    'reviewReviewedByUserId=not-a-uuid',
    'reviewReviewedByUser=not-a-uuid',
    'reviewReviewedById=not-a-uuid',
    'reviewReviewedBy=not-a-uuid'
  ]) {
    const invalidReviewerUserId = await fetch(
      `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`,
      {
        headers: {
          authorization: `Bearer ${moderatorToken}`,
          'x-actor-role': 'MODERATOR'
        }
      }
    );
    assert.equal(invalidReviewerUserId.status, 400);
    const invalidReviewerUserIdBody = (await invalidReviewerUserId.json()) as { error: { details?: { reason?: string } } };
    assert.equal(invalidReviewerUserIdBody.error.details?.reason, 'invalid_report_review_reviewer_user_id_filter');
  }

  const invalidNoteContains = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?noteContains=%20%20%20`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(invalidNoteContains.status, 400);
  const invalidNoteContainsBody = (await invalidNoteContains.json()) as { error: { details?: { reason?: string } } };
  assert.equal(invalidNoteContainsBody.error.details?.reason, 'invalid_report_review_note_filter');

  const invalidReasonContains = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?reasonContains=%20%20%20`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(invalidReasonContains.status, 400);
  const invalidReasonContainsBody = (await invalidReasonContains.json()) as {
    error: { details?: { reason?: string } };
  };
  assert.equal(invalidReasonContainsBody.error.details?.reason, 'invalid_report_review_note_filter');

  for (const query of [
    'reviewReasonContains=%20%20%20',
    'reviewReason=%20%20%20',
    'reviewNote=%20%20%20',
    'note=%20%20%20'
  ]) {
    const invalidReviewReasonContains = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidReviewReasonContains.status, 400, query);
    const invalidReviewReasonContainsBody = (await invalidReviewReasonContains.json()) as {
      error: { details?: { reason?: string } };
    };
    assert.equal(invalidReviewReasonContainsBody.error.details?.reason, 'invalid_report_review_note_filter', query);
  }

  for (const query of [
    'evidenceContains=%20%20%20',
    'evidenceUrlContains=%20%20%20',
    'reviewEvidence=%20%20%20',
    'reviewEvidenceUrlContains=%20%20%20',
    'reviewEvidenceContains=%20%20%20',
    'reviewEvidenceUrl=%20%20%20',
    'evidence=%20%20%20',
    'evidenceUrl=%20%20%20'
  ]) {
    const invalidEvidenceUrlContains = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidEvidenceUrlContains.status, 400, query);
    const invalidEvidenceUrlContainsBody = (await invalidEvidenceUrlContains.json()) as {
      error: { details?: { reason?: string } };
    };
    assert.equal(invalidEvidenceUrlContainsBody.error.details?.reason, 'invalid_report_review_evidence_url_filter', query);
  }

  for (const query of ['created=not-a-date', 'reviewed=not-a-date', 'createdAtFrom=not-a-date', 'reviewCreatedAt=not-a-date', 'reviewCreated=not-a-date', 'reviewAt=not-a-date', 'reviewReviewed=not-a-date', 'reviewReviewedAt=not-a-date', 'reviewCreatedAtFrom=not-a-date', 'reviewAtFrom=not-a-date', 'reviewReviewedAtFrom=not-a-date', 'reviewReviewedFrom=not-a-date', 'reviewCreatedFrom=not-a-date']) {
    const invalidCreatedAt = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidCreatedAt.status, 400, query);
    const invalidCreatedAtBody = (await invalidCreatedAt.json()) as { error: { details?: { reason?: string } } };
    assert.equal(invalidCreatedAtBody.error.details?.reason, 'invalid_report_review_created_at_filter', query);
  }

  for (const query of [
    `createdAtFrom=${encodeURIComponent(actionReviewBody.data.updatedAt)}&createdAtTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewCreatedAtFrom=${encodeURIComponent(actionReviewBody.data.updatedAt)}&reviewCreatedAtTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewAtFrom=${encodeURIComponent(actionReviewBody.data.updatedAt)}&reviewAtTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewReviewedFrom=${encodeURIComponent(actionReviewBody.data.updatedAt)}&reviewReviewedTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`,
    `reviewCreatedFrom=${encodeURIComponent(actionReviewBody.data.updatedAt)}&reviewCreatedTo=${encodeURIComponent(secondReviewBody.data.updatedAt)}`
  ]) {
    const invalidCreatedAtRange = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/reviews?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidCreatedAtRange.status, 400, query);
    const invalidCreatedAtRangeBody = (await invalidCreatedAtRange.json()) as {
      error: { details?: { reason?: string } };
    };
    assert.equal(invalidCreatedAtRangeBody.error.details?.reason, 'invalid_report_review_created_at_range', query);
  }
});

test('DELETE /admin/reports/:id/assign closes the active assignment and clears current assignee', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000c091');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000c092');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '0f4d57d3-f6eb-4f98-b4ad-678834f0ab61',
      type: 'spam',
      reason: '활성 담당 해제 검증용 신고 사유입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const assigned = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'high',
      reason: '먼저 운영 담당자를 지정합니다.'
    })
  });
  assert.equal(assigned.status, 200);

  const unassigned = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true'
    }
  });
  assert.equal(unassigned.status, 200);
  const unassignedBody = (await unassigned.json()) as {
    data: { reportId: string; assigneeUserId: string; priority: string; assignmentId: string; unassignedAt: string };
  };
  assert.equal(unassignedBody.data.reportId, report.data.id);
  assert.equal(unassignedBody.data.assigneeUserId, 'moderator-user');
  assert.equal(unassignedBody.data.priority, 'high');
  assert.ok(unassignedBody.data.assignmentId);
  assert.ok(unassignedBody.data.unassignedAt);

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(history.status, 200);

  const historyBody = (await history.json()) as {
    data: {
      activeAssignmentId: string | null;
      activeAssigneeUserId: string | null;
      activePriority: string | null;
      items: Array<{ assignmentId: string; isActive: boolean; unassignedAt: string | null }>;
    };
  };

  assert.equal(historyBody.data.activeAssignmentId, null);
  assert.equal(historyBody.data.activeAssigneeUserId, null);
  assert.equal(historyBody.data.activePriority, null);
  assert.equal(historyBody.data.items.length, 1);
  assert.equal(historyBody.data.items[0]?.assignmentId, unassignedBody.data.assignmentId);
  assert.equal(historyBody.data.items[0]?.isActive, false);
  assert.equal(historyBody.data.items[0]?.unassignedAt, unassignedBody.data.unassignedAt);

  const secondUnassign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true'
    }
  });
  assert.equal(secondUnassign.status, 409);
  const secondUnassignBody = (await secondUnassign.json()) as { error: { details?: { reason?: string } } };
  assert.equal(secondUnassignBody.error.details?.reason, 'assignment_not_active');
});

test('GET /admin/reports/:id/assign returns append-only assignment history with current assignee', async () => {
  const reporterToken = makeToken('00000000-0000-0000-0000-00000000c101');
  const moderatorToken = makeToken('00000000-0000-0000-0000-00000000c102');

  const createReport = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${reporterToken}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      targetType: 'comment',
      targetId: '0f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
      type: 'spam',
      reason: '할당 이력 append-only 조회 검증용 신고 사유입니다.'
    })
  });
  assert.equal(createReport.status, 201);
  const report = (await createReport.json()) as { data: { id: string } };

  const firstAssign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'moderator-user',
      priority: 'high',
      reason: '초기 신고 검토를 위한 우선 할당입니다.'
    })
  });
  assert.equal(firstAssign.status, 200);

  const secondAssign = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR',
      'x-confirm-action': 'true',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      assigneeUserId: 'admin-user',
      priority: 'normal',
      reason: '에스컬레이션 검토를 위해 관리자에게 재할당합니다.'
    })
  });
  assert.equal(secondAssign.status, 200);

  const history = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(history.status, 200);

  const historyBody = (await history.json()) as {
    data: {
      reportId: string;
      total: number;
      activeAssignmentId: string | null;
      activeAssigneeUserId: string | null;
      activePriority: string | null;
      lastAssignedAt: string | null;
      items: Array<{
        assignmentId: string;
        assigneeUserId: string;
        assignee: { userId: string; displayName: string; role: string; status: string } | null;
        assignedByUserId: string | null;
        assignedBy: { userId: string; displayName: string; role: string; status: string } | null;
        priority: string;
        reason: string;
        assignedAt: string;
        unassignedAt: string | null;
        isActive: boolean;
      }>;
    };
  };

  assert.equal(historyBody.data.reportId, report.data.id);
  assert.equal(historyBody.data.total, 2);
  assert.equal(historyBody.data.activeAssignmentId, historyBody.data.items[0]?.assignmentId ?? null);
  assert.equal(historyBody.data.activeAssigneeUserId, 'admin-user');
  assert.equal(historyBody.data.activePriority, 'normal');
  assert.equal(historyBody.data.lastAssignedAt, historyBody.data.items[0]?.assignedAt ?? null);
  assert.equal(historyBody.data.items.length, 2);
  assert.equal(historyBody.data.items[0]?.assigneeUserId, 'admin-user');
  assert.deepEqual(historyBody.data.items[0]?.assignee, {
    userId: 'admin-user',
    displayName: 'Admin User',
    role: 'ADMIN',
    status: 'active'
  });
  assert.equal(historyBody.data.items[0]?.assignedByUserId, '00000000-0000-0000-0000-00000000c102');
  assert.equal(historyBody.data.items[0]?.assignedBy, null);
  assert.equal(historyBody.data.items[0]?.priority, 'normal');
  assert.equal(historyBody.data.items[0]?.isActive, true);
  assert.equal(historyBody.data.items[0]?.unassignedAt, null);
  assert.equal(historyBody.data.items[1]?.assigneeUserId, 'moderator-user');
  assert.equal(historyBody.data.items[1]?.priority, 'high');
  assert.equal(historyBody.data.items[1]?.isActive, false);
  assert.ok(historyBody.data.items[1]?.unassignedAt);

  for (const query of ['activeOnly=true', 'isActive=true', 'assignmentActive=true']) {
    const activeOnly = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(activeOnly.status, 200, query);
    const activeOnlyBody = (await activeOnly.json()) as {
      data: { total: number; items: Array<{ assigneeUserId: string; isActive: boolean }> };
    };
    assert.equal(activeOnlyBody.data.total, 1, query);
    assert.equal(activeOnlyBody.data.items.length, 1, query);
    assert.equal(activeOnlyBody.data.items[0]?.assigneeUserId, 'admin-user', query);
    assert.equal(activeOnlyBody.data.items[0]?.isActive, true, query);
  }

  for (const query of [
    'activeOnly=false&assignee=moderator-user&priority=high&assignedBy=00000000-0000-0000-0000-00000000c102',
    'activeOnly=false&assigneeUser=moderator-user&priority=high&assignedByUser=00000000-0000-0000-0000-00000000c102',
    'activeOnly=false&assigneeUser=moderator-user&priority=high&assigner=00000000-0000-0000-0000-00000000c102',
    'activeOnly=false&assigneeId=moderator-user&priority=high&assignerUserId=00000000-0000-0000-0000-00000000c102'
  ]) {
    const previousAssigneeOnly = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(previousAssigneeOnly.status, 200, query);
    const previousAssigneeBody = (await previousAssigneeOnly.json()) as {
      data: { total: number; items: Array<{ assigneeUserId: string; priority: string; isActive: boolean }> };
    };
    assert.equal(previousAssigneeBody.data.total, 1, query);
    assert.equal(previousAssigneeBody.data.items.length, 1, query);
    assert.equal(previousAssigneeBody.data.items[0]?.assigneeUserId, 'moderator-user', query);
    assert.equal(previousAssigneeBody.data.items[0]?.priority, 'high', query);
    assert.equal(previousAssigneeBody.data.items[0]?.isActive, false, query);
  }

  for (const expectation of [
    {
      query: 'reasonContains=%EC%B4%88%EA%B8%B0%20%EC%8B%A0%EA%B3%A0%20%EA%B2%80%ED%86%A0',
      assigneeUserId: 'moderator-user',
      reasonPattern: /초기 신고 검토/
    },
    {
      query: 'assignmentReasonContains=%EC%9E%AC%ED%95%A0%EB%8B%B9%ED%95%A9%EB%8B%88%EB%8B%A4',
      assigneeUserId: 'admin-user',
      reasonPattern: /재할당합니다/
    },
    {
      query: 'assignmentReason=%EC%9E%AC%ED%95%A0%EB%8B%B9%ED%95%A9%EB%8B%88%EB%8B%A4',
      assigneeUserId: 'admin-user',
      reasonPattern: /재할당합니다/
    },
    {
      query: 'reason=%EC%B4%88%EA%B8%B0%20%EC%8B%A0%EA%B3%A0%20%EA%B2%80%ED%86%A0',
      assigneeUserId: 'moderator-user',
      reasonPattern: /초기 신고 검토/
    }
  ]) {
    const reasonFiltered = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${expectation.query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(reasonFiltered.status, 200, expectation.query);
    const reasonBody = (await reasonFiltered.json()) as {
      data: { total: number; items: Array<{ assignmentId: string; assigneeUserId: string; reason: string }> };
    };
    assert.equal(reasonBody.data.total, 1, expectation.query);
    assert.equal(reasonBody.data.items[0]?.assigneeUserId, expectation.assigneeUserId, expectation.query);
    assert.match(reasonBody.data.items[0]?.reason ?? '', expectation.reasonPattern, expectation.query);
  }

  for (const query of ['reasonContains=%20%20%20', 'assignmentReasonContains=%20', 'assignmentReason=%20', 'reason=%20%20']) {
    const invalidReasonFilter = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidReasonFilter.status, 400, query);
    const invalidReasonBody = (await invalidReasonFilter.json()) as { error: { details?: { reason?: string } } };
    assert.equal(invalidReasonBody.error.details?.reason, 'invalid_report_assignment_reason_filter', query);
  }

  for (const query of ['activeOnly=maybe', 'isActive=maybe', 'assignmentActive=maybe']) {
    const invalidActiveFilter = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidActiveFilter.status, 400, query);
    const invalidActiveBody = (await invalidActiveFilter.json()) as { error: { details?: { reason?: string } } };
    assert.equal(invalidActiveBody.error.details?.reason, 'invalid_report_assignment_active_filter', query);
  }

  const invalidPriorityFilter = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?priority=urgent`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(invalidPriorityFilter.status, 400);
  const invalidPriorityBody = (await invalidPriorityFilter.json()) as { error: { details?: { reason?: string } } };
  assert.equal(invalidPriorityBody.error.details?.reason, 'invalid_report_assignment_priority_filter');

  for (const query of [
    'createdAt=not-a-date',
    'createdAtFrom=not-a-date',
    'createdAtTo=not-a-date',
    'assigned=not-a-date',
    'assignmentAssignedAt=not-a-date',
    'assignmentAssigned=not-a-date',
    'assignmentAssignedAtFrom=not-a-date',
    'assignmentAssignedFrom=not-a-date',
    'assignmentAssignedAtTo=not-a-date',
    'assignmentAssignedTo=not-a-date',
    'assignmentCreatedAt=not-a-date',
    'assignmentCreated=not-a-date',
    'assignmentCreatedAtFrom=not-a-date',
    'assignmentCreatedFrom=not-a-date',
    'assignmentCreatedAtTo=not-a-date',
    'assignmentCreatedTo=not-a-date'
  ]) {
    const invalidCreatedAtFilter = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidCreatedAtFilter.status, 400, query);
    const invalidCreatedAtBody = (await invalidCreatedAtFilter.json()) as { error: { details?: { reason?: string } } };
    assert.equal(invalidCreatedAtBody.error.details?.reason, 'invalid_report_assignment_assigned_at_filter', query);
  }

  for (const query of [
    'unassignedAt=not-a-date',
    'unassignedAtFrom=not-a-date',
    'unassignedAtTo=not-a-date',
    'unassignedFrom=not-a-date',
    'unassignedTo=not-a-date',
    'clearedAt=not-a-date',
    'cleared=not-a-date',
    'clearedAtFrom=not-a-date',
    'clearedFrom=not-a-date',
    'clearedAtTo=not-a-date',
    'clearedTo=not-a-date',
    'assignmentClearedAt=not-a-date',
    'assignmentClearedAtFrom=not-a-date',
    'assignmentClearedAtTo=not-a-date'
  ]) {
    const invalidUnassignedAtFilter = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidUnassignedAtFilter.status, 400, query);
    const invalidUnassignedAtBody = (await invalidUnassignedAtFilter.json()) as { error: { details?: { reason?: string } } };
    assert.equal(invalidUnassignedAtBody.error.details?.reason, 'invalid_report_assignment_unassigned_at_filter', query);
  }

  const previousAssignedAt = historyBody.data.items[1]?.assignedAt;
  assert.ok(previousAssignedAt);

  for (const query of [
    `activeOnly=false&assigneeId=moderator-user&priority=high&assignedAt=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&assigned=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&assignmentAssignedAt=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&assignmentAssigned=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&createdAt=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&assignmentCreatedAt=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&assignmentCreated=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&assignmentAssignedAtFrom=${encodeURIComponent(previousAssignedAt!)}&assignmentAssignedAtTo=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&assignmentAssignedFrom=${encodeURIComponent(previousAssignedAt!)}&assignmentAssignedTo=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&assignmentCreatedAtFrom=${encodeURIComponent(previousAssignedAt!)}&assignmentCreatedAtTo=${encodeURIComponent(previousAssignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&priority=high&assignmentCreatedFrom=${encodeURIComponent(previousAssignedAt!)}&assignmentCreatedTo=${encodeURIComponent(previousAssignedAt!)}`
  ]) {
    const assignedWindow = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(assignedWindow.status, 200, query);
    const assignedWindowBody = (await assignedWindow.json()) as {
      data: { total: number; items: Array<{ assignmentId: string; assigneeUserId: string; assignedAt: string }> };
    };
    assert.equal(assignedWindowBody.data.total, 1, query);
    assert.equal(assignedWindowBody.data.items[0]?.assigneeUserId, 'moderator-user', query);
    assert.equal(assignedWindowBody.data.items[0]?.assignedAt, previousAssignedAt, query);
  }

  const previousUnassignedAt = historyBody.data.items[1]?.unassignedAt;
  assert.ok(previousUnassignedAt);

  for (const query of [
    `activeOnly=false&assigneeId=moderator-user&unassignedAt=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&unassignedAtFrom=${encodeURIComponent(previousUnassignedAt!)}&unassignedAtTo=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&unassignedFrom=${encodeURIComponent(previousUnassignedAt!)}&unassignedTo=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&clearedAt=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&cleared=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&clearedAtFrom=${encodeURIComponent(previousUnassignedAt!)}&clearedAtTo=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&clearedFrom=${encodeURIComponent(previousUnassignedAt!)}&clearedTo=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&assignmentClearedAt=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&assignmentClearedAtFrom=${encodeURIComponent(previousUnassignedAt!)}&assignmentClearedAtTo=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&assignmentUnassignedAt=${encodeURIComponent(previousUnassignedAt!)}`,
    `activeOnly=false&assigneeId=moderator-user&assignmentUnassignedFrom=${encodeURIComponent(previousUnassignedAt!)}&assignmentUnassignedTo=${encodeURIComponent(previousUnassignedAt!)}`
  ]) {
    const unassignedWindow = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(unassignedWindow.status, 200, query);
    const unassignedWindowBody = (await unassignedWindow.json()) as {
      data: { total: number; items: Array<{ assignmentId: string; assigneeUserId: string; unassignedAt: string | null }> };
    };
    assert.equal(unassignedWindowBody.data.total, 1, query);
    assert.equal(unassignedWindowBody.data.items[0]?.assigneeUserId, 'moderator-user', query);
    assert.equal(unassignedWindowBody.data.items[0]?.unassignedAt, previousUnassignedAt, query);
  }

  const previousAssignmentId = historyBody.data.items[1]?.assignmentId;
  assert.ok(previousAssignmentId);

  for (const query of [
    `assignmentId=${previousAssignmentId!}`,
    `id=${previousAssignmentId!}`,
    `auditId=${previousAssignmentId!}`,
    `assignmentAuditId=${previousAssignmentId!}`,
    `assignmentAudit=${previousAssignmentId!}`
  ]) {
    const assignmentIdFiltered = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(assignmentIdFiltered.status, 200, query);
    const assignmentIdBody = (await assignmentIdFiltered.json()) as {
      data: {
        total: number;
        items: Array<{
          id: string;
          assignmentId: string;
          auditId: string;
          assignmentAuditId: string;
          assigneeUserId: string;
          isActive: boolean;
        }>;
      };
    };
    assert.equal(assignmentIdBody.data.total, 1, query);
    assert.equal(assignmentIdBody.data.items[0]?.id, previousAssignmentId, query);
    assert.equal(assignmentIdBody.data.items[0]?.assignmentId, previousAssignmentId, query);
    assert.equal(assignmentIdBody.data.items[0]?.auditId, previousAssignmentId, query);
    assert.equal(assignmentIdBody.data.items[0]?.assignmentAuditId, previousAssignmentId, query);
    assert.equal(assignmentIdBody.data.items[0]?.assigneeUserId, 'moderator-user', query);
    assert.equal(assignmentIdBody.data.items[0]?.isActive, false, query);
  }

  for (const query of [
    'assignmentId=not-a-uuid',
    'id=not-a-uuid',
    'auditId=not-a-uuid',
    'assignmentAuditId=not-a-uuid',
    'assignmentAudit=not-a-uuid'
  ]) {
    const invalidAssignmentIdFilter = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?${query}`, {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    });
    assert.equal(invalidAssignmentIdFilter.status, 400, query);
    const invalidAssignmentIdBody = (await invalidAssignmentIdFilter.json()) as { error: { details?: { reason?: string } } };
    assert.equal(invalidAssignmentIdBody.error.details?.reason, 'invalid_report_assignment_id_filter', query);
  }

  const invalidAssignedAtFilter = await fetch(`${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?assignedFrom=not-a-date`, {
    headers: {
      authorization: `Bearer ${moderatorToken}`,
      'x-actor-role': 'MODERATOR'
    }
  });
  assert.equal(invalidAssignedAtFilter.status, 400);
  const invalidAssignedAtBody = (await invalidAssignedAtFilter.json()) as { error: { details?: { reason?: string } } };
  assert.equal(invalidAssignedAtBody.error.details?.reason, 'invalid_report_assignment_assigned_at_filter');

  const invalidAssignedAtRange = await fetch(
    `${baseUrl}/api/v1/admin/reports/${report.data.id}/assign?assignedFrom=${encodeURIComponent('9999-12-31T23:59:59.999Z')}&assignedTo=${encodeURIComponent('2000-01-01T00:00:00.000Z')}`,
    {
      headers: {
        authorization: `Bearer ${moderatorToken}`,
        'x-actor-role': 'MODERATOR'
      }
    }
  );
  assert.equal(invalidAssignedAtRange.status, 400);
  const invalidAssignedAtRangeBody = (await invalidAssignedAtRange.json()) as { error: { details?: { reason?: string } } };
  assert.equal(invalidAssignedAtRangeBody.error.details?.reason, 'invalid_report_assignment_assigned_at_range');
});

test('POST /reports auto-limits match after 3 distinct open reporters', async () => {
  const targetMatchId = 'af58ca31-7d77-47cc-a371-ac0fd2fcefb2';
  const reportPayload = {
    targetType: 'match',
    targetId: targetMatchId,
    type: 'other',
    reason: '자동 제한 임계치 검증을 위한 충분히 긴 신고 사유입니다.'
  };

  for (const userId of ['00000000-0000-0000-0000-00000000aa01', '00000000-0000-0000-0000-00000000aa02', '00000000-0000-0000-0000-00000000aa03']) {
    const response = await fetch(`${baseUrl}/api/v1/reports`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${makeToken(userId)}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(reportPayload)
    });
    assert.equal(response.status, 201);
  }

  const matchDetail = await fetch(`${baseUrl}/api/v1/matches/${targetMatchId}`);
  assert.equal(matchDetail.status, 200);
  const detailBody = (await matchDetail.json()) as { data: { status: string } };
  assert.equal(detailBody.data.status, 'limited');
});
