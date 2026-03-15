import { z } from 'zod';

export const reportTypeSchema = z.enum(['copyright', 'harassment', 'spam', 'other']);
export const reportTargetTypeSchema = z.enum(['character', 'comment', 'match']);

export const createReportRequestSchema = z.object({
  targetType: reportTargetTypeSchema,
  targetId: z.string().uuid(),
  type: reportTypeSchema,
  reason: z.string().min(10).max(1000)
});

export type CreateReportRequest = z.infer<typeof createReportRequestSchema>;

export const createAppealRequestSchema = z.object({
  reason: z.string().min(10).max(1000),
  evidenceUrls: z.array(z.string().url().startsWith('https://')).max(10).optional().default([])
});

export type CreateAppealRequest = z.infer<typeof createAppealRequestSchema>;

export const reviewReportDecisionSchema = z.enum(['dismissed', 'action_taken', 'escalated']);
export const reviewReportActionSchema = z.enum(['limit', 'hide', 'restore', 'suspend_user', 'warn_user', 'archive']);

export const reviewReportRequestSchema = z
  .object({
    decision: reviewReportDecisionSchema,
    action: reviewReportActionSchema.optional(),
    note: z.string().min(10).max(1000),
    evidenceUrls: z.array(z.string().url().startsWith('https://')).max(10).optional().default([])
  })
  .superRefine((value, ctx) => {
    if (value.decision === 'action_taken' && !value.action) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['action'], message: 'action_required_for_action_taken' });
    }

    if (value.decision !== 'action_taken' && value.action) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['action'], message: 'action_must_be_empty_unless_action_taken' });
    }

    if (value.decision !== 'dismissed' && value.evidenceUrls.length < 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['evidenceUrls'], message: 'evidence_required_for_non_dismissed' });
    }
  });

export type ReviewReportRequest = z.infer<typeof reviewReportRequestSchema>;

export const assignReportPrioritySchema = z.enum(['high', 'normal', 'low']);

export const assignReportRequestSchema = z.object({
  assigneeUserId: z.string().uuid(),
  priority: assignReportPrioritySchema.optional().default('normal'),
  reason: z.string().min(10).max(1000)
});

export type AssignReportRequest = z.infer<typeof assignReportRequestSchema>;

export const reportReviewHistoryItemSchema = z.object({
  id: z.string().uuid(),
  reviewId: z.string().uuid(),
  auditId: z.string().uuid(),
  reviewAuditId: z.string().uuid(),
  fromStatus: z.enum(['open', 'in_review', 'dismissed', 'action_taken', 'escalated']),
  toStatus: z.enum(['open', 'in_review', 'dismissed', 'action_taken', 'escalated']),
  decision: reviewReportDecisionSchema,
  action: reviewReportActionSchema.nullable(),
  note: z.string().min(10).max(1000),
  evidenceUrls: z.array(z.string().url().startsWith('https://')).max(10),
  reviewerUserId: z.string().uuid(),
  reviewedByUserId: z.string().uuid(),
  createdAt: z.string().datetime(),
  reviewedAt: z.string().datetime()
});

export const reportReviewHistoryResponseSchema = z.object({
  reportId: z.string().uuid(),
  items: z.array(reportReviewHistoryItemSchema),
  total: z.number().int().min(0)
});

export type ReportReviewHistoryResponse = z.infer<typeof reportReviewHistoryResponseSchema>;

const assignmentActorSchema = z.object({
  userId: z.string().uuid(),
  displayName: z.string().min(1),
  role: z.enum(['USER', 'MODERATOR', 'ADMIN']),
  status: z.enum(['active', 'disabled', 'deleted'])
});

export const reportAssignmentHistoryItemSchema = z.object({
  assignmentId: z.string().uuid(),
  assigneeUserId: z.string().uuid(),
  assignee: assignmentActorSchema.nullable(),
  assignedByUserId: z.string().uuid().nullable(),
  assignedBy: assignmentActorSchema.nullable(),
  priority: assignReportPrioritySchema,
  reason: z.string().min(10).max(1000),
  assignedAt: z.string().datetime(),
  unassignedAt: z.string().datetime().nullable(),
  isActive: z.boolean()
});

export const reportAssignmentHistoryResponseSchema = z.object({
  reportId: z.string().uuid(),
  items: z.array(reportAssignmentHistoryItemSchema),
  total: z.number().int().min(0),
  activeAssignmentId: z.string().uuid().nullable(),
  activeAssigneeUserId: z.string().uuid().nullable(),
  activePriority: assignReportPrioritySchema.nullable(),
  lastAssignedAt: z.string().datetime().nullable()
});

export type ReportAssignmentHistoryResponse = z.infer<typeof reportAssignmentHistoryResponseSchema>;

export const appealStatusSchema = z.enum(['submitted', 'accepted', 'rejected']);
export const appealReviewActionSchema = z.enum(['restore', 'warn_user', 'suspend_user', 'archive', 'none']);
export const actionableReportStatusSchema = z.enum(['action_taken', 'escalated']);

export const createAppealResponseSchema = z.object({
  appealId: z.string().uuid(),
  reportId: z.string().uuid(),
  status: appealStatusSchema,
  operationId: z.string().uuid(),
  auditId: z.string().uuid()
});

const baseAppealDetailSchema = z.object({
  appealId: z.string().uuid(),
  reportId: z.string().uuid(),
  status: appealStatusSchema,
  createdAt: z.string().datetime(),
  operationId: z.string().uuid(),
  submitAuditId: z.string().uuid(),
  reviewedAt: z.string().datetime().nullable(),
  reviewAction: appealReviewActionSchema.nullable(),
  reviewNote: z.string().min(10).max(1000).nullable(),
  reviewEvidenceUrls: z.array(z.string().url().startsWith('https://')).max(10),
  reviewId: z.string().uuid().nullable(),
  reviewAuditId: z.string().uuid().nullable(),
  sourceReportStatus: actionableReportStatusSchema,
  sourceReportResolvedAt: z.string().datetime().nullable(),
  reportStatus: z.enum(['open', 'in_review', 'dismissed', 'action_taken', 'escalated']),
  reportResolvedAt: z.string().datetime().nullable()
});

export const reportAppealDetailResponseSchema = baseAppealDetailSchema.extend({
  appellantUserId: z.string().uuid().optional(),
  reason: z.string().min(10).max(1000).optional(),
  evidenceUrls: z.array(z.string().url().startsWith('https://')).max(10).optional()
});

export const adminAppealListItemSchema = z.object({
  appealId: z.string().uuid(),
  id: z.string().uuid(),
  reportId: z.string().uuid(),
  appellantUserId: z.string().uuid(),
  reason: z.string().min(10).max(1000),
  evidenceUrls: z.array(z.string().url().startsWith('https://')).max(10),
  status: appealStatusSchema,
  reviewDecision: z.enum(['accepted', 'rejected']).nullable(),
  reviewStatus: z.enum(['accepted', 'rejected']).nullable(),
  reviewState: z.enum(['accepted', 'rejected']).nullable(),
  createdAt: z.string().datetime(),
  operationId: z.string().uuid(),
  submitAuditId: z.string().uuid(),
  reviewedByUserId: z.string().uuid().nullable(),
  reviewedById: z.string().uuid().nullable(),
  reviewedByUser: z.string().uuid().nullable(),
  reviewedBy: z.string().uuid().nullable(),
  reviewerUserId: z.string().uuid().nullable(),
  reviewerId: z.string().uuid().nullable(),
  reviewerUser: z.string().uuid().nullable(),
  reviewer: z.string().uuid().nullable(),
  reviewUserId: z.string().uuid().nullable(),
  reviewUser: z.string().uuid().nullable(),
  reviewedAt: z.string().datetime().nullable(),
  reviewed: z.string().datetime().nullable(),
  reviewReviewedAt: z.string().datetime().nullable(),
  reviewReviewed: z.string().datetime().nullable(),
  latestReviewReviewerUserId: z.string().uuid().nullable(),
  latestReviewReviewerId: z.string().uuid().nullable(),
  latestReviewReviewerUser: z.string().uuid().nullable(),
  latestReviewReviewer: z.string().uuid().nullable(),
  latestReviewReviewedByUserId: z.string().uuid().nullable(),
  latestReviewReviewedById: z.string().uuid().nullable(),
  latestReviewReviewedByUser: z.string().uuid().nullable(),
  latestReviewReviewedBy: z.string().uuid().nullable(),
  latestReviewReviewedUserId: z.string().uuid().nullable(),
  latestReviewReviewedUser: z.string().uuid().nullable(),
  latestReviewUserId: z.string().uuid().nullable(),
  latestReviewUser: z.string().uuid().nullable(),
  latestReviewerUserId: z.string().uuid().nullable(),
  latestReviewerId: z.string().uuid().nullable(),
  latestReviewerUser: z.string().uuid().nullable(),
  latestReviewer: z.string().uuid().nullable(),
  latestReviewedByUserId: z.string().uuid().nullable(),
  latestReviewedById: z.string().uuid().nullable(),
  latestReviewedByUser: z.string().uuid().nullable(),
  latestReviewedBy: z.string().uuid().nullable(),
  latestReviewedUserId: z.string().uuid().nullable(),
  latestReviewedUser: z.string().uuid().nullable(),
  latestUserId: z.string().uuid().nullable(),
  latestUser: z.string().uuid().nullable(),
  latestReviewedAt: z.string().datetime().nullable(),
  latestReviewed: z.string().datetime().nullable(),
  latestReviewAt: z.string().datetime().nullable(),
  latestReviewReviewedAt: z.string().datetime().nullable(),
  latestReviewReviewed: z.string().datetime().nullable(),
  latestReviewCreatedAt: z.string().datetime().nullable(),
  latestReviewCreated: z.string().datetime().nullable(),
  latestCreatedAt: z.string().datetime().nullable(),
  latestCreated: z.string().datetime().nullable(),
  reviewNote: z.string().min(10).max(1000).nullable(),
  latestReviewNote: z.string().min(10).max(1000).nullable(),
  latestReason: z.string().min(10).max(1000).nullable(),
  latestReviewDecision: z.enum(['accepted', 'rejected']).nullable(),
  latestReviewStatus: z.enum(['accepted', 'rejected']).nullable(),
  latestReviewState: z.enum(['accepted', 'rejected']).nullable(),
  reviewAction: appealReviewActionSchema.nullable(),
  reviewEvidenceUrls: z.array(z.string().url().startsWith('https://')).max(10),
  latestReviewEvidenceUrls: z.array(z.string().url().startsWith('https://')).max(10),
  latestEvidenceUrls: z.array(z.string().url().startsWith('https://')).max(10),
  reviewId: z.string().uuid().nullable(),
  latestReviewId: z.string().uuid().nullable(),
  auditId: z.string().uuid().nullable(),
  reviewAuditId: z.string().uuid().nullable(),
  reviewAudit: z.string().uuid().nullable(),
  latestReviewAuditId: z.string().uuid().nullable(),
  latestReviewAudit: z.string().uuid().nullable(),
  latestAuditId: z.string().uuid().nullable(),
  latestAudit: z.string().uuid().nullable(),
  reportReason: z.string().min(10).max(1000).nullable(),
  reportTargetType: reportTargetTypeSchema.nullable(),
  reportTargetId: z.string().uuid().nullable(),
  reportType: reportTypeSchema.nullable(),
  subjectUserId: z.string().uuid().nullable(),
  reporterUserId: z.string().uuid().nullable(),
  sourceReportStatus: actionableReportStatusSchema,
  sourceReportResolvedAt: z.string().datetime().nullable(),
  reportStatus: z.enum(['open', 'in_review', 'dismissed', 'action_taken', 'escalated']).nullable(),
  reportResolvedAt: z.string().datetime().nullable()
});

export const adminAppealListResponseSchema = z.object({
  items: z.array(adminAppealListItemSchema),
  limit: z.number().int().min(1).max(100)
});

export const adminAppealDetailResponseSchema = baseAppealDetailSchema.extend({
  id: z.string().uuid(),
  appellantUserId: z.string().uuid(),
  reason: z.string().min(10).max(1000),
  evidenceUrls: z.array(z.string().url().startsWith('https://')).max(10),
  reviewDecision: z.enum(['accepted', 'rejected']).nullable(),
  reviewStatus: z.enum(['accepted', 'rejected']).nullable(),
  reviewState: z.enum(['accepted', 'rejected']).nullable(),
  reviewedByUserId: z.string().uuid().nullable(),
  reviewedById: z.string().uuid().nullable(),
  reviewedByUser: z.string().uuid().nullable(),
  reviewedBy: z.string().uuid().nullable(),
  reviewerUserId: z.string().uuid().nullable(),
  reviewerId: z.string().uuid().nullable(),
  reviewerUser: z.string().uuid().nullable(),
  reviewer: z.string().uuid().nullable(),
  reviewUserId: z.string().uuid().nullable(),
  reviewUser: z.string().uuid().nullable(),
  reviewedAt: z.string().datetime().nullable(),
  reviewed: z.string().datetime().nullable(),
  reviewReviewedAt: z.string().datetime().nullable(),
  reviewReviewed: z.string().datetime().nullable(),
  latestReviewReviewerUserId: z.string().uuid().nullable(),
  latestReviewReviewerId: z.string().uuid().nullable(),
  latestReviewReviewerUser: z.string().uuid().nullable(),
  latestReviewReviewer: z.string().uuid().nullable(),
  latestReviewReviewedByUserId: z.string().uuid().nullable(),
  latestReviewReviewedById: z.string().uuid().nullable(),
  latestReviewReviewedByUser: z.string().uuid().nullable(),
  latestReviewReviewedBy: z.string().uuid().nullable(),
  latestReviewReviewedUserId: z.string().uuid().nullable(),
  latestReviewReviewedUser: z.string().uuid().nullable(),
  latestReviewUserId: z.string().uuid().nullable(),
  latestReviewUser: z.string().uuid().nullable(),
  latestReviewerUserId: z.string().uuid().nullable(),
  latestReviewerId: z.string().uuid().nullable(),
  latestReviewerUser: z.string().uuid().nullable(),
  latestReviewer: z.string().uuid().nullable(),
  latestReviewedByUserId: z.string().uuid().nullable(),
  latestReviewedById: z.string().uuid().nullable(),
  latestReviewedByUser: z.string().uuid().nullable(),
  latestReviewedBy: z.string().uuid().nullable(),
  latestReviewedUserId: z.string().uuid().nullable(),
  latestReviewedUser: z.string().uuid().nullable(),
  latestUserId: z.string().uuid().nullable(),
  latestUser: z.string().uuid().nullable(),
  latestReviewedAt: z.string().datetime().nullable(),
  latestReviewed: z.string().datetime().nullable(),
  latestReviewAt: z.string().datetime().nullable(),
  latestReviewReviewedAt: z.string().datetime().nullable(),
  latestReviewReviewed: z.string().datetime().nullable(),
  latestReviewCreatedAt: z.string().datetime().nullable(),
  latestReviewCreated: z.string().datetime().nullable(),
  latestCreatedAt: z.string().datetime().nullable(),
  latestCreated: z.string().datetime().nullable(),
  reviewNote: z.string().min(10).max(1000).nullable(),
  latestReviewNote: z.string().min(10).max(1000).nullable(),
  latestReason: z.string().min(10).max(1000).nullable(),
  latestReviewDecision: z.enum(['accepted', 'rejected']).nullable(),
  latestReviewStatus: z.enum(['accepted', 'rejected']).nullable(),
  latestReviewState: z.enum(['accepted', 'rejected']).nullable(),
  auditId: z.string().uuid().nullable(),
  reviewId: z.string().uuid().nullable(),
  latestReviewId: z.string().uuid().nullable(),
  reviewAuditId: z.string().uuid().nullable(),
  reviewAudit: z.string().uuid().nullable(),
  latestReviewAuditId: z.string().uuid().nullable(),
  latestReviewAudit: z.string().uuid().nullable(),
  latestAuditId: z.string().uuid().nullable(),
  latestAudit: z.string().uuid().nullable(),
  reportReason: z.string().min(10).max(1000).nullable(),
  reportTargetType: reportTargetTypeSchema.nullable(),
  reportTargetId: z.string().uuid().nullable(),
  reportType: reportTypeSchema.nullable(),
  subjectUserId: z.string().uuid().nullable(),
  reporterUserId: z.string().uuid().nullable(),
  sourceReportStatus: actionableReportStatusSchema,
  sourceReportResolvedAt: z.string().datetime().nullable(),
  reportStatus: z.enum(['open', 'in_review', 'dismissed', 'action_taken', 'escalated']).nullable(),
  reportResolvedAt: z.string().datetime().nullable()
});

export const reviewAppealResponseSchema = z.object({
  appealId: z.string().uuid(),
  reportId: z.string().uuid(),
  status: z.enum(['accepted', 'rejected']),
  reviewedAt: z.string().datetime(),
  reviewAuditId: z.string().uuid(),
  operationId: z.string().uuid(),
  actionApplied: appealReviewActionSchema,
  reportStatusAfter: actionableReportStatusSchema,
  auditId: z.string().uuid(),
  updatedAt: z.string().datetime()
});

export const appealReviewHistoryItemSchema = z.object({
  id: z.string().uuid(),
  reviewId: z.string().uuid(),
  auditId: z.string().uuid(),
  reviewAuditId: z.string().uuid(),
  appealId: z.string().uuid(),
  reportId: z.string().uuid(),
  reviewerUserId: z.string().uuid(),
  reviewedByUserId: z.string().uuid(),
  decision: z.enum(['accepted', 'rejected']),
  status: z.enum(['accepted', 'rejected']),
  state: z.enum(['accepted', 'rejected']),
  reviewDecision: z.enum(['accepted', 'rejected']),
  action: appealReviewActionSchema,
  note: z.string().min(10).max(1000),
  evidenceUrls: z.array(z.string().url().startsWith('https://')).max(10),
  createdAt: z.string().datetime(),
  reviewedAt: z.string().datetime()
});

export const appealReviewHistoryResponseSchema = z.object({
  appealId: z.string().uuid(),
  reportId: z.string().uuid(),
  items: z.array(appealReviewHistoryItemSchema),
  total: z.number().int().min(0)
});

export const adminAppealDecisionSchema = z.enum(['accepted', 'rejected']);
export const adminAppealActionSchema = z.enum(['restore', 'warn_user', 'suspend_user', 'archive']);

export const reviewAppealRequestSchema = z
  .object({
    decision: adminAppealDecisionSchema,
    note: z.string().min(10).max(1000),
    action: adminAppealActionSchema.optional(),
    evidenceUrls: z.array(z.string().url().startsWith('https://')).max(10).optional().default([])
  })
  .superRefine((value, ctx) => {
    if (value.decision === 'accepted' && !value.action) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['action'], message: 'action_required_for_accepted' });
    }

    if (value.decision === 'rejected' && value.action) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['action'], message: 'action_must_be_empty_for_rejected' });
    }

    if (value.decision === 'accepted' && value.evidenceUrls.length < 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['evidenceUrls'], message: 'evidence_required_for_accepted' });
    }
  });

export type ReviewAppealRequest = z.infer<typeof reviewAppealRequestSchema>;
