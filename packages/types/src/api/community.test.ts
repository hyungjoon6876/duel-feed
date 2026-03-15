import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adminAppealDetailResponseSchema,
  adminAppealListResponseSchema,
  appealReviewHistoryResponseSchema,
  assignReportRequestSchema,
  createAppealResponseSchema,
  createCommentRequestSchema,
  createReportRequestSchema,
  reportAppealDetailResponseSchema,
  reportAssignmentHistoryResponseSchema,
  reportReviewHistoryResponseSchema,
  reviewAppealRequestSchema,
  reviewAppealResponseSchema,
  reviewReportRequestSchema
} from '../index.js';

test('createCommentRequestSchema validates content length', () => {
  assert.equal(createCommentRequestSchema.safeParse({ content: 'ok' }).success, true);
  assert.equal(createCommentRequestSchema.safeParse({ content: '' }).success, false);
  assert.equal(createCommentRequestSchema.safeParse({ content: 'a'.repeat(1001) }).success, false);
});

test('createReportRequestSchema validates enums and reason length', () => {
  const valid = createReportRequestSchema.safeParse({
    targetType: 'comment',
    targetId: '11111111-1111-1111-1111-111111111111',
    type: 'spam',
    reason: 'this is a valid reason'
  });
  assert.equal(valid.success, true);

  const invalidType = createReportRequestSchema.safeParse({
    targetType: 'comment',
    targetId: '11111111-1111-1111-1111-111111111111',
    type: 'invalid',
    reason: 'this is a valid reason'
  });
  assert.equal(invalidType.success, false);

  const shortReason = createReportRequestSchema.safeParse({
    targetType: 'comment',
    targetId: '11111111-1111-1111-1111-111111111111',
    type: 'spam',
    reason: 'short'
  });
  assert.equal(shortReason.success, false);
});

test('reviewReportRequestSchema enforces decision/action/evidence coupling', () => {
  const dismissed = reviewReportRequestSchema.safeParse({
    decision: 'dismissed',
    note: 'dismiss case due to invalid evidence',
    evidenceUrls: []
  });
  assert.equal(dismissed.success, true);

  const missingAction = reviewReportRequestSchema.safeParse({
    decision: 'action_taken',
    note: 'confirmed policy violation with screenshots',
    evidenceUrls: ['https://example.com/evidence/1']
  });
  assert.equal(missingAction.success, false);

  const missingEvidence = reviewReportRequestSchema.safeParse({
    decision: 'escalated',
    note: 'escalate to admin legal queue',
    evidenceUrls: []
  });
  assert.equal(missingEvidence.success, false);
});

test('assignReportRequestSchema validates assignee/priority/reason', () => {
  const valid = assignReportRequestSchema.safeParse({
    assigneeUserId: '11111111-1111-1111-1111-111111111111',
    priority: 'high',
    reason: 'Assigning this report to the moderation lead for immediate follow-up.'
  });
  assert.equal(valid.success, true);

  const invalidPriority = assignReportRequestSchema.safeParse({
    assigneeUserId: '11111111-1111-1111-1111-111111111111',
    priority: 'urgent',
    reason: 'Assigning this report to the moderation lead for immediate follow-up.'
  });
  assert.equal(invalidPriority.success, false);
});

test('report history response schemas validate persisted review/assignment payloads', () => {
  const reviewHistory = reportReviewHistoryResponseSchema.safeParse({
    reportId: '22222222-2222-2222-2222-222222222222',
    items: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        reviewId: '33333333-3333-4333-8333-333333333333',
        auditId: '33333333-3333-4333-8333-333333333333',
        reviewAuditId: '33333333-3333-4333-8333-333333333333',
        fromStatus: 'in_review',
        toStatus: 'action_taken',
        decision: 'action_taken',
        action: 'hide',
        note: 'Confirmed violation with screenshot evidence and moderator reproduction.',
        evidenceUrls: ['https://example.com/evidence/report-1'],
        reviewerUserId: '44444444-4444-4444-8444-444444444444',
        reviewedByUserId: '44444444-4444-4444-8444-444444444444',
        createdAt: '2026-03-10T03:00:00.000Z',
        reviewedAt: '2026-03-10T03:00:00.000Z'
      }
    ],
    total: 1
  });
  assert.equal(reviewHistory.success, true);

  const assignmentHistory = reportAssignmentHistoryResponseSchema.safeParse({
    reportId: '22222222-2222-2222-2222-222222222222',
    items: [
      {
        assignmentId: '55555555-5555-4555-8555-555555555555',
        assigneeUserId: '66666666-6666-4666-8666-666666666666',
        assignee: {
          userId: '66666666-6666-4666-8666-666666666666',
          displayName: 'Moderator Kim',
          role: 'MODERATOR',
          status: 'active'
        },
        assignedByUserId: '77777777-7777-4777-8777-777777777777',
        assignedBy: {
          userId: '77777777-7777-4777-8777-777777777777',
          displayName: 'Admin Park',
          role: 'ADMIN',
          status: 'active'
        },
        priority: 'normal',
        reason: 'Queue balancing after first-pass triage completion for this report.',
        assignedAt: '2026-03-10T03:01:00.000Z',
        unassignedAt: null,
        isActive: true
      }
    ],
    total: 1,
    activeAssignmentId: '55555555-5555-4555-8555-555555555555',
    activeAssigneeUserId: '66666666-6666-4666-8666-666666666666',
    activePriority: 'normal',
    lastAssignedAt: '2026-03-10T03:01:00.000Z'
  });
  assert.equal(assignmentHistory.success, true);
});

test('appeal response schemas validate user/admin detail and review payloads', () => {
  const createAppeal = createAppealResponseSchema.safeParse({
    appealId: '88888888-8888-4888-8888-888888888888',
    id: '88888888-8888-4888-8888-888888888888',
    reportId: '99999999-9999-4999-8999-999999999999',
    status: 'submitted',
    operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    auditId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  });
  assert.equal(createAppeal.success, true);

  const userDetail = reportAppealDetailResponseSchema.safeParse({
    appealId: '88888888-8888-4888-8888-888888888888',
    reportId: '99999999-9999-4999-8999-999999999999',
    status: 'accepted',
    createdAt: '2026-03-10T03:05:00.000Z',
    operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    submitAuditId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    reviewedAt: '2026-03-10T03:10:00.000Z',
    reviewAction: 'restore',
    reviewNote: 'Accepted after correlating moderator timeline and appeal evidence.',
    reviewEvidenceUrls: ['https://example.com/evidence/appeal-review-1'],
    reviewId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    reviewAuditId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    sourceReportStatus: 'action_taken',
    sourceReportResolvedAt: '2026-03-10T03:00:00.000Z',
    reportStatus: 'action_taken',
    reportResolvedAt: '2026-03-10T03:00:00.000Z'
  });
  assert.equal(userDetail.success, true);

  const adminList = adminAppealListResponseSchema.safeParse({
    items: [
      {
        appealId: '88888888-8888-4888-8888-888888888888',
        id: '88888888-8888-4888-8888-888888888888',
        reportId: '99999999-9999-4999-8999-999999999999',
        appellantUserId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        reason: 'Please reconsider after checking the additional moderation context.',
        evidenceUrls: ['https://example.com/evidence/appeal-submit-1'],
        status: 'submitted',
        reviewDecision: null,
        reviewStatus: null,
        reviewState: null,
        createdAt: '2026-03-10T03:05:00.000Z',
        operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        submitAuditId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        reviewedByUserId: null,
        reviewedById: null,
        reviewedByUser: null,
        reviewedBy: null,
        reviewerUserId: null,
        reviewerId: null,
        reviewerUser: null,
        reviewer: null,
        reviewUserId: null,
        reviewUser: null,
        reviewedAt: null,
        reviewed: null,
        reviewReviewedAt: null,
        reviewReviewed: null,
        latestReviewReviewerUserId: null,
        latestReviewReviewerId: null,
        latestReviewReviewerUser: null,
        latestReviewReviewer: null,
        latestReviewReviewedByUserId: null,
        latestReviewReviewedById: null,
        latestReviewReviewedByUser: null,
        latestReviewReviewedBy: null,
        latestReviewReviewedUserId: null,
        latestReviewReviewedUser: null,
        latestReviewUserId: null,
        latestReviewUser: null,
        latestReviewerUserId: null,
        latestReviewerId: null,
        latestReviewerUser: null,
        latestReviewer: null,
        latestReviewedByUserId: null,
        latestReviewedById: null,
        latestReviewedByUser: null,
        latestReviewedBy: null,
        latestReviewedUserId: null,
        latestReviewedUser: null,
        latestUserId: null,
        latestUser: null,
        latestReviewedAt: null,
        latestReviewed: null,
        latestReviewAt: null,
        latestReviewReviewedAt: null,
        latestReviewReviewed: null,
        latestReviewCreatedAt: null,
        latestReviewCreated: null,
        latestCreatedAt: null,
        latestCreated: null,
        reviewNote: null,
        latestReviewNote: null,
        latestReason: null,
        latestReviewDecision: null,
        latestReviewStatus: null,
        latestReviewState: null,
        reviewAction: null,
        reviewEvidenceUrls: [],
        latestReviewEvidenceUrls: [],
        latestEvidenceUrls: [],
        reviewId: null,
        latestReviewId: null,
        auditId: null,
        reviewAuditId: null,
        reviewAudit: null,
        latestReviewAuditId: null,
        latestReviewAudit: null,
        latestAuditId: null,
        latestAudit: null,
        reportReason: null,
        reportTargetType: null,
        reportTargetId: null,
        reportType: null,
        subjectUserId: null,
        reporterUserId: null,
        sourceReportStatus: 'escalated',
        sourceReportResolvedAt: '2026-03-10T03:00:00.000Z',
        reportStatus: 'escalated',
        reportResolvedAt: '2026-03-10T03:00:00.000Z'
      }
    ],
    limit: 25
  });
  assert.equal(adminList.success, true);
  assert.equal(adminList.data.items[0]?.reviewId, null);

  const adminListMissingSourceResolvedAt = adminAppealListResponseSchema.safeParse({
    items: [
      {
        appealId: '88888888-8888-4888-8888-888888888888',
        reportId: '99999999-9999-4999-8999-999999999999',
        appellantUserId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        status: 'submitted',
        reviewDecision: null,
        createdAt: '2026-03-10T03:05:00.000Z',
        operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        submitAuditId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        reviewedByUserId: null,
        reviewedById: null,
        reviewedByUser: null,
        reviewedBy: null,
        reviewerUserId: null,
        reviewerId: null,
        reviewerUser: null,
        reviewer: null,
        reviewedAt: null,
        reviewed: null,
        reviewReviewedAt: null,
        reviewReviewed: null,
        reviewNote: null,
        reviewAction: null,
        reviewEvidenceUrls: [],
        reviewId: null,
        auditId: null,
        reviewAuditId: null,
        reviewAudit: null,
        reportTargetType: null,
        reportType: null,
        sourceReportStatus: 'escalated',
        reportStatus: 'escalated',
        reportResolvedAt: '2026-03-10T03:00:00.000Z'
      }
    ],
    limit: 25
  });
  assert.equal(adminListMissingSourceResolvedAt.success, false);

  const adminDetail = adminAppealDetailResponseSchema.safeParse({
    appealId: '88888888-8888-4888-8888-888888888888',
    id: '88888888-8888-4888-8888-888888888888',
    reportId: '99999999-9999-4999-8999-999999999999',
    appellantUserId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    reason: 'Please reconsider after checking the additional moderation context.',
    evidenceUrls: ['https://example.com/evidence/appeal-submit-1'],
    status: 'rejected',
    reviewDecision: 'rejected',
    reviewStatus: 'rejected',
    reviewState: 'rejected',
    createdAt: '2026-03-10T03:05:00.000Z',
    operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    submitAuditId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    reviewedByUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewedById: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewedByUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewedBy: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewerUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewerId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewerUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewer: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    reviewedAt: '2026-03-10T03:10:00.000Z',
    reviewed: '2026-03-10T03:10:00.000Z',
    reviewReviewedAt: '2026-03-10T03:10:00.000Z',
    reviewReviewed: '2026-03-10T03:10:00.000Z',
    latestReviewReviewerUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewReviewerId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewReviewerUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewReviewer: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewReviewedByUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewReviewedById: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewReviewedByUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewReviewedBy: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewReviewedUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewReviewedUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewerUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewerId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewerUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewer: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewedByUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewedById: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewedByUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewedBy: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewedUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewedUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestUser: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    latestReviewedAt: '2026-03-10T03:10:00.000Z',
    latestReviewed: '2026-03-10T03:10:00.000Z',
    latestReviewAt: '2026-03-10T03:10:00.000Z',
    latestReviewReviewedAt: '2026-03-10T03:10:00.000Z',
    latestReviewReviewed: '2026-03-10T03:10:00.000Z',
    latestReviewCreatedAt: '2026-03-10T03:10:00.000Z',
    latestReviewCreated: '2026-03-10T03:10:00.000Z',
    latestCreatedAt: '2026-03-10T03:10:00.000Z',
    latestCreated: '2026-03-10T03:10:00.000Z',
    reviewAction: 'none',
    reviewNote: 'Rejected because the original action still matches the confirmed evidence.',
    latestReviewNote: 'Rejected because the original action still matches the confirmed evidence.',
    latestReason: 'Rejected because the original action still matches the confirmed evidence.',
    latestReviewDecision: 'rejected',
    latestReviewStatus: 'rejected',
    latestReviewState: 'rejected',
    reviewEvidenceUrls: [],
    latestReviewEvidenceUrls: [],
    latestEvidenceUrls: [],
    reviewId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    latestReviewId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    auditId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    reviewAuditId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    reviewAudit: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    latestReviewAuditId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    latestReviewAudit: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    latestAuditId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    latestAudit: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    reportReason: null,
    reportTargetType: 'match',
    reportTargetId: 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa',
    reportType: 'spam',
    subjectUserId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    reporterUserId: '11111111-1111-4111-8111-111111111111',
    sourceReportStatus: 'action_taken',
    sourceReportResolvedAt: '2026-03-10T03:00:00.000Z',
    reportStatus: 'action_taken',
    reportResolvedAt: '2026-03-10T03:00:00.000Z'
  });
  assert.equal(adminDetail.success, true);

  const reviewAppeal = reviewAppealResponseSchema.safeParse({
    appealId: '88888888-8888-4888-8888-888888888888',
    reportId: '99999999-9999-4999-8999-999999999999',
    status: 'accepted',
    reviewedAt: '2026-03-10T03:10:00.000Z',
    reviewAuditId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    actionApplied: 'restore',
    reportStatusAfter: 'action_taken',
    auditId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    updatedAt: '2026-03-10T03:10:00.000Z'
  });
  assert.equal(reviewAppeal.success, true);

  const appealReviewHistory = appealReviewHistoryResponseSchema.safeParse({
    appealId: '88888888-8888-4888-8888-888888888888',
    reportId: '99999999-9999-4999-8999-999999999999',
    items: [
      {
        reviewId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        auditId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        reviewAuditId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        appealId: '88888888-8888-4888-8888-888888888888',
        reportId: '99999999-9999-4999-8999-999999999999',
        reviewerUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        reviewedByUserId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        decision: 'accepted',
        status: 'accepted',
        state: 'accepted',
        reviewDecision: 'accepted',
        action: 'restore',
        note: 'Accepted after correlating moderator timeline and appeal evidence.',
        evidenceUrls: ['https://example.com/evidence/appeal-review-1'],
        createdAt: '2026-03-10T03:10:00.000Z',
        reviewedAt: '2026-03-10T03:10:00.000Z'
      }
    ],
    total: 1
  });
  assert.equal(appealReviewHistory.success, true);
});

test('reviewAppealRequestSchema enforces decision/action coupling', () => {
  const acceptedValid = reviewAppealRequestSchema.safeParse({
    decision: 'accepted',
    action: 'restore',
    note: 'Accepted after full timeline review and contradiction evidence checks.',
    evidenceUrls: ['https://example.com/evidence/appeal-accepted']
  });
  assert.equal(acceptedValid.success, true);

  const acceptedMissingAction = reviewAppealRequestSchema.safeParse({
    decision: 'accepted',
    note: 'Accepted but missing action should fail validation here.',
    evidenceUrls: ['https://example.com/evidence/appeal-missing-action']
  });
  assert.equal(acceptedMissingAction.success, false);

  const acceptedMissingEvidence = reviewAppealRequestSchema.safeParse({
    decision: 'accepted',
    action: 'restore',
    note: 'Accepted but without evidence should now fail validation.'
  });
  assert.equal(acceptedMissingEvidence.success, false);

  const rejectedWithAction = reviewAppealRequestSchema.safeParse({
    decision: 'rejected',
    action: 'warn_user',
    note: 'Rejected case must not carry additional moderation action.'
  });
  assert.equal(rejectedWithAction.success, false);
});
