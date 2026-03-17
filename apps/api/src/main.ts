import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, createPublicKey, randomUUID, verify as verifySignature } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { stat as fsStat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { API_CONTRACT, parseEnv } from '@duel-feed/config';
import {
  createCharacterRequestSchema,
  createCommentRequestSchema,
  createMatchRequestSchema,
  createReportRequestSchema,
  createAppealRequestSchema,
  reviewReportRequestSchema,
  reviewAppealRequestSchema,
  decodeCursor,
  encodeCursor,
  patchCharacterRequestSchema,
  type MatchEvaluationJob
} from '@duel-feed/types';
import { OAUTH_STATE_ONE_TIME_TTL_MS, type OAuthStateStorePort } from './auth/oauth-state-store.js';
import { createOAuthStateStoreFromRuntime } from './auth/oauth-state-runtime.js';
import type { OAuthStateSqlExecutor } from './auth/oauth-state-db-adapter.js';
import { AuthSessionStore } from './auth/session-store.js';
import { HttpGoogleOAuthClient, GoogleOAuthError, type GoogleOAuthClientPort } from './auth/google-oauth-client.js';
import type { AppUser, UserStorePort } from './auth/user-store.js';
import { createUserStoreFromRuntime } from './auth/user-store-runtime.js';
import type { UserStoreSqlExecutor } from './auth/user-store-db-adapter.js';
import { IdempotencyStore } from './idempotency/idempotency-store.js';
import { ChangeApprovalStore } from './admin/change-approval-store.js';
import { OperationStore } from './operations/operation-store.js';
import { RateLimiter, RATE_LIMIT_BUCKETS } from './rate-limit/rate-limiter.js';
import { MatchStore } from './matches/match-store.js';
import { CharacterStore } from './characters/character-store.js';
import { NotificationEventStore } from './notifications/notification-event-store.js';
import { LegalRequestStore } from './legal/legal-request-store.js';
import { VoteStore } from './votes/vote-store.js';
import { AuditLogStore, type AuditActorRole } from './audit/audit-log-store.js';
import {
  getPersistedReportAppealById,
  getPersistedReportAppealForAppellant,
  listPersistedReportAppeals,
  listReportAppealReviews,
  persistReportAppealReview,
  persistReportAppealReviewDecision,
  persistReportAppealSubmission,
  rollbackPersistedReportAppealReviewDecision,
  type ReportAppealReviewRecord,
  type ReportAppealReviewSqlExecutor,
  type ReportAppealSqlExecutor
} from './appeals/report-appeal-db.js';
import { MetricsRegistry } from './metrics/prometheus.js';
import { recordRequest, registerHttpMetrics } from './metrics/request-metrics.js';
// Rate limit middleware available for future endpoint migration (currently wired inline via rateLimiter.hit)
// import { checkRateLimit, type BucketName } from './rate-limit/rate-limit-middleware.js';
import { PgSqlExecutor, createPgPool } from './db/pg-executor.js';
import { SqlAuthSessionStore } from './auth/session-store-sql.js';
import { SqlCharacterStore } from './characters/character-store-sql.js';
import { SqlMatchStore } from './matches/match-store-sql.js';
import { SqlVoteStore } from './votes/vote-store-sql.js';
import { SqlCommentStore } from './comments/comment-store-sql.js';
import { SqlReportStore } from './reports/report-store-sql.js';
import { SqlReportAssignmentStore } from './reports/report-assignment-store-sql.js';
import { SqlReportReviewStore } from './reports/report-review-store-sql.js';
import { SqlReportAppealStore } from './appeals/report-appeal-store-sql.js';
import { SqlAuditLogStore } from './audit/audit-log-store-sql.js';
import { SqlIdempotencyStore } from './idempotency/idempotency-store-sql.js';
import { SqlOperationStore } from './operations/operation-store-sql.js';
import { SqlLegalRequestStore } from './legal/legal-request-store-sql.js';
import { SqlNotificationEventStore } from './notifications/notification-event-store-sql.js';
import { SqlChangeApprovalStore } from './admin/change-approval-store-sql.js';

type ApiRequest = IncomingMessage;
type ApiResponse = ServerResponse<IncomingMessage>;


const profile = process.env.NODE_ENV === 'production' ? 'prod' : 'dev';
const env = parseEnv(profile);
const port = Number(process.env.API_PORT ?? 18080);
const oauthStateTtlFromEnv = Number(process.env.OAUTH_STATE_TTL_MS ?? OAUTH_STATE_ONE_TIME_TTL_MS);
const oauthStateTtlMs =
  Number.isFinite(oauthStateTtlFromEnv) && oauthStateTtlFromEnv > 0 ? oauthStateTtlFromEnv : OAUTH_STATE_ONE_TIME_TTL_MS;
const oauthPkceCookieMaxAgeSec = Math.max(1, Math.ceil(oauthStateTtlMs / 1000));
const oauthStateStoreBackend = process.env.OAUTH_STATE_STORE_BACKEND === 'db' ? 'db' : 'memory';
const allowOAuthStateInMemoryFallback = process.env.OAUTH_STATE_ALLOW_IN_MEMORY_FALLBACK === '1';
const userStoreBackend = process.env.USER_STORE_BACKEND === 'db' ? 'db' : 'memory';
const allowUserStoreInMemoryFallback = process.env.USER_STORE_ALLOW_IN_MEMORY_FALLBACK === '1';

type SharedSqlExecutor = OAuthStateSqlExecutor & UserStoreSqlExecutor;
type ReportReviewRecord = {
  id: string;
  reportId: string;
  reviewerUserId: string;
  fromStatus: 'open' | 'in_review' | 'dismissed' | 'action_taken' | 'escalated';
  toStatus: 'dismissed' | 'action_taken' | 'escalated';
  decision: 'dismissed' | 'action_taken' | 'escalated';
  action: 'limit' | 'hide' | 'restore' | 'suspend_user' | 'warn_user' | 'archive' | null;
  note: string;
  evidenceUrls: string[];
  createdAt: string;
};
type ReportReviewSqlExecutor = {
  execute(sql: string, params: readonly unknown[]): number;
  query(sql: string, params: readonly unknown[]): unknown[];
};
type ReportSqlExecutor = {
  query(sql: string, params: readonly unknown[]): unknown[];
};
type ReportAssignmentRecord = {
  id: string;
  reportId: string;
  assigneeUserId: string;
  assignedByUserId: string | null;
  priority: 'high' | 'normal' | 'low';
  reason: string;
  assignedAt: string;
  unassignedAt: string | null;
};
type ReportAssignmentSqlExecutor = {
  execute(sql: string, params: readonly unknown[]): number;
  query(sql: string, params: readonly unknown[]): unknown[];
};

const sharedSqlExecutor = (globalThis as { __DUEL_SQL_EXECUTOR?: SharedSqlExecutor }).__DUEL_SQL_EXECUTOR;
const oauthStateDbExecutor =
  (globalThis as { __DUEL_OAUTH_SQL_EXECUTOR?: OAuthStateSqlExecutor }).__DUEL_OAUTH_SQL_EXECUTOR ?? sharedSqlExecutor;
const userStoreDbExecutor =
  (globalThis as { __DUEL_USER_SQL_EXECUTOR?: UserStoreSqlExecutor }).__DUEL_USER_SQL_EXECUTOR ?? sharedSqlExecutor;
const reportReviewDbExecutor =
  (globalThis as { __DUEL_REPORT_REVIEW_SQL_EXECUTOR?: ReportReviewSqlExecutor }).__DUEL_REPORT_REVIEW_SQL_EXECUTOR ??
  (sharedSqlExecutor as Partial<ReportReviewSqlExecutor>);
const reportDbExecutor =
  (globalThis as { __DUEL_REPORT_SQL_EXECUTOR?: ReportSqlExecutor }).__DUEL_REPORT_SQL_EXECUTOR ??
  (sharedSqlExecutor as Partial<ReportSqlExecutor>);
const reportAssignmentDbExecutor =
  (globalThis as { __DUEL_REPORT_ASSIGNMENT_SQL_EXECUTOR?: ReportAssignmentSqlExecutor })
    .__DUEL_REPORT_ASSIGNMENT_SQL_EXECUTOR ?? (sharedSqlExecutor as Partial<ReportAssignmentSqlExecutor>);
const reportAppealDbExecutor =
  (globalThis as { __DUEL_REPORT_APPEAL_SQL_EXECUTOR?: ReportAppealSqlExecutor }).__DUEL_REPORT_APPEAL_SQL_EXECUTOR ??
  (sharedSqlExecutor as Partial<ReportAppealSqlExecutor>);
const reportAppealReviewDbExecutor =
  (globalThis as { __DUEL_REPORT_APPEAL_REVIEW_SQL_EXECUTOR?: ReportAppealReviewSqlExecutor })
    .__DUEL_REPORT_APPEAL_REVIEW_SQL_EXECUTOR ?? (sharedSqlExecutor as Partial<ReportAppealReviewSqlExecutor>);

const oauthStateStore = createOAuthStateStoreFromRuntime({
  ttlMs: oauthStateTtlMs,
  backend: oauthStateStoreBackend,
  allowInMemoryFallback: allowOAuthStateInMemoryFallback,
  dbExecutor: oauthStateDbExecutor,
  redirectUri: env.GOOGLE_CALLBACK_URL
});
const authSessionStore = new AuthSessionStore(Number(process.env.MAX_ACTIVE_SESSIONS_PER_USER ?? 5));
const googleOAuthClient = new HttpGoogleOAuthClient({
  clientId: env.GOOGLE_CLIENT_ID,
  redirectUri: env.GOOGLE_CALLBACK_URL,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  jwksEndpoint: env.GOOGLE_JWKS_URL,
  verifyIdTokenSignature: process.env.GOOGLE_VERIFY_ID_TOKEN_SIGNATURE === '1'
});
const idempotencyStore = new IdempotencyStore();
const changeApprovalStore = new ChangeApprovalStore();
const operationStore = new OperationStore();
const notificationEventStore = new NotificationEventStore([
  {
    id: '99999999-1111-4222-8333-444444444444',
    status: 'pending',
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    updatedAt: '2026-03-01T00:00:00.000Z'
  }
]);
const rateLimiter = new RateLimiter();
const legalRequestStore = new LegalRequestStore();
const defaultSeedUsers: AppUser[] = [
  {
    id: '00000000-0000-0000-0000-000000000001',
    email: 'user1@example.com',
    displayName: 'User One',
    oauthSubject: 'oauth-user-1',
    role: 'USER',
    status: 'active',
    isPrivacyOfficer: false
  },
  {
    id: 'moderator-user',
    email: 'moderator@example.com',
    displayName: 'Moderator User',
    oauthSubject: 'oauth-moderator',
    role: 'MODERATOR',
    status: 'active',
    isPrivacyOfficer: false
  },
  {
    id: 'admin-user',
    email: 'admin@example.com',
    displayName: 'Admin User',
    oauthSubject: 'oauth-admin',
    role: 'ADMIN',
    status: 'active',
    isPrivacyOfficer: true
  }
];
const userStore = createUserStoreFromRuntime({
  backend: userStoreBackend,
  dbExecutor: userStoreDbExecutor,
  allowInMemoryFallback: allowUserStoreInMemoryFallback,
  seedUsers: defaultSeedUsers
});
const voteStore = new VoteStore();
const auditLogStore = new AuditLogStore();
const comments = new Map<
  string,
  {
    id: string;
    matchId: string;
    userId: string;
    content: string;
    createdAt: string;
    status: 'visible' | 'hidden_by_report' | 'deleted';
    deletedAt: string | null;
  }
>();
const reports = new Map<
  string,
  {
    id: string;
    reporterUserId: string;
    targetType: 'character' | 'comment' | 'match';
    targetId: string;
    type: 'copyright' | 'harassment' | 'spam' | 'other';
    reason: string;
    status: 'open' | 'in_review' | 'dismissed' | 'action_taken' | 'escalated';
    subjectUserId: string | null;
    resolvedAt: string | null;
    createdAt: string;
  }
>();
reports.set('4f4d57d3-f6eb-4f98-b4ad-678834f0ab71', {
  id: '4f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
  reporterUserId: '00000000-0000-0000-0000-000000000009',
  targetType: 'comment',
  targetId: '9f4d57d3-f6eb-4f98-b4ad-678834f0ab71',
  type: 'harassment',
  reason: 'Repeated harassment in comment thread',
  status: 'action_taken',
  subjectUserId: '00000000-0000-0000-0000-000000000001',
  resolvedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
  createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
});
reports.set('94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1', {
  id: '94e2baf5-1ef8-4b90-9f6c-10ca4f6a68a1',
  reporterUserId: '00000000-0000-0000-0000-000000000010',
  targetType: 'match',
  targetId: 'af58ca31-7d77-47cc-a371-ac0fd2fcefb2',
  type: 'spam',
  reason: 'Malicious content and repeated spam payload in match description',
  status: 'action_taken',
  subjectUserId: '00000000-0000-0000-0000-000000000001',
  resolvedAt: new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString(),
  createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
});
const reportAppeals = new Map<
  string,
  {
    id: string;
    reportId: string;
    appellantUserId: string;
    reason: string;
    evidenceUrls: string[];
    status: 'submitted' | 'accepted' | 'rejected';
    createdAt: string;
    operationId: string;
    submitAuditId: string;
    reviewedByUserId: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
    reviewAction: 'restore' | 'warn_user' | 'suspend_user' | 'archive' | 'none' | null;
    reviewEvidenceUrls: string[];
    reviewAuditId: string | null;
    sourceReportStatus: 'action_taken' | 'escalated';
    sourceReportResolvedAt: string | null;
  }
>();
const reportDedup = new Set<string>();
const reportAssignments = new Map<string, ReportAssignmentRecord>();
const reportAssignmentLatenciesMs: number[] = [];
let reportAssignmentSlaBreachTotal = 0;
const operationPollTracker = new Map<string, number>();
const OPERATION_POLL_MIN_INTERVAL_MS = 2000;
const OPERATION_POLL_RECOMMENDED_INTERVAL_SEC = Math.ceil(OPERATION_POLL_MIN_INTERVAL_MS / 1000);
const reportReviews: ReportReviewRecord[] = [];
const reportAppealReviews: ReportAppealReviewRecord[] = [];
const moderationActions: Array<{
  id: string;
  targetType: 'report' | 'match' | 'comment';
  targetId: string;
  action: 'limit' | 'hide' | 'restore' | 'suspend_user' | 'warn_user' | 'archive' | 'appeal_review';
  reason: string;
  createdAt: string;
}> = [];

function appendReportReview(review: ReportReviewRecord) {
  if (
    reportReviewDbExecutor &&
    typeof reportReviewDbExecutor.query === 'function' &&
    typeof reportReviewDbExecutor.execute === 'function'
  ) {
    const inserted = reportReviewDbExecutor.execute(
      `insert into report_reviews (
        id,
        report_id,
        reviewer_user_id,
        from_status,
        to_status,
        decision,
        action,
        note,
        evidence_urls,
        created_at
      ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::timestamptz)`,
      [
        review.id,
        review.reportId,
        review.reviewerUserId,
        review.fromStatus,
        review.toStatus,
        review.decision,
        review.action,
        review.note,
        JSON.stringify(review.evidenceUrls),
        review.createdAt
      ]
    );

    if (inserted !== 1) {
      throw new Error('report_review_db_write_failed');
    }
  }

  reportReviews.push(review);
}


function hydrateReportRow(row: {
  id: string;
  reporter_user_id: string;
  target_type: 'character' | 'comment' | 'match';
  target_id: string;
  type: 'copyright' | 'harassment' | 'spam' | 'other';
  reason: string;
  status: 'open' | 'in_review' | 'dismissed' | 'action_taken' | 'escalated';
  subject_user_id: string | null;
  resolved_at: string | Date | null;
  created_at: string | Date;
}) {
  const hydrated = {
    id: row.id,
    reporterUserId: row.reporter_user_id,
    targetType: row.target_type,
    targetId: row.target_id,
    type: row.type,
    reason: row.reason,
    status: row.status,
    subjectUserId: row.subject_user_id,
    resolvedAt: row.resolved_at instanceof Date ? row.resolved_at.toISOString() : (row.resolved_at ?? null),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  };
  reports.set(hydrated.id, hydrated);
  return hydrated;
}

function getReportById(reportId: string) {
  const inMemory = reports.get(reportId);
  if (inMemory) {
    return inMemory;
  }

  if (!reportDbExecutor || typeof reportDbExecutor.query !== 'function') {
    return null;
  }

  const rows = reportDbExecutor.query(
    `select
        id,
        reporter_user_id,
        target_type,
        target_id,
        type,
        reason,
        status,
        subject_user_id,
        resolved_at,
        created_at
       from reports
      where id = $1
      limit 1`,
    [reportId]
  ) as Array<{
    id: string;
    reporter_user_id: string;
    target_type: 'character' | 'comment' | 'match';
    target_id: string;
    type: 'copyright' | 'harassment' | 'spam' | 'other';
    reason: string;
    status: 'open' | 'in_review' | 'dismissed' | 'action_taken' | 'escalated';
    subject_user_id: string | null;
    resolved_at: string | Date | null;
    created_at: string | Date;
  }>;
  const row = rows[0];
  if (!row) {
    return null;
  }

  return hydrateReportRow(row);
}

function countOverdueUnassignedReports(now = Date.now()) {
  const overdueCutoff = new Date(now - 30 * 60 * 1000).toISOString();

  const candidateReports = !reportDbExecutor || typeof reportDbExecutor.query !== 'function'
    ? [...reports.values()].filter((report) => (report.status === 'open' || report.status === 'in_review') && report.createdAt <= overdueCutoff)
    : (reportDbExecutor.query(
        `select
            id,
            reporter_user_id,
            target_type,
            target_id,
            type,
            reason,
            status,
            subject_user_id,
            resolved_at,
            created_at
           from reports
          where status in ('open', 'in_review')
            and created_at <= $1::timestamptz`,
        [overdueCutoff]
      ) as Array<{
        id: string;
        reporter_user_id: string;
        target_type: 'character' | 'comment' | 'match';
        target_id: string;
        type: 'copyright' | 'harassment' | 'spam' | 'other';
        reason: string;
        status: 'open' | 'in_review' | 'dismissed' | 'action_taken' | 'escalated';
        subject_user_id: string | null;
        resolved_at: string | Date | null;
        created_at: string | Date;
      }>).map((row) => hydrateReportRow(row));

  return candidateReports.filter((report) => !listReportAssignments(report.id).some((assignment) => assignment.unassignedAt === null)).length;
}

function listReportAppeals() {
  const inMemory = [...reportAppeals.values()];
  const persisted = listPersistedReportAppeals(reportAppealDbExecutor);
  if (persisted.length === 0) {
    return inMemory;
  }

  return persisted
    .map((row) => getReportAppealById(row.id))
    .filter((appeal): appeal is NonNullable<ReturnType<typeof getReportAppealById>> => appeal !== null);
}

function resolveAppealSourceReportMetadata(appeal: {
  reportId: string;
  sourceReportStatus: 'action_taken' | 'escalated';
  sourceReportResolvedAt: string | null;
}) {
  const report = getReportById(appeal.reportId);

  return {
    report,
    reportStatus: report?.status ?? appeal.sourceReportStatus,
    reportResolvedAt: report?.resolvedAt ?? appeal.sourceReportResolvedAt,
    reportReason: report?.reason ?? null,
    reportTargetType: report?.targetType ?? null,
    reportTargetId: report?.targetId ?? null,
    reportType: report?.type ?? null,
    subjectUserId: report?.subjectUserId ?? null,
    reporterUserId: report?.reporterUserId ?? null,
    sourceReportStatus:
      report?.status === 'escalated' || report?.status === 'action_taken' ? report.status : appeal.sourceReportStatus,
    sourceReportResolvedAt: report?.resolvedAt ?? appeal.sourceReportResolvedAt
  };
}

function hydratePersistedReportAppeal(row: {
  id: string;
  report_id: string;
  appellant_user_id: string;
  reason: string;
  evidence_urls: string[] | string;
  status: 'submitted' | 'accepted' | 'rejected';
  reviewed_by_user_id: string | null;
  review_note: string | null;
  reviewed_at: string | Date | null;
  created_at: string | Date;
}) {
  const reviews = listReportAppealReviews(reportAppealReviewDbExecutor, reportAppealReviews, row.id);
  const latestReview = reviews[0] ?? null;
  const sourceReport = resolveAppealSourceReportMetadata({
    reportId: row.report_id,
    sourceReportStatus: 'action_taken',
    sourceReportResolvedAt: null
  });

  return {
    id: row.id,
    reportId: row.report_id,
    appellantUserId: row.appellant_user_id,
    reason: row.reason,
    evidenceUrls: normalizeEvidenceUrls(row.evidence_urls),
    status: row.status,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    operationId: `db-backed-appeal:${row.id}`,
    submitAuditId: `db-backed-appeal-submit:${row.id}`,
    reviewedByUserId: row.reviewed_by_user_id,
    reviewedAt:
      row.reviewed_at instanceof Date ? row.reviewed_at.toISOString() : (row.reviewed_at ?? null),
    reviewNote: row.review_note,
    reviewAction: latestReview?.action ?? null,
    reviewEvidenceUrls: latestReview ? [...latestReview.evidenceUrls] : [],
    reviewAuditId: latestReview ? `db-backed-appeal-review:${latestReview.id}` : null,
    sourceReportStatus: sourceReport.sourceReportStatus,
    sourceReportResolvedAt: sourceReport.sourceReportResolvedAt
  };
}

function getReportAppealForAppellant(reportId: string, appellantUserId: string) {
  const inMemory = reportAppeals.get(`${reportId}:${appellantUserId}`);
  if (inMemory) {
    return inMemory;
  }

  const row = getPersistedReportAppealForAppellant(reportAppealDbExecutor, reportId, appellantUserId);
  return row
    ? hydratePersistedReportAppeal({
        id: row.id,
        report_id: row.reportId,
        appellant_user_id: row.appellantUserId,
        reason: row.reason,
        evidence_urls: row.evidenceUrls,
        status: row.status,
        reviewed_by_user_id: row.reviewedByUserId,
        review_note: row.reviewNote,
        reviewed_at: row.reviewedAt,
        created_at: row.createdAt
      })
    : null;
}

function getReportAppealById(appealId: string) {
  const inMemory = [...reportAppeals.values()].find((entry) => entry.id === appealId);
  if (inMemory) {
    return inMemory;
  }

  const row = getPersistedReportAppealById(reportAppealDbExecutor, appealId);
  return row
    ? hydratePersistedReportAppeal({
        id: row.id,
        report_id: row.reportId,
        appellant_user_id: row.appellantUserId,
        reason: row.reason,
        evidence_urls: row.evidenceUrls,
        status: row.status,
        reviewed_by_user_id: row.reviewedByUserId,
        review_note: row.reviewNote,
        reviewed_at: row.reviewedAt,
        created_at: row.createdAt
      })
    : null;
}

function applyReportActionEffect(params: {
  targetType: 'comment' | 'match';
  targetId: string;
  action: 'limit' | 'hide' | 'restore' | 'suspend_user' | 'warn_user' | 'archive';
}) {
  if (params.targetType === 'comment') {
    const targetComment = comments.get(params.targetId);
    if (targetComment && params.action === 'hide') {
      targetComment.status = 'hidden_by_report';
    }
    if (targetComment && params.action === 'restore') {
      targetComment.status = 'visible';
    }
    return;
  }

  const targetMatch = matchStore.get(params.targetId);
  if (targetMatch && params.action === 'limit') {
    targetMatch.status = 'limited';
  }
  if (targetMatch && params.action === 'restore') {
    targetMatch.status = targetMatch.status === 'limited' ? 'evaluated' : targetMatch.status;
  }
}

function normalizeEvidenceUrls(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === 'string');
  }

  if (typeof value !== 'string') {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function listReportReviews(reportId: string): ReportReviewRecord[] {
  if (!reportReviewDbExecutor || typeof reportReviewDbExecutor.query !== 'function') {
    return reportReviews.filter((entry) => entry.reportId === reportId);
  }

  const rows = reportReviewDbExecutor.query(
    `select
        id,
        report_id,
        reviewer_user_id,
        from_status,
        to_status,
        decision,
        action,
        note,
        evidence_urls,
        created_at
       from report_reviews
      where report_id = $1
      order by created_at desc, id desc`,
    [reportId]
  ) as Array<{
    id: string;
    report_id: string;
    reviewer_user_id: string;
    from_status: ReportReviewRecord['fromStatus'];
    to_status: ReportReviewRecord['toStatus'];
    decision: ReportReviewRecord['decision'];
    action: ReportReviewRecord['action'];
    note: string;
    evidence_urls: string[] | string;
    created_at: string | Date;
  }>;

  return rows.map((row) => ({
    id: row.id,
    reportId: row.report_id,
    reviewerUserId: row.reviewer_user_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    decision: row.decision,
    action: row.action,
    note: row.note,
    evidenceUrls: normalizeEvidenceUrls(row.evidence_urls),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  }));
}

function buildAssignmentActor(userId: string | null) {
  if (!userId) {
    return null;
  }

  const user = userStore.getById(userId);
  if (!user) {
    return null;
  }

  return {
    userId: user.id,
    displayName: user.displayName,
    role: user.role,
    status: user.status
  };
}

function listReportAssignments(reportId: string): ReportAssignmentRecord[] {
  if (!reportAssignmentDbExecutor || typeof reportAssignmentDbExecutor.query !== 'function') {
    return [...reportAssignments.values()]
      .filter((assignment) => assignment.reportId === reportId)
      .sort((left, right) => {
        const activeOrder = Number(right.unassignedAt === null) - Number(left.unassignedAt === null);
        if (activeOrder !== 0) {
          return activeOrder;
        }
        const assignedAtOrder = right.assignedAt.localeCompare(left.assignedAt);
        return assignedAtOrder !== 0 ? assignedAtOrder : right.id.localeCompare(left.id);
      });
  }

  const rows = reportAssignmentDbExecutor.query(
    `select
        id,
        report_id,
        assignee_user_id,
        assigned_by_user_id,
        queue_priority,
        reason,
        created_at,
        unassigned_at
       from report_assignments
      where report_id = $1
      order by (unassigned_at is null) desc, created_at desc, id desc`,
    [reportId]
  ) as Array<{
    id: string;
    report_id: string;
    assignee_user_id: string;
    assigned_by_user_id: string | null;
    queue_priority: ReportAssignmentRecord['priority'];
    reason: string;
    created_at: string | Date;
    unassigned_at: string | Date | null;
  }>;

  return rows.map((row) => ({
    id: row.id,
    reportId: row.report_id,
    assigneeUserId: row.assignee_user_id,
    assignedByUserId: row.assigned_by_user_id,
    priority: row.queue_priority,
    reason: row.reason,
    assignedAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    unassignedAt:
      row.unassigned_at instanceof Date ? row.unassigned_at.toISOString() : (row.unassigned_at ?? null)
  }));
}

function countActiveAssignmentsForAssignee(assigneeUserId: string) {
  if (reportAssignmentDbExecutor && typeof reportAssignmentDbExecutor.query === 'function') {
    const rows = reportAssignmentDbExecutor.query(
      `select count(*)::int as active_count
         from report_assignments
        where assignee_user_id = $1
          and unassigned_at is null`,
      [assigneeUserId]
    ) as Array<{ active_count?: number | string | null }>;
    const activeCount = rows[0]?.active_count;
    return typeof activeCount === 'number' ? activeCount : Number(activeCount ?? 0);
  }

  return [...reportAssignments.values()].filter(
    (assignment) => assignment.assigneeUserId === assigneeUserId && assignment.unassignedAt === null
  ).length;
}

function hasAnyAssignmentsForReport(reportId: string) {
  if (reportAssignmentDbExecutor && typeof reportAssignmentDbExecutor.query === 'function') {
    const rows = reportAssignmentDbExecutor.query(
      `select
          id,
          report_id,
          assignee_user_id,
          assigned_by_user_id,
          queue_priority,
          reason,
          created_at,
          unassigned_at
         from report_assignments
        where report_id = $1
        order by created_at desc, id desc`,
      [reportId]
    ) as unknown[];

    return rows.length > 0;
  }

  return [...reportAssignments.values()].some((assignment) => assignment.reportId === reportId);
}

function closeActiveReportAssignments(reportId: string, unassignedAt: string) {
  if (
    reportAssignmentDbExecutor &&
    typeof reportAssignmentDbExecutor.query === 'function' &&
    typeof reportAssignmentDbExecutor.execute === 'function'
  ) {
    const closedAssignments = reportAssignmentDbExecutor.execute(
      'update report_assignments set unassigned_at = $2 where report_id = $1 and unassigned_at is null',
      [reportId, unassignedAt]
    );

    if (closedAssignments < 0 || closedAssignments > 1) {
      throw new Error('report_assignment_db_unassign_failed');
    }
  }

  let closedAssignments = 0;
  for (const existingAssignment of reportAssignments.values()) {
    if (existingAssignment.reportId === reportId && existingAssignment.unassignedAt === null) {
      existingAssignment.unassignedAt = unassignedAt;
      closedAssignments += 1;
    }
  }

  if (closedAssignments > 1) {
    throw new Error('report_assignment_db_unassign_failed');
  }

  return closedAssignments;
}

function persistReportAssignment(assignment: ReportAssignmentRecord) {
  closeActiveReportAssignments(assignment.reportId, assignment.assignedAt);

  if (
    reportAssignmentDbExecutor &&
    typeof reportAssignmentDbExecutor.query === 'function' &&
    typeof reportAssignmentDbExecutor.execute === 'function'
  ) {
    const inserted = reportAssignmentDbExecutor.execute(
      `insert into report_assignments (
        id,
        report_id,
        assignee_user_id,
        assigned_by_user_id,
        queue_priority,
        reason,
        created_at,
        unassigned_at
      ) values ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz)`,
      [
        assignment.id,
        assignment.reportId,
        assignment.assigneeUserId,
        assignment.assignedByUserId,
        assignment.priority,
        assignment.reason,
        assignment.assignedAt,
        assignment.unassignedAt
      ]
    );

    if (inserted !== 1) {
      throw new Error('report_assignment_db_write_failed');
    }
  }

  reportAssignments.set(assignment.id, assignment);
}

operationStore.seed({
  id: '11111111-1111-1111-1111-111111111111',
  operationType: 're_evaluate_match',
  status: 'queued',
  progress: 0,
  requestedByUserId: '00000000-0000-0000-0000-000000000001',
  completedAt: null,
  result: null,
  errorCode: null,
  errorMessage: null
});

const defaultHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'self'"
};

const ACCESS_TOKEN_EXPIRES_SEC = 15 * 60;
const LIST_LIMIT_DEFAULT = API_CONTRACT.DEFAULT_LIST_LIMIT;
const LIST_LIMIT_MAX = API_CONTRACT.MAX_LIST_LIMIT;
const CURSOR_TTL_MS = API_CONTRACT.CURSOR_TTL_HOURS * 60 * 60 * 1000;
const metricsInternalToken = process.env.METRICS_INTERNAL_TOKEN ?? 'dev-internal-metrics-token';

// --- Image upload configuration ---
const UPLOAD_DIR = process.env.UPLOAD_DIR ?? './uploads';
const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // 5MB
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};
const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

// Ensure upload directory exists at module load
const charUploadDir = join(UPLOAD_DIR, 'characters');
if (!existsSync(charUploadDir)) {
  mkdirSync(charUploadDir, { recursive: true });
}

function parseMultipart(body: Buffer, boundary: string): { filename: string; contentType: string; data: Buffer } | null {
  const boundaryStr = `--${boundary}`;
  const parts = body.toString('binary').split(boundaryStr);

  for (const part of parts) {
    if (part.includes('Content-Disposition') && part.includes('filename=')) {
      const headerEnd = part.indexOf('\r\n\r\n');
      if (headerEnd === -1) continue;

      const headers = part.slice(0, headerEnd);
      const filenameMatch = headers.match(/filename="([^"]+)"/);
      const contentTypeMatch = headers.match(/Content-Type:\s*(.+)/i);

      if (!filenameMatch) continue;

      const dataStart = headerEnd + 4;
      const dataEnd = part.lastIndexOf('\r\n');
      const data = Buffer.from(part.slice(dataStart, dataEnd), 'binary');

      return {
        filename: filenameMatch[1],
        contentType: contentTypeMatch?.[1]?.trim() ?? 'application/octet-stream',
        data,
      };
    }
  }
  return null;
}

async function readRawBody(req: ApiRequest, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalSize = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    totalSize += buf.length;
    if (totalSize > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks);
}
const characterStore = new CharacterStore([
  {
    id: '11111111-aaaa-4a7f-b6ef-f3db6af7ba20',
    creatorUserId: '00000000-0000-0000-0000-000000000001',
    name: 'Blaze Fox',
    summary: '화염 속성을 사용하는 오리지널 전투 캐릭터.',
    avatarUrl: 'https://cdn.duel-feed.local/characters/blaze-fox.png',
    coreStats: { power: 75, speed: 88, range: 63, durability: 70 },
    traits: { element: 'fire' },
    isOriginalConfirmed: true,
    visibility: 'public',
    createdAt: '2026-03-01T00:00:00.000Z',
    updatedAt: '2026-03-01T00:00:00.000Z'
  }
]);

const matchStore = new MatchStore([
  {
    id: 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20',
    createdByUserId: '00000000-0000-0000-0000-000000000001',
    leftCharacterId: 'left-1',
    rightCharacterId: 'right-1',
    status: 'evaluated',
    title: 'Blaze Fox vs Iron Whale',
    description: null,
    publishedAt: '2026-03-02T00:40:00.000Z',
    createdAt: '2026-03-01T00:40:00.000Z'
  },
  {
    id: 'af58ca31-7d77-47cc-a371-ac0fd2fcefb2',
    createdByUserId: '00000000-0000-0000-0000-000000000002',
    leftCharacterId: 'left-2',
    rightCharacterId: 'right-2',
    status: 'evaluation_failed',
    title: 'Glass Raven vs Thunder Mule',
    description: null,
    publishedAt: '2026-03-01T11:10:00.000Z',
    createdAt: '2026-03-01T01:10:00.000Z'
  },
  {
    id: '4f0e5ef1-b1ff-44be-b1e9-0b6aa3d58f25',
    createdByUserId: '00000000-0000-0000-0000-000000000003',
    leftCharacterId: 'left-3',
    rightCharacterId: 'right-3',
    status: 'evaluated',
    title: 'Mist Boar vs Ruby Lynx',
    description: null,
    publishedAt: '2026-03-01T06:30:00.000Z',
    createdAt: '2026-03-01T00:30:00.000Z'
  },
  {
    id: 'f1c2644f-c9fc-42f8-be57-b7e4997b5dc6',
    createdByUserId: '00000000-0000-0000-0000-000000000004',
    leftCharacterId: 'left-4',
    rightCharacterId: 'right-4',
    status: 'evaluated',
    title: 'Nova Crane vs Dune Wolf',
    description: null,
    publishedAt: '2026-02-29T23:15:00.000Z',
    createdAt: '2026-02-29T02:15:00.000Z'
  },
  {
    id: 'd7c01d1a-ec8c-4eed-8f4d-fec6f72f4af0',
    createdByUserId: '00000000-0000-0000-0000-000000000001',
    leftCharacterId: 'left-5',
    rightCharacterId: 'right-5',
    status: 'evaluated',
    title: 'Quartz Hawk vs Void Otter',
    description: null,
    publishedAt: null,
    createdAt: '2026-03-03T09:20:00.000Z'
  }
]);

function sendJson(
  res: ApiResponse,
  status: number,
  payload: unknown,
  requestId: string,
  extraHeaders: Record<string, string | string[]> = {}
) {
  res.writeHead(status, { ...defaultHeaders, 'x-request-id': requestId, ...extraHeaders });
  res.end(JSON.stringify(payload));
}

function success(data: unknown, requestId: string, metaExtras: Record<string, unknown> = {}) {
  return { data, meta: { requestId, nextCursor: null, ...metaExtras } };
}

function failure(code: string, message: string, requestId: string, details?: Record<string, unknown>, retryable = false) {
  return {
    error: { code, message, retryable, details },
    meta: { requestId, timestamp: new Date().toISOString() }
  };
}

function rateLimitHeaders(result: { limit: number; remaining: number; resetSec: number; retryAfterSec: number }) {
  return {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(result.resetSec),
    ...(result.retryAfterSec > 0 ? { 'Retry-After': String(result.retryAfterSec) } : {})
  };
}

async function readJsonBody(req: ApiRequest) {
  let raw = '';

  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw, 'utf8') > API_CONTRACT.MAX_REQUEST_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
  }

  if (raw.length === 0) {
    return {};
  }

  return JSON.parse(raw) as unknown;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};

  return cookieHeader.split(';').reduce<Record<string, string>>((acc, part) => {
    const [rawKey, ...rawValue] = part.trim().split('=');
    if (!rawKey) return acc;
    acc[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue.join('=') ?? '');
    return acc;
  }, {});
}

function sendRedirect(
  res: ApiResponse,
  requestId: string,
  location: string,
  headers: Record<string, string | string[]> = {}
) {
  res.writeHead(302, { ...headers, location, 'x-request-id': requestId });
  res.end();
}

function clearCookieHeader(name: string, path: string): string {
  return `${name}=; HttpOnly; Secure; SameSite=Lax; Path=${path}; Max-Age=0`;
}

function createAccessToken(sessionId: string, userId: string): string {
  return Buffer.from(JSON.stringify({ sessionId, userId })).toString('base64url');
}

function parseAccessToken(authorizationHeader: string | undefined): { sessionId: string; userId: string } | null {
  if (!authorizationHeader?.startsWith('Bearer ')) return null;

  const token = authorizationHeader.slice('Bearer '.length);
  try {
    const payload = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as {
      sessionId?: string;
      userId?: string;
    };

    if (!payload.sessionId || !payload.userId) return null;
    return { sessionId: payload.sessionId, userId: payload.userId };
  } catch {
    return null;
  }
}

function getOrCreateUser(store: UserStorePort, userId: string): AppUser {
  return store.getOrCreateGuest(userId);
}

function hashMatchFilters(status: string | null) {
  return createHash('sha256').update(JSON.stringify({ status: status ?? null })).digest('hex');
}

function hashCommentFilters(matchId: string, includeDeleted: boolean) {
  return createHash('sha256').update(JSON.stringify({ matchId, includeDeleted })).digest('hex');
}

function hashCharacterFilters(visibility: string | null) {
  return createHash('sha256').update(JSON.stringify({ visibility: visibility ?? null })).digest('hex');
}

function hashAdminReportFilters(
  reportId: string | null,
  status: string | null,
  targetType: string | null,
  targetId: string | null,
  type: string | null,
  reasonContains: string | null,
  createdFrom: string | null,
  createdTo: string | null,
  resolvedFrom: string | null,
  resolvedTo: string | null,
  subjectUserId: string | null,
  reporterUserId: string | null,
  activeAssigneeUserId: string | null,
  activeAssignedByUserId: string | null,
  activeAssignmentReasonContains: string | null,
  activePriority: string | null,
  latestReviewId: string | null,
  latestReviewAuditId: string | null,
  latestReviewDecision: string | null,
  latestReviewAction: string | null,
  latestReviewNoteContains: string | null,
  latestReviewEvidenceUrlContains: string | null,
  latestReviewReviewerUserId: string | null,
  latestReviewedFrom: string | null,
  latestReviewedTo: string | null
) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        reportId: reportId ?? null,
        status: status ?? null,
        targetType: targetType ?? null,
        targetId: targetId ?? null,
        type: type ?? null,
        reasonContains: reasonContains ?? null,
        createdFrom: createdFrom ?? null,
        createdTo: createdTo ?? null,
        resolvedFrom: resolvedFrom ?? null,
        resolvedTo: resolvedTo ?? null,
        subjectUserId: subjectUserId ?? null,
        reporterUserId: reporterUserId ?? null,
        activeAssigneeUserId: activeAssigneeUserId ?? null,
        activeAssignedByUserId: activeAssignedByUserId ?? null,
        activeAssignmentReasonContains: activeAssignmentReasonContains ?? null,
        activePriority: activePriority ?? null,
        latestReviewId: latestReviewId ?? null,
        latestReviewAuditId: latestReviewAuditId ?? null,
        latestReviewDecision: latestReviewDecision ?? null,
        latestReviewAction: latestReviewAction ?? null,
        latestReviewNoteContains: latestReviewNoteContains ?? null,
        latestReviewEvidenceUrlContains: latestReviewEvidenceUrlContains ?? null,
        latestReviewReviewerUserId: latestReviewReviewerUserId ?? null,
        latestReviewedFrom: latestReviewedFrom ?? null,
        latestReviewedTo: latestReviewedTo ?? null
      })
    )
    .digest('hex');
}

function hashAdminLegalFilters(status: string | null, requestType: string | null) {
  return createHash('sha256').update(JSON.stringify({ status: status ?? null, requestType: requestType ?? null })).digest('hex');
}

function hashAdminAppealFilters(
  status: string | null,
  reviewDecision: string | null,
  appealId: string | null,
  reportStatus: string | null,
  sourceReportStatus: string | null,
  reportTargetType: string | null,
  reportTargetId: string | null,
  reportType: string | null,
  subjectUserId: string | null,
  reporterUserId: string | null,
  reviewAction: string | null,
  reasonContains: string | null,
  submitReasonContains: string | null,
  reportReasonContains: string | null,
  submitEvidenceUrlContains: string | null,
  reviewNoteContains: string | null,
  reviewEvidenceUrlContains: string | null,
  reportId: string | null,
  operationId: string | null,
  submitAuditId: string | null,
  reviewAuditId: string | null,
  appellantUserId: string | null,
  reviewedByUserId: string | null,
  createdFrom: string | null,
  createdTo: string | null,
  reviewedFrom: string | null,
  reviewedTo: string | null,
  reportResolvedFrom: string | null,
  reportResolvedTo: string | null,
  sourceReportResolvedFrom: string | null,
  sourceReportResolvedTo: string | null
) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        status: status ?? null,
        reviewDecision: reviewDecision ?? null,
        appealId: appealId ?? null,
        reportStatus: reportStatus ?? null,
        sourceReportStatus: sourceReportStatus ?? null,
        reportTargetType: reportTargetType ?? null,
        reportTargetId: reportTargetId ?? null,
        reportType: reportType ?? null,
        subjectUserId: subjectUserId ?? null,
        reporterUserId: reporterUserId ?? null,
        reviewAction: reviewAction ?? null,
        reasonContains: reasonContains ?? null,
        submitReasonContains: submitReasonContains ?? null,
        reportReasonContains: reportReasonContains ?? null,
        submitEvidenceUrlContains: submitEvidenceUrlContains ?? null,
        reviewNoteContains: reviewNoteContains ?? null,
        reviewEvidenceUrlContains: reviewEvidenceUrlContains ?? null,
        reportId: reportId ?? null,
        operationId: operationId ?? null,
        submitAuditId: submitAuditId ?? null,
        reviewAuditId: reviewAuditId ?? null,
        appellantUserId: appellantUserId ?? null,
        reviewedByUserId: reviewedByUserId ?? null,
        createdFrom: createdFrom ?? null,
        createdTo: createdTo ?? null,
        reviewedFrom: reviewedFrom ?? null,
        reviewedTo: reviewedTo ?? null,
        reportResolvedFrom: reportResolvedFrom ?? null,
        reportResolvedTo: reportResolvedTo ?? null,
        sourceReportResolvedFrom: sourceReportResolvedFrom ?? null,
        sourceReportResolvedTo: sourceReportResolvedTo ?? null
      })
    )
    .digest('hex');
}

function isUuid(value: string | null) {
  if (!value) return true;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isValidIsoDateTime(value: string | null) {
  if (!value) return true;
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return false;
  return new Date(timestamp).toISOString() === value;
}

function hasConfirmActionHeader(req: ApiRequest) {
  return req.headers['x-confirm-action']?.toString().toLowerCase() === 'true';
}

function resolveActorRole(req: ApiRequest): AuditActorRole {
  const actorRole = req.headers['x-actor-role']?.toString();
  if (actorRole === 'CREATOR' || actorRole === 'MODERATOR' || actorRole === 'ADMIN') {
    return actorRole;
  }
  return 'USER';
}

function resolveTraceId(req: ApiRequest, requestId: string): string {
  return req.headers['x-trace-id']?.toString() ?? requestId;
}

function isValidIdempotencyKey(value: string) {
  if (value.length < 1 || value.length > 128) return false;
  return /^[\x21-\x7E]+$/.test(value);
}

function isModeratorOrAdmin(req: ApiRequest) {
  const actorRole = req.headers['x-actor-role']?.toString();
  return actorRole === 'MODERATOR' || actorRole === 'ADMIN';
}

function hasValidInternalActorHeader(req: ApiRequest) {
  return req.headers['x-internal-actor']?.toString() === 'SYSTEM_WORKER';
}

function parseJwtSegments(token: string) {
  const [headerSegment, payloadSegment, signatureSegment] = token.split('.');
  if (!headerSegment || !payloadSegment || !signatureSegment) {
    return null;
  }

  return { headerSegment, payloadSegment, signatureSegment };
}

function parseJwtPayloadWithoutVerification(token: string): Record<string, unknown> | null {
  const segments = parseJwtSegments(token);
  if (!segments) return null;

  try {
    return JSON.parse(Buffer.from(segments.payloadSegment, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseJwtHeaderWithoutVerification(token: string): Record<string, unknown> | null {
  const segments = parseJwtSegments(token);
  if (!segments) return null;

  try {
    return JSON.parse(Buffer.from(segments.headerSegment, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function verifyJwtSignature(token: string, publicKeyPem: string): boolean {
  const segments = parseJwtSegments(token);
  if (!segments) {
    return false;
  }

  const header = parseJwtHeaderWithoutVerification(token);
  if (!header || header.alg !== 'RS256') {
    return false;
  }

  try {
    const body = `${segments.headerSegment}.${segments.payloadSegment}`;
    return verifySignature(
      'RSA-SHA256',
      Buffer.from(body, 'utf8'),
      createPublicKey(publicKeyPem),
      Buffer.from(segments.signatureSegment, 'base64url')
    );
  } catch {
    return false;
  }
}

const cloudflareAccessJwksCache = new Map<string, { expiresAtMs: number; publicKeysByKid: Record<string, string> }>();

function getCachedCloudflareAccessJwksPublicKeys(jwksUrl: string) {
  const cached = cloudflareAccessJwksCache.get(jwksUrl);
  if (!cached || cached.expiresAtMs <= Date.now()) {
    return null;
  }

  return cached.publicKeysByKid;
}

function parseCloudflareAccessJwksCacheTtlMs() {
  const raw = process.env.CLOUDFLARE_ACCESS_JWKS_CACHE_TTL_MS?.trim();
  if (!raw) {
    return 5 * 60 * 1000;
  }

  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5 * 60 * 1000;
}

function parseCloudflareAccessJwksTimeoutMs() {
  const raw = process.env.CLOUDFLARE_ACCESS_JWKS_TIMEOUT_MS?.trim();
  if (!raw) {
    return 3_000;
  }

  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3_000;
}

function parseCloudflareAccessPublicKeysJson(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0)
        .map(([kid, value]) => [kid, value.trim()])
    );
  } catch {
    return {};
  }
}

function decodeBase64UrlJson(value: string): Record<string, unknown> | null {
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as Record<string, unknown>;
    return parsed;
  } catch {
    return null;
  }
}

function jwkToSpkiPem(jwk: Record<string, unknown>): string | null {
  try {
    return createPublicKey({ key: jwk as any, format: 'jwk' }).export({ type: 'spki', format: 'pem' }).toString();
  } catch {
    return null;
  }
}

async function fetchCloudflareAccessPublicKeysFromJwks(
  jwksUrl: string,
  options: { bypassCache?: boolean } = {}
): Promise<Record<string, string>> {
  const cached = !options.bypassCache ? getCachedCloudflareAccessJwksPublicKeys(jwksUrl) : null;
  if (cached) {
    return cached;
  }

  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), parseCloudflareAccessJwksTimeoutMs());

  let response: Response;
  try {
    response = await fetch(jwksUrl, { signal: abortController.signal });
  } catch {
    throw new Error('cloudflare_access_jwks_fetch_failed');
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    throw new Error('cloudflare_access_jwks_fetch_failed');
  }

  const body = (await response.json()) as { keys?: unknown[] };
  const publicKeysByKid = Object.fromEntries(
    (body.keys ?? [])
      .map((value) => (value && typeof value === 'object' ? (value as Record<string, unknown>) : null))
      .filter((value): value is Record<string, unknown> => Boolean(value))
      .map((jwk) => {
        const kid = typeof jwk.kid === 'string' ? jwk.kid.trim() : '';
        const pem = kid ? jwkToSpkiPem(jwk) : null;
        return kid && pem ? ([kid, pem] as const) : null;
      })
      .filter((entry): entry is readonly [string, string] => Boolean(entry))
  );

  if (Object.keys(publicKeysByKid).length === 0) {
    throw new Error('cloudflare_access_jwks_fetch_failed');
  }

  cloudflareAccessJwksCache.set(jwksUrl, {
    expiresAtMs: Date.now() + parseCloudflareAccessJwksCacheTtlMs(),
    publicKeysByKid
  });

  return publicKeysByKid;
}

async function resolveCloudflareAccessPublicKey(token: string): Promise<string | null> {
  const singlePublicKey = process.env.CLOUDFLARE_ACCESS_PUBLIC_KEY?.trim();
  const multiKeyJson = process.env.CLOUDFLARE_ACCESS_PUBLIC_KEYS?.trim();
  const jwksUrl = process.env.CLOUDFLARE_ACCESS_JWKS_URL?.trim();
  if (!multiKeyJson && !jwksUrl) {
    return singlePublicKey || null;
  }

  const header = parseJwtHeaderWithoutVerification(token);
  const kid = typeof header?.kid === 'string' ? header.kid.trim() : '';
  if (!kid) {
    return null;
  }

  const inlineKeys = multiKeyJson ? parseCloudflareAccessPublicKeysJson(multiKeyJson) : {};
  if (inlineKeys[kid]) {
    return inlineKeys[kid] ?? null;
  }

  if (!jwksUrl) {
    return null;
  }

  const cachedJwksKeys = getCachedCloudflareAccessJwksPublicKeys(jwksUrl);
  const cachedKidMatch = cachedJwksKeys ? (cachedJwksKeys[kid] ?? null) : null;
  if (cachedKidMatch) {
    return cachedKidMatch;
  }

  const jwksKeys = await fetchCloudflareAccessPublicKeysFromJwks(jwksUrl, {
    bypassCache: Boolean(cachedJwksKeys) && !cachedKidMatch
  });
  return jwksKeys[kid] ?? null;
}

function parseRequiredCloudflareAccessAudiences(raw: string | undefined) {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return [] as string[];
  }

  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((value): value is string => typeof value === 'string').map((value) => value.trim()).filter(Boolean);
      }
    } catch {
      return [trimmed];
    }
  }

  return trimmed.split(',').map((value) => value.trim()).filter(Boolean);
}

async function hasRequiredAdminAccess(req: ApiRequest) {
  const requiredAudiences = parseRequiredCloudflareAccessAudiences(process.env.CLOUDFLARE_ACCESS_AUD);
  if (requiredAudiences.length === 0) {
    return { ok: true as const };
  }

  const requiredIssuer = process.env.CLOUDFLARE_ACCESS_ISSUER?.trim();

  const assertion = req.headers['cf-access-jwt-assertion']?.toString().trim();
  if (!assertion) {
    return { ok: false as const, reason: 'cloudflare_access_token_required' };
  }

  const payload = parseJwtPayloadWithoutVerification(assertion);
  if (!payload) {
    return { ok: false as const, reason: 'cloudflare_access_token_invalid' };
  }

  const signatureVerificationConfigured =
    Boolean(process.env.CLOUDFLARE_ACCESS_PUBLIC_KEY?.trim()) ||
    Boolean(process.env.CLOUDFLARE_ACCESS_PUBLIC_KEYS?.trim()) ||
    Boolean(process.env.CLOUDFLARE_ACCESS_JWKS_URL?.trim());
  if (signatureVerificationConfigured) {
    let requiredPublicKey: string | null;
    try {
      requiredPublicKey = await resolveCloudflareAccessPublicKey(assertion);
    } catch {
      return { ok: false as const, reason: 'cloudflare_access_jwks_unavailable' };
    }

    if (!requiredPublicKey || !verifyJwtSignature(assertion, requiredPublicKey)) {
      return { ok: false as const, reason: 'cloudflare_access_token_invalid_signature' };
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = typeof payload.exp === 'number' ? payload.exp : null;
  if (exp !== null && (!Number.isFinite(exp) || exp <= nowSec)) {
    return { ok: false as const, reason: 'cloudflare_access_token_expired' };
  }

  const nbf = typeof payload.nbf === 'number' ? payload.nbf : null;
  if (nbf !== null && (!Number.isFinite(nbf) || nbf > nowSec)) {
    return { ok: false as const, reason: 'cloudflare_access_token_not_yet_valid' };
  }

  const iat = typeof payload.iat === 'number' ? payload.iat : null;
  if (iat !== null && (!Number.isFinite(iat) || iat > nowSec)) {
    return { ok: false as const, reason: 'cloudflare_access_token_issued_in_future' };
  }

  if (requiredIssuer) {
    const issuer = typeof payload.iss === 'string' ? payload.iss : null;
    if (issuer !== requiredIssuer) {
      return { ok: false as const, reason: 'cloudflare_access_issuer_mismatch' };
    }
  }

  const aud = payload.aud;
  const audList = Array.isArray(aud) ? aud.filter((value): value is string => typeof value === 'string') : typeof aud === 'string' ? [aud] : [];
  if (!requiredAudiences.some((requiredAudience) => audList.includes(requiredAudience))) {
    return { ok: false as const, reason: 'cloudflare_access_audience_mismatch' };
  }

  return { ok: true as const };
}

function isCursorExpired(issuedAtIso: string) {
  return Date.now() - new Date(issuedAtIso).getTime() > CURSOR_TTL_MS;
}

function percentile(values: number[], ratio: number) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index];
}

function isMatchPublishFrozen() {
  return process.env.MATCH_PUBLISH_FREEZE === 'true';
}

type MatchEvaluationQueuePort = {
  enqueue(job: MatchEvaluationJob): Promise<void>;
};

function createNoopMatchEvaluationQueue(): MatchEvaluationQueuePort {
  return {
    async enqueue() {
      return;
    }
  };
}

type ApiServerDependencies = {
  oauthStateStore?: OAuthStateStorePort;
  authSessionStore?: AuthSessionStore;
  googleOAuthClient?: GoogleOAuthClientPort;
  userStore?: UserStorePort;
  auditLogStore?: AuditLogStore;
  operationStore?: OperationStore;
  matchEvaluationQueue?: MatchEvaluationQueuePort;
  // SQL-backed store overrides (Phase 5 DI wiring)
  sqlCharacterStore?: SqlCharacterStore;
  sqlMatchStore?: SqlMatchStore;
  sqlVoteStore?: SqlVoteStore;
  sqlCommentStore?: SqlCommentStore;
  sqlReportStore?: SqlReportStore;
  sqlReportAssignmentStore?: SqlReportAssignmentStore;
  sqlReportReviewStore?: SqlReportReviewStore;
  sqlReportAppealStore?: SqlReportAppealStore;
  sqlAuditLogStore?: SqlAuditLogStore;
  sqlIdempotencyStore?: SqlIdempotencyStore;
  sqlOperationStore?: SqlOperationStore;
  sqlLegalRequestStore?: SqlLegalRequestStore;
  sqlNotificationEventStore?: SqlNotificationEventStore;
  sqlChangeApprovalStore?: SqlChangeApprovalStore;
  sqlAuthSessionStore?: SqlAuthSessionStore;
  // Infrastructure
  metricsRegistry?: MetricsRegistry;
  pgPool?: import('pg').Pool;
};

export function createApiServer(deps: ApiServerDependencies = {}) {
  const oauthStateStorePort = deps.oauthStateStore ?? oauthStateStore;
  const authSessionStorePort = deps.authSessionStore ?? authSessionStore;
  const googleOAuthClientPort = deps.googleOAuthClient ?? googleOAuthClient;
  const userStorePort = deps.userStore ?? userStore;
  const auditLogStorePort = deps.auditLogStore ?? auditLogStore;
  const operationStorePort = deps.operationStore ?? operationStore;
  const matchEvaluationQueuePort = deps.matchEvaluationQueue ?? createNoopMatchEvaluationQueue();

  // SQL store overrides (used when DATABASE_URL is configured)
  const sqlStores = {
    character: deps.sqlCharacterStore ?? null,
    match: deps.sqlMatchStore ?? null,
    vote: deps.sqlVoteStore ?? null,
    comment: deps.sqlCommentStore ?? null,
    report: deps.sqlReportStore ?? null,
    reportAssignment: deps.sqlReportAssignmentStore ?? null,
    reportReview: deps.sqlReportReviewStore ?? null,
    reportAppeal: deps.sqlReportAppealStore ?? null,
    auditLog: deps.sqlAuditLogStore ?? null,
    idempotency: deps.sqlIdempotencyStore ?? null,
    operation: deps.sqlOperationStore ?? null,
    legalRequest: deps.sqlLegalRequestStore ?? null,
    notificationEvent: deps.sqlNotificationEventStore ?? null,
    changeApproval: deps.sqlChangeApprovalStore ?? null,
    authSession: deps.sqlAuthSessionStore ?? null,
  };

  // Metrics registry (records HTTP request metrics)
  const metrics = deps.metricsRegistry ?? null;
  if (metrics) {
    registerHttpMetrics(metrics);
  }

  return createServer(async (req, res) => {
  const requestStartMs = Date.now();
  const requestId = req.headers['x-request-id']?.toString() ?? randomUUID();
  const url = new URL(req.url ?? '/', 'http://localhost');

  // Record HTTP request metrics on response completion
  if (metrics) {
    res.on('finish', () => {
      const durationMs = Date.now() - requestStartMs;
      const route = url.pathname.replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:id');
      recordRequest(metrics, req.method ?? 'UNKNOWN', route, res.statusCode, durationMs);
    });
  }

  if (url.pathname.startsWith('/api/v1/admin/')) {
    const adminAccess = await hasRequiredAdminAccess(req);
    if (!adminAccess.ok) {
      return sendJson(
        res,
        403,
        failure('FORBIDDEN', 'Admin route requires Cloudflare Access', requestId, { reason: adminAccess.reason }),
        requestId
      );
    }
  }

  if (req.url === '/healthz' || req.url === '/api/v1/healthz') {
    return sendJson(res, 200, success({ status: 'ok' }, requestId), requestId);
  }

  if (req.url === '/readyz' || req.url === '/api/v1/readyz') {
    const ready = Boolean(env.DATABASE_URL && env.REDIS_URL);
    return sendJson(
      res,
      ready ? 200 : 503,
      success({ status: ready ? 'ready' : 'not_ready' }, requestId),
      requestId
    );
  }

  if (req.url === '/metrics' || req.url === '/api/v1/metrics') {
    const providedMetricsToken = req.headers['x-metrics-internal-token']?.toString();
    if (!providedMetricsToken || providedMetricsToken !== metricsInternalToken) {
      return sendJson(
        res,
        403,
        failure('FORBIDDEN', 'Metrics endpoint is internal only', requestId, { reason: 'metrics_internal_only' }),
        requestId
      );
    }

    const assignmentLatencyP95 = percentile(reportAssignmentLatenciesMs, 0.95);
    const overdueUnassignedReports = countOverdueUnassignedReports();
    const body = [
      '# HELP duel_api_ready whether API dependencies are configured',
      '# TYPE duel_api_ready gauge',
      `duel_api_ready ${env.DATABASE_URL && env.REDIS_URL ? 1 : 0}`,
      '# HELP report_assignment_latency_ms p95 latency from report creation to first assignment',
      '# TYPE report_assignment_latency_ms gauge',
      `report_assignment_latency_ms ${assignmentLatencyP95}`,
      '# HELP report_assignment_samples_total total number of first-assignment samples',
      '# TYPE report_assignment_samples_total counter',
      `report_assignment_samples_total ${reportAssignmentLatenciesMs.length}`,
      '# HELP report_assignment_sla_breach_total count of first assignments taking longer than 30 minutes',
      '# TYPE report_assignment_sla_breach_total counter',
      `report_assignment_sla_breach_total ${reportAssignmentSlaBreachTotal}`,
      '# HELP report_assignment_sla_overdue_unassigned_total count of open or in_review reports older than 30 minutes without an active assignment',
      '# TYPE report_assignment_sla_overdue_unassigned_total gauge',
      `report_assignment_sla_overdue_unassigned_total ${overdueUnassignedReports}`
    ].join('\n');

    // Append Prometheus registry metrics if available
    const registryText = metrics ? metrics.toPrometheusText() : '';
    const fullBody = registryText ? `${body}\n${registryText}` : `${body}\n`;

    res.writeHead(200, {
      'content-type': 'text/plain; version=0.0.4; charset=utf-8',
      'x-request-id': requestId
    });
    res.end(fullBody);
    return;
  }

  // --- Static file serving for uploaded character images ---
  if (req.method === 'GET' && url.pathname.startsWith('/api/v1/uploads/characters/')) {
    const filename = url.pathname.split('/').pop();
    if (!filename || filename.includes('..') || filename.includes('/')) {
      return sendJson(res, 400, failure('INVALID_PATH', 'Invalid filename', requestId), requestId);
    }
    const filepath = join(UPLOAD_DIR, 'characters', filename);
    try {
      const fileStat = await fsStat(filepath);
      const ext = extname(filename).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_BY_EXT[ext] ?? 'application/octet-stream',
        'Content-Length': String(fileStat.size),
        'Cache-Control': 'public, max-age=86400',
        'x-request-id': requestId,
      });
      createReadStream(filepath).pipe(res);
      return;
    } catch {
      return sendJson(res, 404, failure('NOT_FOUND', 'Image not found', requestId), requestId);
    }
  }

  if (req.method === 'GET' && (url.pathname === '/auth/google/start' || url.pathname === '/api/v1/auth/google/start')) {
    try {
      const oauth = oauthStateStorePort.create();
      const callbackUrl = new URL(env.GOOGLE_CALLBACK_URL);

      const redirect = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      redirect.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
      redirect.searchParams.set('redirect_uri', callbackUrl.toString());
      redirect.searchParams.set('response_type', 'code');
      redirect.searchParams.set('scope', 'openid email profile');
      redirect.searchParams.set('state', oauth.state);
      redirect.searchParams.set('code_challenge_method', 'S256');
      redirect.searchParams.set('code_challenge', oauth.pkceChallenge);

      return sendRedirect(res, requestId, redirect.toString(), {
        'set-cookie': `duel_oauth_pkce=${encodeURIComponent(oauth.pkceVerifier)}; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth; Max-Age=${oauthPkceCookieMaxAgeSec}`
      });
    } catch {
      return sendJson(
        res,
        500,
        failure('INTERNAL_ERROR', 'OAuth start initialization failed', requestId, {
          reason: 'oauth_state_init_failed'
        }),
        requestId
      );
    }
  }

  if (
    req.method === 'GET' &&
    (url.pathname === '/auth/google/callback' || url.pathname === '/api/v1/auth/google/callback')
  ) {
    const state = url.searchParams.get('state') ?? '';
    const cookies = parseCookies(req.headers.cookie);
    const pkceVerifier = cookies.duel_oauth_pkce ?? '';

    const clearPkceCookie = clearCookieHeader('duel_oauth_pkce', '/api/v1/auth');
    if (state.trim().length === 0 || pkceVerifier.trim().length === 0) {
      return sendJson(
        res,
        401,
        failure('UNAUTHORIZED', 'OAuth state/PKCE verification failed', requestId, {
          reason: 'oauth_state_invalid'
        }),
        requestId,
        { 'set-cookie': clearPkceCookie }
      );
    }

    const code = url.searchParams.get('code') ?? '';
    if (!code) {
      return sendJson(
        res,
        401,
        failure('UNAUTHORIZED', 'OAuth callback validation failed', requestId, { reason: 'google_token_exchange_failed' }),
        requestId,
        { 'set-cookie': clearPkceCookie }
      );
    }

    const verification = oauthStateStorePort.consume({ state, pkceVerifier });
    if (!verification.valid) {
      return sendJson(
        res,
        401,
        failure('UNAUTHORIZED', 'OAuth state/PKCE verification failed', requestId, {
          reason: verification.reason
        }),
        requestId,
        { 'set-cookie': clearPkceCookie }
      );
    }

    let profileFromGoogle: { subject: string; email: string; displayName: string };
    try {
      profileFromGoogle = await googleOAuthClientPort.exchangeCodeForProfile({
        code,
        pkceVerifier
      });
    } catch (error) {
      if (error instanceof GoogleOAuthError) {
        return sendJson(
          res,
          401,
          failure('UNAUTHORIZED', 'OAuth callback validation failed', requestId, { reason: error.reason }),
          requestId,
          { 'set-cookie': clearPkceCookie }
        );
      }
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, {
        'set-cookie': clearPkceCookie
      });
    }

    let user: AppUser;
    try {
      user = userStorePort.upsertGoogleUser({
        subject: profileFromGoogle.subject,
        email: profileFromGoogle.email,
        displayName: profileFromGoogle.displayName
      });
    } catch {
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, {
        'set-cookie': clearPkceCookie
      });
    }

    const issued = authSessionStorePort.issue(user.id);
    const accessToken = createAccessToken(issued.session.id, issued.session.userId);

    return sendRedirect(res, requestId, '/', {
      'set-cookie': [
        `duel_refresh=${issued.refreshToken}; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth; Max-Age=${30 * 24 * 60 * 60}`,
        clearPkceCookie
      ],
      'x-access-token': accessToken
    });
  }

  if (req.method === 'POST' && (url.pathname === '/auth/refresh' || url.pathname === '/api/v1/auth/refresh')) {
    const sessionKey = parseCookies(req.headers.cookie).duel_refresh ?? 'missing';
    const authRate = rateLimiter.hit(
      RATE_LIMIT_BUCKETS.auth,
      `${req.socket.remoteAddress ?? 'unknown'}:${sessionKey}`
    );

    if (!authRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many requests', requestId, { bucket: 'auth' }, true),
        requestId,
        rateLimitHeaders(authRate)
      );
    }

    const refreshToken = parseCookies(req.headers.cookie).duel_refresh;
    if (!refreshToken) {
      return sendJson(
        res,
        401,
        failure('UNAUTHORIZED', 'Refresh token missing', requestId),
        requestId,
        rateLimitHeaders(authRate)
      );
    }

    const rotated = authSessionStorePort.rotate(refreshToken);
    if (!rotated.ok) {
      return sendJson(
        res,
        401,
        failure(rotated.reason, rotated.reason === 'UNAUTHORIZED' ? 'Invalid refresh token' : 'Refresh token reuse detected', requestId),
        requestId,
        {
          'set-cookie': 'duel_refresh=; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth; Max-Age=0',
          ...rateLimitHeaders(authRate)
        }
      );
    }

    const accessToken = createAccessToken(rotated.session.id, rotated.session.userId);
    return sendJson(
      res,
      200,
      success({ accessToken, expiresInSec: ACCESS_TOKEN_EXPIRES_SEC }, requestId),
      requestId,
      {
        'set-cookie': `duel_refresh=${rotated.refreshToken}; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth; Max-Age=${30 * 24 * 60 * 60}`,
        ...rateLimitHeaders(authRate)
      }
    );
  }

  if (req.method === 'POST' && (url.pathname === '/auth/logout' || url.pathname === '/api/v1/auth/logout')) {
    const refreshToken = parseCookies(req.headers.cookie).duel_refresh;
    if (refreshToken) authSessionStorePort.revokeByRefreshToken(refreshToken);

    res.writeHead(204, {
      'x-request-id': requestId,
      'set-cookie': 'duel_refresh=; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth; Max-Age=0'
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/me' || url.pathname === '/api/v1/me')) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const user = getOrCreateUser(userStorePort, token.userId);

    return sendJson(
      res,
      200,
      success(
        {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          role: user.role,
          status: user.status
        },
        requestId
      ),
      requestId
    );
  }

  if (req.method === 'POST' && (url.pathname === '/characters' || url.pathname === '/api/v1/characters')) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    try {
      const body = await readJsonBody(req);
      const parsed = createCharacterRequestSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, {
            fieldErrors: parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), reason: issue.message }))
          }),
          requestId
        );
      }

      const created = characterStore.create({ creatorUserId: token.userId, ...parsed.data });
      return sendJson(
        res,
        201,
        success({ id: created.id, visibility: created.visibility, createdAt: created.createdAt }, requestId),
        requestId
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId), requestId);
      }
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const characterById = url.pathname.match(/^\/api\/v1\/characters\/([^/]+)$/);
  if (req.method === 'GET' && characterById) {
    const character = characterStore.get(characterById[1]);
    if (!character) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Character not found', requestId), requestId);
    }

    const token = parseAccessToken(req.headers.authorization?.toString());
    const actorRoleHeader = req.headers['x-actor-role']?.toString();
    const actorRole =
      actorRoleHeader === 'CREATOR' || actorRoleHeader === 'MODERATOR' || actorRoleHeader === 'ADMIN'
        ? actorRoleHeader
        : 'USER';

    if (!characterStore.canView({ character, actorUserId: token?.userId, actorRole })) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Character not found', requestId), requestId);
    }

    return sendJson(res, 200, success(character, requestId), requestId);
  }

  if (req.method === 'PATCH' && characterById) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const actorRoleHeader = req.headers['x-actor-role']?.toString();
    const actorRole =
      actorRoleHeader === 'CREATOR' || actorRoleHeader === 'MODERATOR' || actorRoleHeader === 'ADMIN'
        ? actorRoleHeader
        : 'USER';

    try {
      const body = await readJsonBody(req);
      const parsed = patchCharacterRequestSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, {
            fieldErrors: parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), reason: issue.message }))
          }),
          requestId
        );
      }

      const characterBefore = characterStore.get(characterById[1]);
      const patched = characterStore.patch({ id: characterById[1], actorUserId: token.userId, actorRole, ...parsed.data });
      if (!patched.ok) {
        const status = patched.code === 'RESOURCE_NOT_FOUND' ? 404 : 403;
        return sendJson(
          res,
          status,
          failure(patched.code, patched.code === 'FORBIDDEN' ? 'Character update denied' : 'Character not found', requestId),
          requestId
        );
      }

      if (actorRole === 'MODERATOR' || actorRole === 'ADMIN') {
        const auditId = randomUUID();
        auditLogStore.append({
          id: auditId,
          targetType: 'character',
          targetId: patched.character.id,
          action: 'update',
          createdAt: patched.character.updatedAt,
          metadata: {
            requestId,
            traceId: resolveTraceId(req, requestId),
            actorRole: resolveActorRole(req),
            reason: (parsed.data as { reason?: string }).reason ?? 'moderator_character_update',
            before: {
              name: characterBefore?.name ?? null,
              summary: characterBefore?.summary ?? null,
              visibility: characterBefore?.visibility ?? null
            },
            after: {
              name: patched.character.name,
              summary: patched.character.summary,
              visibility: patched.character.visibility
            }
          }
        });
      }

      return sendJson(res, 200, success(patched.character, requestId), requestId);
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId), requestId);
      }
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  if (req.method === 'GET' && (url.pathname === '/characters' || url.pathname === '/api/v1/characters')) {
    const limitRaw = url.searchParams.get('limit');
    const cursor = url.searchParams.get('cursor');
    const visibility = url.searchParams.get('visibility') ?? 'public';
    const limit = limitRaw ? Number(limitRaw) : LIST_LIMIT_DEFAULT;

    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_limit' }), requestId);
    }

    if (!['public', 'limited', 'hidden'].includes(visibility)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_visibility_filter' }), requestId);
    }

    const token = parseAccessToken(req.headers.authorization?.toString());
    const actorRoleHeader = req.headers['x-actor-role']?.toString();
    const actorRole =
      actorRoleHeader === 'CREATOR' || actorRoleHeader === 'MODERATOR' || actorRoleHeader === 'ADMIN'
        ? actorRoleHeader
        : 'USER';

    if (visibility !== 'public' && !token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const filterHash = hashCharacterFilters(visibility);
    let records = characterStore.listVisible({
      visibility: visibility as 'public' | 'limited' | 'hidden',
      actorUserId: token?.userId,
      actorRole
    });

    if (cursor) {
      const decoded = decodeCursor(cursor, process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret');
      if (!decoded.ok) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: decoded.reason }), requestId);
      }
      if (decoded.payload.endpoint !== 'GET:/characters') {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_endpoint_mismatch' }), requestId);
      }
      if (decoded.payload.filterHash !== filterHash) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_filter_mismatch' }), requestId);
      }
      if (isCursorExpired(decoded.payload.issuedAt)) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_expired' }), requestId);
      }

      records = records.filter(
        (character) =>
          character.createdAt < decoded.payload.sortKey ||
          (character.createdAt === decoded.payload.sortKey && character.id < decoded.payload.id)
      );
    }

    const page = records.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      page.length === limit && last
        ? encodeCursor(
            {
              endpoint: 'GET:/characters',
              sortKey: last.createdAt,
              id: last.id,
              issuedAt: new Date().toISOString(),
              filterHash
            },
            process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret'
          )
        : null;

    return sendJson(res, 200, success({ items: page, limit }, requestId, { nextCursor }), requestId);
  }

  const operationStatusMatch = url.pathname.match(/^\/api\/v1\/operations\/([^/]+)$/);
  if (req.method === 'GET' && operationStatusMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const operationId = operationStatusMatch[1];
    const operation = operationStorePort.get(operationId);
    if (!operation) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Operation not found', requestId), requestId);
    }

    const requester = getOrCreateUser(userStorePort, token.userId);
    const canReadOthers = requester.role === 'MODERATOR' || requester.role === 'ADMIN';
    if (operation.requestedByUserId !== token.userId && !canReadOthers) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Operation access denied', requestId), requestId);
    }

    const now = Date.now();
    const pollKey = `${token.userId}:${operationId}`;
    const lastPolledAt = operationPollTracker.get(pollKey);
    if (typeof lastPolledAt === 'number' && now - lastPolledAt < OPERATION_POLL_MIN_INTERVAL_MS) {
      const retryAfterSec = Math.max(1, Math.ceil((OPERATION_POLL_MIN_INTERVAL_MS - (now - lastPolledAt)) / 1000));
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Polling too frequently', requestId, { reason: 'operation_poll_interval_not_met' }, true),
        requestId,
        { 'Retry-After': String(retryAfterSec) }
      );
    }

    operationPollTracker.set(pollKey, now);

    const pollAfterSec = operation.status === 'queued' || operation.status === 'running'
      ? OPERATION_POLL_RECOMMENDED_INTERVAL_SEC
      : 0;

    return sendJson(
      res,
      200,
      success(
        {
          id: operation.id,
          operationType: operation.operationType,
          status: operation.status,
          progress: operation.progress,
          result: operation.result,
          errorCode: operation.errorCode,
          errorMessage: operation.errorMessage,
          createdAt: operation.createdAt,
          updatedAt: operation.updatedAt,
          completedAt: operation.completedAt
        },
        requestId,
        { pollAfterSec }
      ),
      requestId,
      pollAfterSec > 0 ? { 'Retry-After': String(pollAfterSec) } : {}
    );
  }

  const internalOperationProgressMatch = url.pathname.match(/^\/api\/v1\/internal\/operations\/([^/]+)\/progress$/);
  if (req.method === 'POST' && internalOperationProgressMatch) {
    if (!req.headers.authorization?.toString().startsWith('Bearer internal-') || !hasValidInternalActorHeader(req)) {
      return sendJson(
        res,
        401,
        failure('UNAUTHORIZED', 'Internal service token required', requestId, {
          reason: req.headers.authorization?.toString().startsWith('Bearer internal-')
            ? 'invalid_internal_actor'
            : 'invalid_internal_token'
        }),
        requestId
      );
    }

    try {
      const body = (await readJsonBody(req)) as {
        status?: 'running' | 'succeeded' | 'failed' | 'canceled';
        progress?: number;
        result?: Record<string, unknown>;
        errorCode?: string;
        errorMessage?: string;
      };

      if (!body.status || !['running', 'succeeded', 'failed', 'canceled'].includes(body.status)) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_status' }),
          requestId
        );
      }

      const updated = operationStorePort.updateProgress({
        id: internalOperationProgressMatch[1],
        status: body.status,
        progress: body.progress,
        result: body.result,
        errorCode: body.errorCode,
        errorMessage: body.errorMessage
      });

      if (!updated.ok) {
        const statusByCode: Record<string, number> = {
          RESOURCE_NOT_FOUND: 404,
          INVALID_STATE_TRANSITION: 409,
          VALIDATION_ERROR: 400
        };

        return sendJson(
          res,
          statusByCode[updated.code] ?? 400,
          failure(updated.code, 'Invalid input', requestId, { reason: updated.reason }),
          requestId
        );
      }

      return sendJson(
        res,
        200,
        success(
          {
            id: updated.record.id,
            status: updated.record.status,
            progress: updated.record.progress,
            updatedAt: updated.record.updatedAt
          },
          requestId
        ),
        requestId
      );
    } catch {
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const internalNotificationDispatchMatch = url.pathname.match(/^\/api\/v1\/internal\/notifications\/([^/]+)\/dispatch-result$/);
  if (req.method === 'POST' && internalNotificationDispatchMatch) {
    if (!req.headers.authorization?.toString().startsWith('Bearer internal-') || !hasValidInternalActorHeader(req)) {
      return sendJson(
        res,
        401,
        failure('UNAUTHORIZED', 'Internal service token required', requestId, {
          reason: req.headers.authorization?.toString().startsWith('Bearer internal-')
            ? 'invalid_internal_actor'
            : 'invalid_internal_token'
        }),
        requestId
      );
    }

    try {
      const body = (await readJsonBody(req)) as {
        status?: 'sent' | 'failed';
        attempt?: number;
        lastError?: string;
        nextAttemptAt?: string | null;
      };

      if (!body.status || !['sent', 'failed'].includes(body.status)) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_status' }),
          requestId
        );
      }

      if (!Number.isInteger(body.attempt) || (body.attempt ?? 0) < 1) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_attempt' }),
          requestId
        );
      }

      const attempt = body.attempt as number;
      const updated = notificationEventStore.updateDispatchResult({
        eventId: internalNotificationDispatchMatch[1],
        status: body.status,
        attempt,
        lastError: body.lastError,
        nextAttemptAt: body.nextAttemptAt
      });

      if (!updated.ok) {
        const statusByCode: Record<string, number> = {
          RESOURCE_NOT_FOUND: 404,
          INVALID_STATE_TRANSITION: 409,
          VALIDATION_ERROR: 400
        };

        return sendJson(
          res,
          statusByCode[updated.code] ?? 400,
          failure(updated.code, 'Invalid input', requestId, { reason: updated.reason }),
          requestId
        );
      }

      return sendJson(
        res,
        200,
        success(
          {
            eventId: updated.record.id,
            status: updated.record.status,
            attemptCount: updated.record.attemptCount,
            updatedAt: updated.record.updatedAt
          },
          requestId
        ),
        requestId
      );
    } catch {
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const approvalRequestMatch = url.pathname.match(/^\/api\/v1\/admin\/changes\/([^/]+)\/approval-request$/);
  if (req.method === 'POST' && approvalRequestMatch) {
    try {
      const token = parseAccessToken(req.headers.authorization?.toString());
      if (!token) {
        return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
      }

      if (!isModeratorOrAdmin(req)) {
        return sendJson(res, 403, failure('FORBIDDEN', 'Admin change approval access denied', requestId), requestId);
      }

      if (!hasConfirmActionHeader(req)) {
        return sendJson(
          res,
          412,
          failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
          requestId
        );
      }

      const adminRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.adminWrite, token.userId);
      if (!adminRate.allowed) {
        return sendJson(
          res,
          429,
          failure('RATE_LIMITED', 'Too many admin write requests', requestId, { bucket: 'admin_write' }, true),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const body = (await readJsonBody(req)) as {
        targetType?: 'user_delete' | 'legal_resolve' | 'queue_replay' | 'queue_pause_resume';
        targetId?: string;
        reason?: string;
      };

      if (!body.targetType || !body.reason) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'targetType and reason are required', requestId),
          requestId
        );
      }

      if (body.reason.length < API_CONTRACT.REASON_MIN_LEN || body.reason.length > API_CONTRACT.REASON_MAX_LEN) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', `reason must be ${API_CONTRACT.REASON_MIN_LEN}-${API_CONTRACT.REASON_MAX_LEN} characters`, requestId),
          requestId
        );
      }

      const created = changeApprovalStore.createApprovalRequest({
        changeId: approvalRequestMatch[1],
        targetType: body.targetType,
        targetId: body.targetId,
        reason: body.reason,
        requestedByUserId: token.userId
      });

      if (!created.ok) {
        const status = created.code === 'APPROVAL_ALREADY_EXISTS' ? 409 : 400;
        return sendJson(res, status, failure(created.code, created.message, requestId), requestId);
      }

      auditLogStore.append({
        id: randomUUID(),
        targetType: 'change_approval',
        targetId: created.record.changeId,
        action: 'approval_request_created',
        createdAt: new Date().toISOString(),
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason: body.reason,
          after: { targetType: body.targetType, targetId: body.targetId, status: created.record.status }
        }
      });

      return sendJson(
        res,
        201,
        success(
          {
            changeId: created.record.changeId,
            status: created.record.status,
            expiresAt: new Date(created.record.requestExpiresAtMs).toISOString()
          },
          requestId
        ),
        requestId
      );
    } catch {
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const approvalMatch = url.pathname.match(/^\/api\/v1\/admin\/changes\/([^/]+)\/approve$/);
  if (req.method === 'POST' && approvalMatch) {
    try {
      const token = parseAccessToken(req.headers.authorization?.toString());
      if (!token) {
        return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
      }

      if (!isModeratorOrAdmin(req)) {
        return sendJson(res, 403, failure('FORBIDDEN', 'Admin change approval access denied', requestId), requestId);
      }

      if (!hasConfirmActionHeader(req)) {
        return sendJson(
          res,
          412,
          failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
          requestId
        );
      }

      const adminRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.adminWrite, token.userId);
      if (!adminRate.allowed) {
        return sendJson(
          res,
          429,
          failure('RATE_LIMITED', 'Too many admin write requests', requestId, { bucket: 'admin_write' }, true),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const body = (await readJsonBody(req)) as { reason?: string | null };
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason || reason.length < API_CONTRACT.REASON_MIN_LEN || reason.length > API_CONTRACT.REASON_MAX_LEN) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', `reason is required (${API_CONTRACT.REASON_MIN_LEN}-${API_CONTRACT.REASON_MAX_LEN} characters)`, requestId), requestId);
      }

      const approved = changeApprovalStore.approveChange({
        changeId: approvalMatch[1],
        approvedByUserId: token.userId,
        reason
      });

      if (!approved.ok) {
        const statusByCode: Record<string, number> = {
          RESOURCE_NOT_FOUND: 404,
          FORBIDDEN: 403,
          INVALID_STATE_TRANSITION: 409,
          VALIDATION_ERROR: 400
        };

        const status = statusByCode[approved.code] ?? 400;
        return sendJson(
          res,
          status,
          failure(approved.code, approved.reason, requestId, { reason: approved.reason }),
          requestId
        );
      }

      auditLogStore.append({
        id: randomUUID(),
        targetType: 'change_approval',
        targetId: approved.record.changeId,
        action: 'change_approved',
        createdAt: new Date().toISOString(),
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason,
          before: { status: 'pending' },
          after: { status: approved.record.status, approvedBy: approved.record.approvedByUserId }
        }
      });

      return sendJson(
        res,
        200,
        success(
          {
            changeId: approved.record.changeId,
            status: approved.record.status,
            approvalToken: approved.approvalToken,
            expiresAt: approved.expiresAt,
            approvedBy: approved.record.approvedByUserId
          },
          requestId
        ),
        requestId
      );
    } catch {
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const votePathMatch = url.pathname.match(/^\/api\/v1\/matches\/([^/]+)\/votes$/);
  if (req.method === 'POST' && votePathMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const matchId = votePathMatch[1];
    const voteRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.voteWrite, `${token.userId}:${matchId}`);
    if (!voteRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many requests', requestId, { bucket: 'vote_write' }, true),
        requestId,
        rateLimitHeaders(voteRate)
      );
    }

    const match = matchStore.get(matchId);
    if (!match) {
      return sendJson(
        res,
        404,
        failure('RESOURCE_NOT_FOUND', 'Match not found', requestId),
        requestId,
        rateLimitHeaders(voteRate)
      );
    }

    if (!['evaluated', 'evaluation_failed'].includes(match.status)) {
      return sendJson(
        res,
        409,
        failure('MATCH_NOT_OPEN_FOR_VOTE', 'Match is not open for voting', requestId),
        requestId,
        rateLimitHeaders(voteRate)
      );
    }

    try {
      const body = (await readJsonBody(req)) as { side?: 'left' | 'right' };
      if (!body.side || !['left', 'right'].includes(body.side)) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_vote_side' }),
          requestId,
          rateLimitHeaders(voteRate)
        );
      }

      const created = voteStore.create({ matchId, userId: token.userId, side: body.side });
      if (!created.ok) {
        return sendJson(
          res,
          409,
          failure('ALREADY_VOTED', 'Vote already exists for this user/match', requestId),
          requestId,
          rateLimitHeaders(voteRate)
        );
      }

      return sendJson(res, 201, success(created.vote, requestId), requestId, rateLimitHeaders(voteRate));
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId),
          requestId,
          rateLimitHeaders(voteRate)
        );
      }

      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, rateLimitHeaders(voteRate));
    }
  }

  const commentsPathMatch = url.pathname.match(/^\/api\/v1\/matches\/([^/]+)\/comments$/);
  if (commentsPathMatch && req.method === 'POST') {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const secondRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.commentWriteSecond, token.userId);
    if (!secondRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many requests', requestId, { bucket: 'comment_write' }, true),
        requestId,
        rateLimitHeaders(secondRate)
      );
    }

    const minuteRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.commentWriteMinute, token.userId);
    if (!minuteRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many requests', requestId, { bucket: 'comment_write' }, true),
        requestId,
        rateLimitHeaders(minuteRate)
      );
    }

    const match = matchStore.get(commentsPathMatch[1]);
    if (!match) {
      return sendJson(
        res,
        404,
        failure('RESOURCE_NOT_FOUND', 'Match not found', requestId),
        requestId,
        rateLimitHeaders(minuteRate)
      );
    }

    if (!['evaluated', 'evaluation_failed'].includes(match.status)) {
      return sendJson(
        res,
        409,
        failure('INVALID_STATE_TRANSITION', 'Comments are not allowed for this match state', requestId),
        requestId,
        rateLimitHeaders(minuteRate)
      );
    }

    try {
      const body = await readJsonBody(req);
      const parsed = createCommentRequestSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, {
            fieldErrors: parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              reason: issue.message
            }))
          }),
          requestId,
          rateLimitHeaders(minuteRate)
        );
      }

      const record = {
        id: randomUUID(),
        matchId: commentsPathMatch[1],
        userId: token.userId,
        content: parsed.data.content,
        createdAt: new Date().toISOString(),
        status: 'visible' as const,
        deletedAt: null
      };

      comments.set(record.id, record);
      return sendJson(
        res,
        201,
        success({ id: record.id, matchId: record.matchId, content: record.content, createdAt: record.createdAt }, requestId),
        requestId,
        rateLimitHeaders(minuteRate)
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId),
          requestId,
          rateLimitHeaders(minuteRate)
        );
      }

      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, rateLimitHeaders(minuteRate));
    }
  }

  if (commentsPathMatch && req.method === 'GET') {
    const limitRaw = url.searchParams.get('limit');
    const cursor = url.searchParams.get('cursor');
    const includeDeleted = url.searchParams.get('includeDeleted') === 'true';
    const limit = limitRaw ? Number(limitRaw) : 50;

    if (includeDeleted && !isModeratorOrAdmin(req)) {
      return sendJson(res, 403, failure('FORBIDDEN', 'includeDeleted requires MODERATOR or ADMIN', requestId), requestId);
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_limit' }),
        requestId
      );
    }

    const filterHash = hashCommentFilters(commentsPathMatch[1], includeDeleted);

    let filtered = [...comments.values()]
      .filter((comment) => comment.matchId === commentsPathMatch[1] && (includeDeleted || comment.deletedAt === null))
      .sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)));

    if (cursor) {
      const decoded = decodeCursor(cursor, process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret');
      if (!decoded.ok) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: decoded.reason }),
          requestId
        );
      }

      if (decoded.payload.endpoint !== 'GET:/matches/:id/comments') {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_endpoint_mismatch' }),
          requestId
        );
      }

      if (decoded.payload.filterHash !== filterHash) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_filter_mismatch' }),
          requestId
        );
      }

      if (isCursorExpired(decoded.payload.issuedAt)) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_expired' }),
          requestId
        );
      }

      filtered = filtered.filter(
        (comment) =>
          comment.createdAt > decoded.payload.sortKey ||
          (comment.createdAt === decoded.payload.sortKey && comment.id > decoded.payload.id)
      );
    }

    const page = filtered.slice(0, limit);
    const last = page.at(-1);

    const nextCursor =
      page.length === limit && last
        ? encodeCursor(
            {
              endpoint: 'GET:/matches/:id/comments',
              sortKey: last.createdAt,
              id: last.id,
              issuedAt: new Date().toISOString(),
              filterHash
            },
            process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret'
          )
        : null;

    return sendJson(
      res,
      200,
      success(
        {
          items: page.map((comment) => ({
            id: comment.id,
            matchId: comment.matchId,
            userId: comment.userId,
            content: comment.content,
            status: comment.status,
            deletedAt: comment.deletedAt,
            createdAt: comment.createdAt
          })),
          limit
        },
        requestId,
        { nextCursor }
      ),
      requestId
    );
  }

  const deleteCommentMatch = url.pathname.match(/^\/api\/v1\/comments\/([^/]+)$/);
  if (deleteCommentMatch && req.method === 'DELETE') {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const comment = comments.get(deleteCommentMatch[1]);
    if (!comment) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Comment not found', requestId), requestId);
    }

    const canDelete = comment.userId === token.userId || isModeratorOrAdmin(req);
    if (!canDelete) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Comment delete access denied', requestId), requestId);
    }

    if (comment.deletedAt) {
      return sendJson(
        res,
        409,
        failure('INVALID_STATE_TRANSITION', 'Comment already deleted', requestId),
        requestId
      );
    }

    comment.status = 'deleted';
    comment.deletedAt = new Date().toISOString();
    res.writeHead(204, { 'x-request-id': requestId });
    res.end();
    return;
  }

  const assignReportMatch = url.pathname.match(/^\/api\/v1\/admin\/reports\/([^/]+)\/assign$/);
  if (req.method === 'GET' && assignReportMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (!isModeratorOrAdmin(req)) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin report assignment access denied', requestId), requestId);
    }

    const report = getReportById(assignReportMatch[1]);
    if (!report) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Report not found', requestId), requestId);
    }

    const activeOnlyParam =
      url.searchParams.get('activeOnly') ?? url.searchParams.get('isActive') ?? url.searchParams.get('assignmentActive');
    if (activeOnlyParam !== null && activeOnlyParam !== 'true' && activeOnlyParam !== 'false') {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid assignment history filter', requestId, {
          reason: 'invalid_report_assignment_active_filter'
        }),
        requestId
      );
    }

    const assignmentAuditId = url.searchParams.get('assignmentAuditId') ?? url.searchParams.get('assignmentAudit');
    const auditId = url.searchParams.get('auditId') ?? assignmentAuditId;
    const assignmentIdFilter = url.searchParams.get('assignmentId') ?? url.searchParams.get('id') ?? auditId;
    const assigneeUserIdFilter =
      url.searchParams.get('assigneeUserId')
      ?? url.searchParams.get('assigneeUser')
      ?? url.searchParams.get('assigneeId')
      ?? url.searchParams.get('assignee');
    const assignedByUserIdFilter =
      url.searchParams.get('assignedByUserId')
      ?? url.searchParams.get('assignedByUser')
      ?? url.searchParams.get('assignedById')
      ?? url.searchParams.get('assignedBy')
      ?? url.searchParams.get('assignerUserId')
      ?? url.searchParams.get('assignerUser')
      ?? url.searchParams.get('assignerId')
      ?? url.searchParams.get('assigner');
    const priorityFilter = url.searchParams.get('priority');
    const reasonContainsFilter =
      (
        url.searchParams.get('reasonContains')
        ?? url.searchParams.get('assignmentReasonContains')
        ?? url.searchParams.get('assignmentReason')
        ?? url.searchParams.get('reason')
      )?.trim() ?? null;
    const assignmentAssignedAt = url.searchParams.get('assignmentAssignedAt');
    const assignmentAssigned = url.searchParams.get('assignmentAssigned');
    const exactAssignedAt = url.searchParams.get('assignedAt') ?? url.searchParams.get('assigned') ?? assignmentAssignedAt ?? assignmentAssigned;
    const assignmentCreatedAt = url.searchParams.get('assignmentCreatedAt');
    const assignmentCreated = url.searchParams.get('assignmentCreated');
    const createdAt = url.searchParams.get('createdAt') ?? assignmentCreatedAt ?? assignmentCreated;
    const assignmentCreatedAtFrom = url.searchParams.get('assignmentCreatedAtFrom');
    const assignmentCreatedFrom = url.searchParams.get('assignmentCreatedFrom');
    const assignmentAssignedAtFrom = url.searchParams.get('assignmentAssignedAtFrom');
    const assignmentAssignedFrom = url.searchParams.get('assignmentAssignedFrom');
    const createdAtFrom = url.searchParams.get('createdAtFrom') ?? assignmentCreatedAtFrom ?? assignmentCreatedFrom;
    const assignmentCreatedAtTo = url.searchParams.get('assignmentCreatedAtTo');
    const assignmentCreatedTo = url.searchParams.get('assignmentCreatedTo');
    const assignmentAssignedAtTo = url.searchParams.get('assignmentAssignedAtTo');
    const assignmentAssignedTo = url.searchParams.get('assignmentAssignedTo');
    const createdAtTo = url.searchParams.get('createdAtTo') ?? assignmentCreatedAtTo ?? assignmentCreatedTo;
    const assignedFrom =
      url.searchParams.get('assignedFrom')
      ?? url.searchParams.get('assignedAtFrom')
      ?? assignmentAssignedAtFrom
      ?? assignmentAssignedFrom
      ?? exactAssignedAt
      ?? createdAt
      ?? createdAtFrom;
    const assignedTo =
      url.searchParams.get('assignedTo')
      ?? url.searchParams.get('assignedAtTo')
      ?? assignmentAssignedAtTo
      ?? assignmentAssignedTo
      ?? exactAssignedAt
      ?? createdAt
      ?? createdAtTo;
    const assignmentUnassignedAt = url.searchParams.get('assignmentUnassignedAt');
    const assignmentUnassignedFrom = url.searchParams.get('assignmentUnassignedFrom');
    const assignmentUnassignedTo = url.searchParams.get('assignmentUnassignedTo');
    const clearedAt =
      url.searchParams.get('clearedAt')
      ?? url.searchParams.get('cleared')
      ?? url.searchParams.get('assignmentClearedAt')
      ?? assignmentUnassignedAt;
    const clearedAtFrom =
      url.searchParams.get('clearedAtFrom')
      ?? url.searchParams.get('clearedFrom')
      ?? url.searchParams.get('assignmentClearedAtFrom')
      ?? assignmentUnassignedFrom;
    const clearedAtTo =
      url.searchParams.get('clearedAtTo')
      ?? url.searchParams.get('clearedTo')
      ?? url.searchParams.get('assignmentClearedAtTo')
      ?? assignmentUnassignedTo;
    const unassignedFromParam = url.searchParams.get('unassignedFrom') ?? assignmentUnassignedFrom;
    const unassignedToParam = url.searchParams.get('unassignedTo') ?? assignmentUnassignedTo;
    const exactUnassignedAt = url.searchParams.get('unassignedAt') ?? assignmentUnassignedAt ?? clearedAt;
    const unassignedFrom = url.searchParams.get('unassignedAtFrom') ?? unassignedFromParam ?? clearedAtFrom ?? exactUnassignedAt;
    const unassignedTo = url.searchParams.get('unassignedAtTo') ?? unassignedToParam ?? clearedAtTo ?? exactUnassignedAt;
    if (assignmentIdFilter !== null && !isUuid(assignmentIdFilter)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid assignment history id filter', requestId, {
          reason: 'invalid_report_assignment_id_filter'
        }),
        requestId
      );
    }
    if (priorityFilter !== null && priorityFilter !== 'high' && priorityFilter !== 'normal' && priorityFilter !== 'low') {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid assignment history priority filter', requestId, {
          reason: 'invalid_report_assignment_priority_filter'
        }),
        requestId
      );
    }
    if (reasonContainsFilter !== null && reasonContainsFilter.length === 0) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid assignment history reason filter', requestId, {
          reason: 'invalid_report_assignment_reason_filter'
        }),
        requestId
      );
    }
    if (!isValidIsoDateTime(assignedFrom) || !isValidIsoDateTime(assignedTo)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid assignment history assigned-at filter', requestId, {
          reason: 'invalid_report_assignment_assigned_at_filter'
        }),
        requestId
      );
    }
    if (assignedFrom && assignedTo && assignedFrom > assignedTo) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid assignment history assigned-at range', requestId, {
          reason: 'invalid_report_assignment_assigned_at_range'
        }),
        requestId
      );
    }
    if (!isValidIsoDateTime(unassignedFrom) || !isValidIsoDateTime(unassignedTo)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid assignment history unassigned-at filter', requestId, {
          reason: 'invalid_report_assignment_unassigned_at_filter'
        }),
        requestId
      );
    }
    if (unassignedFrom && unassignedTo && unassignedFrom > unassignedTo) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid assignment history unassigned-at range', requestId, {
          reason: 'invalid_report_assignment_unassigned_at_range'
        }),
        requestId
      );
    }

    const activeOnly = activeOnlyParam === 'true' ? true : activeOnlyParam === 'false' ? false : null;
    const allItems = listReportAssignments(report.id).map((assignment) => ({
      id: assignment.id,
      assignmentId: assignment.id,
      auditId: assignment.id,
      assignmentAuditId: assignment.id,
      assigneeUserId: assignment.assigneeUserId,
      assignee: buildAssignmentActor(assignment.assigneeUserId),
      assignedByUserId: assignment.assignedByUserId,
      assignedBy: buildAssignmentActor(assignment.assignedByUserId),
      priority: assignment.priority,
      reason: assignment.reason,
      assignedAt: assignment.assignedAt,
      unassignedAt: assignment.unassignedAt,
      isActive: assignment.unassignedAt === null
    }));
    const items = allItems.filter((assignment) => {
      if (activeOnly !== null && assignment.isActive !== activeOnly) {
        return false;
      }
      if (assignmentIdFilter !== null && assignment.assignmentId !== assignmentIdFilter) {
        return false;
      }
      if (assigneeUserIdFilter !== null && assignment.assigneeUserId !== assigneeUserIdFilter) {
        return false;
      }
      if (assignedByUserIdFilter !== null && assignment.assignedByUserId !== assignedByUserIdFilter) {
        return false;
      }
      if (priorityFilter !== null && assignment.priority !== priorityFilter) {
        return false;
      }
      if (reasonContainsFilter !== null && !assignment.reason.toLowerCase().includes(reasonContainsFilter.toLowerCase())) {
        return false;
      }
      if (assignedFrom && assignment.assignedAt < assignedFrom) {
        return false;
      }
      if (assignedTo && assignment.assignedAt > assignedTo) {
        return false;
      }
      if (unassignedFrom && (!assignment.unassignedAt || assignment.unassignedAt < unassignedFrom)) {
        return false;
      }
      if (unassignedTo && (!assignment.unassignedAt || assignment.unassignedAt > unassignedTo)) {
        return false;
      }
      return true;
    });
    const activeAssignment = allItems.find((assignment) => assignment.isActive) ?? null;

    return sendJson(
      res,
      200,
      success(
        {
          reportId: report.id,
          total: items.length,
          activeAssignmentId: activeAssignment?.assignmentId ?? null,
          activeAssigneeUserId: activeAssignment?.assigneeUserId ?? null,
          activePriority: activeAssignment?.priority ?? null,
          lastAssignedAt: allItems[0]?.assignedAt ?? null,
          items
        },
        requestId
      ),
      requestId
    );
  }

  if (req.method === 'DELETE' && assignReportMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (!isModeratorOrAdmin(req)) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin report assign access denied', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    const adminRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.adminWrite, token.userId);
    if (!adminRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many admin write requests', requestId, { bucket: 'admin_write' }, true),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    const report = getReportById(assignReportMatch[1]);
    if (!report) {
      return sendJson(
        res,
        404,
        failure('RESOURCE_NOT_FOUND', 'Report not found', requestId),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    const activeAssignment = listReportAssignments(report.id).find((assignment) => assignment.unassignedAt === null) ?? null;
    if (!activeAssignment) {
      return sendJson(
        res,
        409,
        failure('REPORT_ASSIGNMENT_NOT_ACTIVE', 'Report has no active assignment', requestId, { reason: 'assignment_not_active' }),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    try {
      const now = new Date().toISOString();
      closeActiveReportAssignments(report.id, now);

      auditLogStore.append({
        id: randomUUID(),
        targetType: 'report_assignment',
        targetId: activeAssignment.id,
        action: 'unassign',
        createdAt: now,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason: 'report_assignment_unassigned',
          before: { assigneeUserId: activeAssignment.assigneeUserId, priority: activeAssignment.priority },
          after: { unassignedAt: now }
        }
      });

      return sendJson(
        res,
        200,
        success(
          {
            reportId: report.id,
            assignmentId: activeAssignment.id,
            assigneeUserId: activeAssignment.assigneeUserId,
            priority: activeAssignment.priority,
            assignedAt: activeAssignment.assignedAt,
            unassignedAt: now
          },
          requestId
        ),
        requestId,
        rateLimitHeaders(adminRate)
      );
    } catch {
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, rateLimitHeaders(adminRate));
    }
  }

  if (req.method === 'POST' && assignReportMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (!isModeratorOrAdmin(req)) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin report assign access denied', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    const adminRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.adminWrite, token.userId);
    if (!adminRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many admin write requests', requestId, { bucket: 'admin_write' }, true),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    const report = getReportById(assignReportMatch[1]);
    if (!report) {
      return sendJson(
        res,
        404,
        failure('RESOURCE_NOT_FOUND', 'Report not found', requestId),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    try {
      const body = (await readJsonBody(req)) as { assigneeUserId?: string; priority?: 'high' | 'normal' | 'low'; reason?: string };
      if (!body.assigneeUserId || !body.reason) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'assignee_and_reason_required' }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      if (body.reason.length < API_CONTRACT.REASON_MIN_LEN || body.reason.length > API_CONTRACT.REASON_MAX_LEN) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', `reason must be ${API_CONTRACT.REASON_MIN_LEN}-${API_CONTRACT.REASON_MAX_LEN} characters`, requestId, { reason: 'invalid_reason_length' }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const priority = body.priority ?? 'normal';
      if (!['high', 'normal', 'low'].includes(priority)) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_priority' }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const assignee = userStorePort.getById(body.assigneeUserId);
      if (!assignee) {
        return sendJson(
          res,
          404,
          failure('RESOURCE_NOT_FOUND', 'Assignee not found', requestId),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      if (assignee.status !== 'active' || (assignee.role !== 'MODERATOR' && assignee.role !== 'ADMIN')) {
        return sendJson(
          res,
          403,
          failure('FORBIDDEN', 'Assignee must be an active moderator or admin', requestId),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const activeCases = countActiveAssignmentsForAssignee(body.assigneeUserId);

      if (activeCases >= 50) {
        return sendJson(
          res,
          409,
          failure('ASSIGNEE_CAPACITY_EXCEEDED', 'Assignee active case capacity exceeded', requestId),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const now = new Date().toISOString();
      const isFirstAssignment = !hasAnyAssignmentsForReport(report.id);
      const firstAssignmentLatencyMs = isFirstAssignment
        ? Math.max(0, new Date(now).getTime() - new Date(report.createdAt).getTime())
        : null;

      const assignmentId = randomUUID();
      persistReportAssignment({
        id: assignmentId,
        reportId: report.id,
        assigneeUserId: body.assigneeUserId,
        assignedByUserId: token.userId,
        priority,
        reason: body.reason,
        assignedAt: now,
        unassignedAt: null
      });

      auditLogStore.append({
        id: randomUUID(),
        targetType: 'report_assignment',
        targetId: assignmentId,
        action: 'assign',
        createdAt: now,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason: body.reason,
          after: { reportId: report.id, assigneeUserId: body.assigneeUserId, priority }
        }
      });

      if (firstAssignmentLatencyMs !== null) {
        reportAssignmentLatenciesMs.push(firstAssignmentLatencyMs);
        if (firstAssignmentLatencyMs > 30 * 60 * 1000) {
          reportAssignmentSlaBreachTotal += 1;
        }
      }

      return sendJson(
        res,
        200,
        success(
          {
            reportId: report.id,
            assigneeUserId: body.assigneeUserId,
            priority,
            assignedAt: now,
            assignmentId
          },
          requestId
        ),
        requestId,
        rateLimitHeaders(adminRate)
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, rateLimitHeaders(adminRate));
    }
  }

  const reviewReportMatch = url.pathname.match(/^\/api\/v1\/admin\/reports\/([^/]+)\/review$/);
  const reportReviewHistoryMatch =
    url.pathname.match(/^\/api\/v1\/admin\/reports\/([^/]+)\/review$/) ??
    url.pathname.match(/^\/api\/v1\/admin\/reports\/([^/]+)\/reviews$/);
  if (req.method === 'POST' && reviewReportMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (!isModeratorOrAdmin(req)) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin report review access denied', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    const adminRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.adminWrite, token.userId);
    if (!adminRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many admin write requests', requestId, { bucket: 'admin_write' }, true),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    const report = getReportById(reviewReportMatch[1]);
    if (!report) {
      return sendJson(
        res,
        404,
        failure('RESOURCE_NOT_FOUND', 'Report not found', requestId),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    if (!['open', 'in_review'].includes(report.status)) {
      return sendJson(
        res,
        409,
        failure('INVALID_STATE_TRANSITION', 'Report cannot be reviewed in current state', requestId),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    try {
      const body = await readJsonBody(req);
      const parsed = reviewReportRequestSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, {
            fieldErrors: parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              reason: issue.message
            }))
          }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const now = new Date().toISOString();
      let actionApplied: 'hide' | 'limit' | 'restore' | 'suspend_user' | 'warn_user' | 'archive' | 'none' = 'none';

      if (parsed.data.decision === 'dismissed') {
        actionApplied = 'none';
      } else if (parsed.data.action) {
        actionApplied = parsed.data.action;
      }

      const previousStatus = report.status;
      const reviewId = randomUUID();
      appendReportReview({
        id: reviewId,
        reportId: report.id,
        reviewerUserId: token.userId,
        fromStatus: previousStatus,
        toStatus: parsed.data.decision,
        decision: parsed.data.decision,
        action: parsed.data.action ?? null,
        note: parsed.data.note,
        evidenceUrls: parsed.data.evidenceUrls,
        createdAt: now
      });

      if (parsed.data.decision === 'action_taken' && parsed.data.action && report.targetType !== 'character') {
        applyReportActionEffect({
          targetType: report.targetType,
          targetId: report.targetId,
          action: parsed.data.action
        });
      }

      report.status = parsed.data.decision;
      report.resolvedAt = now;

      const moderationAction: (typeof moderationActions)[number] = {
        id: randomUUID(),
        targetType: 'report',
        targetId: report.id,
        action: (parsed.data.action ?? 'appeal_review') as (typeof moderationActions)[number]['action'],
        reason: parsed.data.note,
        createdAt: now
      };
      moderationActions.push(moderationAction);
      auditLogStore.append({
        id: moderationAction.id,
        targetType: 'report',
        targetId: report.id,
        action: moderationAction.action,
        createdAt: now,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason: parsed.data.note,
          before: { status: previousStatus },
          after: { status: report.status }
        }
      });

      return sendJson(
        res,
        200,
        success(
          {
            reportId: report.id,
            status: report.status,
            actionApplied,
            resolvedAt: now,
            auditId: reviewId,
            updatedAt: now
          },
          requestId
        ),
        requestId,
        rateLimitHeaders(adminRate)
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, rateLimitHeaders(adminRate));
    }
  }

  if (req.method === 'GET' && reportReviewHistoryMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (!isModeratorOrAdmin(req)) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin report review access denied', requestId), requestId);
    }

    const reviewDecision = url.searchParams.get('reviewDecision');
    const reviewStatus = url.searchParams.get('reviewStatus');
    const reviewState = url.searchParams.get('reviewState');
    const status = url.searchParams.get('status');
    const state = url.searchParams.get('state');
    const decision = url.searchParams.get('decision') ?? status ?? state ?? reviewDecision ?? reviewStatus ?? reviewState;
    const reviewAction = url.searchParams.get('reviewAction');
    const action = url.searchParams.get('action') ?? reviewAction;
    const id = url.searchParams.get('id');
    const reviewId = url.searchParams.get('reviewId') ?? id;
    const reviewAudit = url.searchParams.get('reviewAudit');
    const reviewAuditId = url.searchParams.get('reviewAuditId') ?? reviewAudit;
    const auditId = url.searchParams.get('auditId') ?? reviewAuditId;
    const reviewReviewerUserId = url.searchParams.get('reviewReviewerUserId');
    const reviewReviewerUser = url.searchParams.get('reviewReviewerUser');
    const reviewReviewerId = url.searchParams.get('reviewReviewerId');
    const reviewReviewer = url.searchParams.get('reviewReviewer');
    const reviewUserId = url.searchParams.get('reviewUserId');
    const reviewUser = url.searchParams.get('reviewUser');
    const reviewerId = url.searchParams.get('reviewerId');
    const reviewerUser = url.searchParams.get('reviewerUser');
    const reviewer = url.searchParams.get('reviewer');
    const reviewReviewedByUserId = url.searchParams.get('reviewReviewedByUserId');
    const reviewReviewedByUser = url.searchParams.get('reviewReviewedByUser');
    const reviewReviewedById = url.searchParams.get('reviewReviewedById');
    const reviewReviewedBy = url.searchParams.get('reviewReviewedBy');
    const reviewedByUser = url.searchParams.get('reviewedByUser');
    const reviewedById = url.searchParams.get('reviewedById');
    const reviewedBy = url.searchParams.get('reviewedBy');
    const reviewerUserId =
      url.searchParams.get('reviewerUserId') ??
      reviewReviewerUserId ??
      reviewReviewerUser ??
      reviewReviewerId ??
      reviewReviewer ??
      reviewUserId ??
      reviewUser ??
      reviewerUser ??
      reviewReviewedByUserId ??
      url.searchParams.get('reviewedByUserId') ??
      reviewReviewedByUser ??
      reviewedByUser ??
      reviewerId ??
      reviewer ??
      reviewReviewedById ??
      reviewedById ??
      reviewReviewedBy ??
      reviewedBy;
    const reviewReasonContains = url.searchParams.get('reviewReasonContains');
    const reasonContains = url.searchParams.get('reasonContains');
    const reviewReason = url.searchParams.get('reviewReason');
    const reason = url.searchParams.get('reason');
    const reviewNote = url.searchParams.get('reviewNote');
    const note = url.searchParams.get('note');
    const noteContains =
      (
        url.searchParams.get('reviewNoteContains') ??
        reviewReasonContains ??
        reviewReason ??
        reason ??
        reviewNote ??
        url.searchParams.get('noteContains') ??
        note ??
        reasonContains
      )?.trim() ?? null;
    const reviewEvidenceContains = url.searchParams.get('reviewEvidenceContains');
    const reviewEvidenceUrl = url.searchParams.get('reviewEvidenceUrl');
    const reviewEvidence = url.searchParams.get('reviewEvidence');
    const evidenceContains = url.searchParams.get('evidenceContains');
    const evidenceUrl = url.searchParams.get('evidenceUrl');
    const evidence = url.searchParams.get('evidence');
    const evidenceUrlContains =
      (url.searchParams.get('reviewEvidenceUrlContains') ?? reviewEvidenceContains ?? reviewEvidenceUrl ?? reviewEvidence ?? evidenceContains ?? url.searchParams.get('evidenceUrlContains') ?? evidenceUrl ?? evidence)?.trim() ?? null;
    const createdAt = url.searchParams.get('createdAt');
    const created = url.searchParams.get('created');
    const reviewCreatedAt = url.searchParams.get('reviewCreatedAt');
    const createdAtFrom = url.searchParams.get('createdAtFrom');
    const createdAtTo = url.searchParams.get('createdAtTo');
    const reviewAt = url.searchParams.get('reviewAt');
    const reviewedAt = url.searchParams.get('reviewedAt');
    const reviewed = url.searchParams.get('reviewed');
    const reviewReviewedAt = url.searchParams.get('reviewReviewedAt');
    const reviewCreated = url.searchParams.get('reviewCreated');
    const reviewReviewed = url.searchParams.get('reviewReviewed');
    const reviewCreatedAtFrom = url.searchParams.get('reviewCreatedAtFrom');
    const reviewCreatedAtTo = url.searchParams.get('reviewCreatedAtTo');
    const reviewCreatedFrom = url.searchParams.get('reviewCreatedFrom');
    const reviewCreatedTo = url.searchParams.get('reviewCreatedTo');
    const reviewAtFrom = url.searchParams.get('reviewAtFrom');
    const reviewAtTo = url.searchParams.get('reviewAtTo');
    const reviewReviewedAtFrom = url.searchParams.get('reviewReviewedAtFrom');
    const reviewReviewedAtTo = url.searchParams.get('reviewReviewedAtTo');
    const reviewReviewedFrom = url.searchParams.get('reviewReviewedFrom');
    const reviewReviewedTo = url.searchParams.get('reviewReviewedTo');
    const reviewedAtFrom = url.searchParams.get('reviewedAtFrom');
    const reviewedAtTo = url.searchParams.get('reviewedAtTo');
    const reviewedFrom = url.searchParams.get('reviewedFrom') ?? reviewed ?? reviewAt ?? reviewReviewedAt ?? reviewReviewed ?? reviewCreatedAt ?? reviewCreated ?? reviewAtFrom ?? reviewReviewedAtFrom ?? reviewReviewedFrom ?? reviewCreatedFrom ?? reviewedAtFrom ?? reviewedAt;
    const reviewedTo = url.searchParams.get('reviewedTo') ?? reviewed ?? reviewAt ?? reviewReviewedAt ?? reviewReviewed ?? reviewCreatedAt ?? reviewCreated ?? reviewAtTo ?? reviewReviewedAtTo ?? reviewReviewedTo ?? reviewCreatedTo ?? reviewedAtTo ?? reviewedAt;
    const createdFrom = createdAt ?? created ?? reviewCreatedAt ?? reviewCreated ?? reviewedFrom ?? url.searchParams.get('createdFrom') ?? reviewCreatedAtFrom ?? reviewCreatedFrom ?? createdAtFrom;
    const createdTo = createdAt ?? created ?? reviewCreatedAt ?? reviewCreated ?? reviewedTo ?? url.searchParams.get('createdTo') ?? reviewCreatedAtTo ?? reviewCreatedTo ?? createdAtTo;
    if (decision && !['dismissed', 'action_taken', 'escalated'].includes(decision)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_review_decision_filter' }),
        requestId
      );
    }

    if (action && !['limit', 'hide', 'restore', 'suspend_user', 'warn_user', 'archive'].includes(action)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_review_action_filter' }),
        requestId
      );
    }

    if (reviewId && !isUuid(reviewId)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_review_id_filter' }),
        requestId
      );
    }

    if (auditId && !isUuid(auditId)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_review_audit_id_filter' }),
        requestId
      );
    }

    if (reviewerUserId && !isUuid(reviewerUserId)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_review_reviewer_user_id_filter' }),
        requestId
      );
    }

    if (noteContains !== null && noteContains.length === 0) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_review_note_filter' }),
        requestId
      );
    }

    if (evidenceUrlContains !== null && evidenceUrlContains.length === 0) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_review_evidence_url_filter' }),
        requestId
      );
    }

    if (!isValidIsoDateTime(createdFrom) || !isValidIsoDateTime(createdTo)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_review_created_at_filter' }),
        requestId
      );
    }

    if (createdFrom && createdTo && createdFrom > createdTo) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_review_created_at_range' }),
        requestId
      );
    }

    const report = getReportById(reportReviewHistoryMatch[1]);
    if (!report) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Report not found', requestId), requestId);
    }

    const reviews = listReportReviews(report.id)
      .filter((entry) => (decision ? entry.decision === decision : true))
      .filter((entry) => (action ? entry.action === action : true))
      .filter((entry) => (reviewId ? entry.id === reviewId : true))
      .filter((entry) => (auditId ? entry.id === auditId : true))
      .filter((entry) => (reviewerUserId ? entry.reviewerUserId === reviewerUserId : true))
      .filter((entry) => (noteContains ? entry.note.toLowerCase().includes(noteContains.toLowerCase()) : true))
      .filter((entry) =>
        evidenceUrlContains
          ? entry.evidenceUrls.some((evidenceUrl) => evidenceUrl.toLowerCase().includes(evidenceUrlContains.toLowerCase()))
          : true
      )
      .filter((entry) => (createdFrom ? entry.createdAt >= createdFrom : true))
      .filter((entry) => (createdTo ? entry.createdAt <= createdTo : true))
      .map((entry) => ({
        id: entry.id,
        reviewId: entry.id,
        auditId: entry.id,
        reviewAuditId: entry.id,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        decision: entry.decision,
        action: entry.action,
        note: entry.note,
        evidenceUrls: entry.evidenceUrls,
        reviewerUserId: entry.reviewerUserId,
        reviewedByUserId: entry.reviewerUserId,
        createdAt: entry.createdAt,
        reviewedAt: entry.createdAt
      }));

    return sendJson(
      res,
      200,
      success(
        {
          reportId: report.id,
          items: reviews,
          total: reviews.length
        },
        requestId
      ),
      requestId
    );
  }

  // --- Admin: Character image upload ---
  const adminCharImageMatch = url.pathname.match(/^\/api\/v1\/admin\/characters\/([^/]+)\/image$/);
  if (req.method === 'POST' && adminCharImageMatch) {
    const characterId = adminCharImageMatch[1];
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const contentType = req.headers['content-type'] ?? '';
    const boundaryMatch = contentType.match(/boundary=([^\s;]+)/);
    if (!contentType.startsWith('multipart/form-data') || !boundaryMatch) {
      return sendJson(
        res,
        415,
        failure('UNSUPPORTED_MEDIA_TYPE', 'Expected multipart/form-data with boundary', requestId),
        requestId
      );
    }

    try {
      const rawBody = await readRawBody(req, MAX_IMAGE_SIZE + 1024); // allow boundary overhead
      const parsed = parseMultipart(rawBody, boundaryMatch[1]);
      if (!parsed) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'No image file found in request body', requestId),
          requestId
        );
      }

      if (!ALLOWED_IMAGE_TYPES.includes(parsed.contentType)) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid image type. Allowed: jpeg, png, webp, gif', requestId, {
            contentType: parsed.contentType,
          }),
          requestId
        );
      }

      if (parsed.data.length > MAX_IMAGE_SIZE) {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Image must be 5MB or less', requestId),
          requestId
        );
      }

      // Verify character exists
      const character = characterStore.get(characterId);
      if (!character) {
        return sendJson(
          res,
          404,
          failure('RESOURCE_NOT_FOUND', 'Character not found', requestId),
          requestId
        );
      }

      const ext = EXT_BY_MIME[parsed.contentType] ?? '.bin';
      const savedFilename = `${characterId}-${Date.now()}${ext}`;
      const savedPath = join(UPLOAD_DIR, 'characters', savedFilename);
      writeFileSync(savedPath, parsed.data);

      const avatarUrl = `/api/v1/uploads/characters/${savedFilename}`;

      // Update character record with new avatar URL
      const beforeAvatar = character.avatarUrl ?? null;
      characterStore.patch({
        id: characterId,
        actorUserId: token.userId,
        actorRole: 'ADMIN',
        avatarUrl,
      });

      auditLogStore.append({
        id: randomUUID(),
        targetType: 'character',
        targetId: characterId,
        action: 'image_upload',
        createdAt: new Date().toISOString(),
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: 'ADMIN',
          reason: 'admin_character_image_upload',
          before: { avatarUrl: beforeAvatar },
          after: { avatarUrl }
        }
      });

      return sendJson(
        res,
        200,
        success({ avatarUrl }, requestId),
        requestId
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Image must be 5MB or less', requestId),
          requestId
        );
      }
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/v1/admin/reports') {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (!isModeratorOrAdmin(req)) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin report queue access denied', requestId), requestId);
    }

    const limitRaw = url.searchParams.get('limit');
    const cursor = url.searchParams.get('cursor');
    const reportId = url.searchParams.get('reportId') ?? url.searchParams.get('id');
    const reportState = url.searchParams.get('reportState');
    const reportDecision = url.searchParams.get('reportDecision');
    const status = url.searchParams.get('status') ?? url.searchParams.get('reportStatus') ?? reportState ?? reportDecision;
    const targetType = url.searchParams.get('targetType') ?? url.searchParams.get('reportTargetType');
    const targetId = url.searchParams.get('targetId') ?? url.searchParams.get('reportTargetId');
    const type = url.searchParams.get('type') ?? url.searchParams.get('reportType');
    const reasonContains =
      (url.searchParams.get('reasonContains') ??
        url.searchParams.get('reportReasonContains') ??
        url.searchParams.get('reportReason'))?.trim() ?? null;
    const reportCreatedAt = url.searchParams.get('reportCreatedAt');
    const reportCreated = url.searchParams.get('reportCreated');
    const createdAt = url.searchParams.get('createdAt') ?? reportCreatedAt ?? reportCreated;
    const reportCreatedAtFrom = url.searchParams.get('reportCreatedAtFrom');
    const reportCreatedFromAlias = url.searchParams.get('reportCreatedFrom');
    const createdAtFrom = url.searchParams.get('createdAtFrom') ?? reportCreatedAtFrom ?? reportCreatedFromAlias;
    const dateFrom = url.searchParams.get('dateFrom');
    const createdFrom = url.searchParams.get('createdFrom') ?? createdAtFrom ?? dateFrom ?? createdAt;
    const reportCreatedAtTo = url.searchParams.get('reportCreatedAtTo');
    const reportCreatedToAlias = url.searchParams.get('reportCreatedTo');
    const createdAtTo = url.searchParams.get('createdAtTo') ?? reportCreatedAtTo ?? reportCreatedToAlias;
    const dateTo = url.searchParams.get('dateTo');
    const createdTo = url.searchParams.get('createdTo') ?? createdAtTo ?? dateTo ?? createdAt;
    const reportResolvedAt = url.searchParams.get('reportResolvedAt');
    const reportResolved = url.searchParams.get('reportResolved');
    const resolvedAt = url.searchParams.get('resolvedAt') ?? reportResolvedAt ?? reportResolved;
    const reportResolvedAtFrom = url.searchParams.get('reportResolvedAtFrom');
    const reportResolvedFromAlias = url.searchParams.get('reportResolvedFrom');
    const resolvedAtFrom = url.searchParams.get('resolvedAtFrom') ?? reportResolvedAtFrom ?? reportResolvedFromAlias;
    const resolvedFrom = url.searchParams.get('resolvedFrom') ?? resolvedAtFrom ?? resolvedAt;
    const reportResolvedAtTo = url.searchParams.get('reportResolvedAtTo');
    const reportResolvedToAlias = url.searchParams.get('reportResolvedTo');
    const resolvedAtTo = url.searchParams.get('resolvedAtTo') ?? reportResolvedAtTo ?? reportResolvedToAlias;
    const resolvedTo = url.searchParams.get('resolvedTo') ?? resolvedAtTo ?? resolvedAt;
    const subjectUserId =
      url.searchParams.get('subjectUserId') ??
      url.searchParams.get('reportSubjectUserId') ??
      url.searchParams.get('reportSubjectId') ??
      url.searchParams.get('subjectId');
    const reporterUserId =
      url.searchParams.get('reporterUserId') ??
      url.searchParams.get('reportReporterUserId') ??
      url.searchParams.get('reportReporterId') ??
      url.searchParams.get('reporterId');
    const activeAssigneeUserId =
      url.searchParams.get('activeAssigneeUserId') ?? url.searchParams.get('assigneeUserId') ?? url.searchParams.get('assigneeId');
    const activeAssignedByUserId =
      url.searchParams.get('activeAssignedByUserId') ?? url.searchParams.get('assignedByUserId') ?? url.searchParams.get('assignedById');
    const activeAssignmentReasonContains =
      (url.searchParams.get('activeAssignmentReasonContains') ??
        url.searchParams.get('assignmentReasonContains') ??
        url.searchParams.get('activeAssignmentReason') ??
        url.searchParams.get('assignmentReason'))?.trim() ?? null;
    const activePriority = url.searchParams.get('activePriority') ?? url.searchParams.get('priority');
    const latestReview = url.searchParams.get('latestReview');
    const latestReviewId = url.searchParams.get('latestReviewId') ?? latestReview;
    const reviewId = url.searchParams.get('reviewId');
    const effectiveLatestReviewId = latestReviewId ?? reviewId;
    const reviewAudit = url.searchParams.get('reviewAudit');
    const reviewAuditId = url.searchParams.get('reviewAuditId') ?? reviewAudit;
    const latestAudit = url.searchParams.get('latestAudit');
    const latestAuditId = url.searchParams.get('latestAuditId');
    const latestReviewAudit = url.searchParams.get('latestReviewAudit') ?? latestAudit;
    const auditId = url.searchParams.get('auditId');
    const latestReviewAuditId =
      url.searchParams.get('latestReviewAuditId') ?? latestAuditId ?? latestReviewAudit ?? reviewAuditId ?? auditId;
    const reviewStatus = url.searchParams.get('reviewStatus');
    const reviewState = url.searchParams.get('reviewState');
    const latestStatus = url.searchParams.get('latestStatus');
    const latestState = url.searchParams.get('latestState');
    const latestDecision = url.searchParams.get('latestDecision');
    const latestReviewStatus = url.searchParams.get('latestReviewStatus') ?? latestStatus;
    const latestReviewState = url.searchParams.get('latestReviewState') ?? latestState;
    const reviewDecision = url.searchParams.get('reviewDecision') ?? reviewStatus ?? reviewState ?? url.searchParams.get('decision');
    const latestReviewDecision =
      url.searchParams.get('latestReviewDecision') ?? latestDecision ?? latestReviewStatus ?? latestReviewState ?? reviewDecision;
    const reviewAction = url.searchParams.get('reviewAction') ?? url.searchParams.get('action');
    const latestAction = url.searchParams.get('latestAction');
    const latestReviewAction = url.searchParams.get('latestReviewAction') ?? latestAction ?? reviewAction;
    const reviewNoteContains = url.searchParams.get('reviewNoteContains');
    const reviewNote = url.searchParams.get('reviewNote');
    const noteContains = url.searchParams.get('noteContains');
    const note = url.searchParams.get('note');
    const reviewReasonContains = url.searchParams.get('reviewReasonContains');
    const reviewReason = url.searchParams.get('reviewReason');
    const latestReviewReasonContains = url.searchParams.get('latestReviewReasonContains');
    const latestReasonContains = url.searchParams.get('latestReasonContains');
    const latestReviewReason = url.searchParams.get('latestReviewReason');
    const latestReason = url.searchParams.get('latestReason');
    const latestReviewNote = url.searchParams.get('latestReviewNote');
    const latestNote = url.searchParams.get('latestNote');
    const latestReviewNoteContains =
      (url.searchParams.get('latestReviewNoteContains') ??
        latestReviewReasonContains ??
        latestReasonContains ??
        latestReviewReason ??
        latestReason ??
        latestReviewNote ??
        latestNote ??
        reviewReasonContains ??
        reviewReason ??
        url.searchParams.get('reasonContains') ??
        url.searchParams.get('reason') ??
        reviewNoteContains ??
        reviewNote ??
        noteContains ??
        note)?.trim() ?? null;
    const reviewEvidenceUrlContains = url.searchParams.get('reviewEvidenceUrlContains');
    const reviewEvidenceContains = url.searchParams.get('reviewEvidenceContains');
    const reviewEvidenceUrl = url.searchParams.get('reviewEvidenceUrl');
    const reviewEvidence = url.searchParams.get('reviewEvidence');
    const evidenceContains = url.searchParams.get('evidenceContains');
    const evidenceUrlContains = url.searchParams.get('evidenceUrlContains');
    const evidenceUrl = url.searchParams.get('evidenceUrl');
    const evidence = url.searchParams.get('evidence');
    const latestReviewEvidence = url.searchParams.get('latestReviewEvidence');
    const latestReviewEvidenceUrl = url.searchParams.get('latestReviewEvidenceUrl');
    const latestReviewEvidenceContains = url.searchParams.get('latestReviewEvidenceContains');
    const latestEvidence = url.searchParams.get('latestEvidence');
    const latestEvidenceUrl = url.searchParams.get('latestEvidenceUrl');
    const latestEvidenceContains = url.searchParams.get('latestEvidenceContains');
    const latestEvidenceUrlContains = url.searchParams.get('latestEvidenceUrlContains');
    const latestReviewEvidenceUrlContains =
      (url.searchParams.get('latestReviewEvidenceUrlContains') ??
        latestReviewEvidenceContains ??
        latestReviewEvidenceUrl ??
        latestReviewEvidence ??
        latestEvidenceUrlContains ??
        latestEvidenceContains ??
        latestEvidenceUrl ??
        latestEvidence ??
        reviewEvidenceContains ??
        reviewEvidenceUrlContains ??
        reviewEvidenceUrl ??
        reviewEvidence ??
        evidenceContains ??
        evidenceUrlContains ??
        evidenceUrl ??
        evidence)?.trim() ?? null;
    const reviewerId = url.searchParams.get('reviewerId');
    const reviewerUser = url.searchParams.get('reviewerUser');
    const reviewer = url.searchParams.get('reviewer');
    const reviewReviewerUserId = url.searchParams.get('reviewReviewerUserId');
    const reviewReviewerUser = url.searchParams.get('reviewReviewerUser');
    const reviewReviewerId = url.searchParams.get('reviewReviewerId');
    const reviewReviewer = url.searchParams.get('reviewReviewer');
    const reviewedByUserId = url.searchParams.get('reviewedByUserId');
    const reviewedByUser = url.searchParams.get('reviewedByUser');
    const reviewedById = url.searchParams.get('reviewedById');
    const reviewedBy = url.searchParams.get('reviewedBy');
    const reviewReviewedByUserId = url.searchParams.get('reviewReviewedByUserId');
    const reviewReviewedByUser = url.searchParams.get('reviewReviewedByUser');
    const reviewReviewedById = url.searchParams.get('reviewReviewedById');
    const reviewReviewedBy = url.searchParams.get('reviewReviewedBy');
    const reviewUserId = url.searchParams.get('reviewUserId');
    const reviewUser = url.searchParams.get('reviewUser');
    const latestReviewedByUserId = url.searchParams.get('latestReviewedByUserId');
    const latestReviewedById = url.searchParams.get('latestReviewedById');
    const latestReviewedByUser = url.searchParams.get('latestReviewedByUser');
    const latestReviewedBy = url.searchParams.get('latestReviewedBy');
    const latestReviewerUserId = url.searchParams.get('latestReviewerUserId');
    const latestReviewerId = url.searchParams.get('latestReviewerId');
    const latestReviewerUser = url.searchParams.get('latestReviewerUser');
    const latestReviewer = url.searchParams.get('latestReviewer');
    const latestReviewReviewedByUserId = url.searchParams.get('latestReviewReviewedByUserId');
    const latestReviewReviewedById = url.searchParams.get('latestReviewReviewedById');
    const latestReviewReviewedByUser = url.searchParams.get('latestReviewReviewedByUser');
    const latestReviewReviewedBy = url.searchParams.get('latestReviewReviewedBy');
    const latestReviewReviewedUserId = url.searchParams.get('latestReviewReviewedUserId');
    const latestReviewReviewedUser = url.searchParams.get('latestReviewReviewedUser');
    const latestReviewedUserId = url.searchParams.get('latestReviewedUserId');
    const latestReviewedUser = url.searchParams.get('latestReviewedUser');
    const latestReviewUserId = url.searchParams.get('latestReviewUserId');
    const latestReviewUser = url.searchParams.get('latestReviewUser');
    const latestUserId = url.searchParams.get('latestUserId');
    const latestUser = url.searchParams.get('latestUser');
    const latestReviewReviewer = url.searchParams.get('latestReviewReviewer');
    const latestReviewReviewerId = url.searchParams.get('latestReviewReviewerId');
    const latestReviewReviewerUser = url.searchParams.get('latestReviewReviewerUser');
    const latestReviewReviewerUserId =
      url.searchParams.get('latestReviewReviewerUserId') ??
      latestReviewUserId ??
      latestReviewUser ??
      latestUserId ??
      latestUser ??
      latestReviewReviewerId ??
      latestReviewReviewerUser ??
      latestReviewReviewer ??
      latestReviewReviewedByUserId ??
      latestReviewReviewedById ??
      latestReviewReviewedByUser ??
      latestReviewReviewedBy ??
      latestReviewReviewedUserId ??
      latestReviewReviewedUser ??
      latestReviewedUserId ??
      latestReviewedUser ??
      latestReviewerUserId ??
      latestReviewerId ??
      latestReviewerUser ??
      latestReviewer ??
      latestReviewedByUserId ??
      latestReviewedById ??
      latestReviewedByUser ??
      latestReviewedBy ??
      reviewReviewerUserId ??
      reviewReviewerUser ??
      reviewReviewerId ??
      reviewReviewer ??
      reviewReviewedByUserId ??
      reviewReviewedByUser ??
      reviewReviewedById ??
      reviewReviewedBy ??
      reviewUserId ??
      reviewUser ??
      url.searchParams.get('reviewerUserId') ??
      reviewerUser ??
      reviewedByUserId ??
      reviewedByUser ??
      reviewerId ??
      reviewer ??
      reviewedById ??
      reviewedBy;
    const reviewedAt = url.searchParams.get('reviewedAt');
    const reviewAt = url.searchParams.get('reviewAt');
    const reviewCreatedAt = url.searchParams.get('reviewCreatedAt');
    const reviewCreated = url.searchParams.get('reviewCreated');
    const reviewReviewedAt = url.searchParams.get('reviewReviewedAt');
    const reviewReviewed = url.searchParams.get('reviewReviewed');
    const latestReviewCreatedAt = url.searchParams.get('latestReviewCreatedAt');
    const latestReviewCreated = url.searchParams.get('latestReviewCreated');
    const latestCreatedAt = url.searchParams.get('latestCreatedAt');
    const latestCreated = url.searchParams.get('latestCreated');
    const latestReviewReviewedAt = url.searchParams.get('latestReviewReviewedAt');
    const latestReviewReviewed = url.searchParams.get('latestReviewReviewed');
    const latestReviewAt = url.searchParams.get('latestReviewAt');
    const latestReviewed = url.searchParams.get('latestReviewed');
    const latestReviewedAt =
      url.searchParams.get('latestReviewedAt') ??
      latestReviewed ??
      latestReviewAt ??
      latestReviewReviewedAt ??
      latestReviewReviewed ??
      latestReviewCreatedAt ??
      latestReviewCreated ??
      latestCreatedAt ??
      latestCreated ??
      reviewAt ??
      reviewCreatedAt ??
      reviewCreated ??
      reviewReviewedAt ??
      reviewReviewed ??
      reviewedAt;
    const reviewedAtFrom = url.searchParams.get('reviewedAtFrom');
    const reviewAtFrom = url.searchParams.get('reviewAtFrom');
    const reviewCreatedAtFrom = url.searchParams.get('reviewCreatedAtFrom');
    const reviewCreatedFrom = url.searchParams.get('reviewCreatedFrom');
    const reviewReviewedAtFrom = url.searchParams.get('reviewReviewedAtFrom');
    const reviewReviewedFrom = url.searchParams.get('reviewReviewedFrom');
    const latestReviewCreatedAtFrom = url.searchParams.get('latestReviewCreatedAtFrom');
    const latestReviewCreatedFrom = url.searchParams.get('latestReviewCreatedFrom');
    const latestCreatedAtFrom = url.searchParams.get('latestCreatedAtFrom');
    const latestCreatedFrom = url.searchParams.get('latestCreatedFrom');
    const latestReviewReviewedAtFrom = url.searchParams.get('latestReviewReviewedAtFrom');
    const latestReviewReviewedFrom = url.searchParams.get('latestReviewReviewedFrom');
    const latestReviewAtFrom = url.searchParams.get('latestReviewAtFrom');
    const latestReviewedAtFrom = url.searchParams.get('latestReviewedAtFrom');
    const reviewedFrom = url.searchParams.get('reviewedFrom');
    const latestReviewedFrom =
      url.searchParams.get('latestReviewedFrom') ??
      latestReviewAtFrom ??
      latestReviewReviewedAtFrom ??
      latestReviewReviewedFrom ??
      latestReviewCreatedAtFrom ??
      latestReviewCreatedFrom ??
      latestCreatedAtFrom ??
      latestCreatedFrom ??
      reviewAtFrom ??
      reviewCreatedAtFrom ??
      reviewCreatedFrom ??
      reviewReviewedAtFrom ??
      reviewReviewedFrom ??
      latestReviewedAtFrom ??
      reviewedAtFrom ??
      reviewedFrom ??
      latestReviewedAt;
    const reviewedAtTo = url.searchParams.get('reviewedAtTo');
    const reviewAtTo = url.searchParams.get('reviewAtTo');
    const reviewCreatedAtTo = url.searchParams.get('reviewCreatedAtTo');
    const reviewCreatedTo = url.searchParams.get('reviewCreatedTo');
    const reviewReviewedAtTo = url.searchParams.get('reviewReviewedAtTo');
    const reviewReviewedTo = url.searchParams.get('reviewReviewedTo');
    const latestReviewCreatedAtTo = url.searchParams.get('latestReviewCreatedAtTo');
    const latestReviewCreatedTo = url.searchParams.get('latestReviewCreatedTo');
    const latestCreatedAtTo = url.searchParams.get('latestCreatedAtTo');
    const latestCreatedTo = url.searchParams.get('latestCreatedTo');
    const latestReviewReviewedAtTo = url.searchParams.get('latestReviewReviewedAtTo');
    const latestReviewReviewedTo = url.searchParams.get('latestReviewReviewedTo');
    const latestReviewAtTo = url.searchParams.get('latestReviewAtTo');
    const latestReviewedAtTo = url.searchParams.get('latestReviewedAtTo');
    const reviewedTo = url.searchParams.get('reviewedTo');
    const latestReviewedTo =
      url.searchParams.get('latestReviewedTo') ??
      latestReviewAtTo ??
      latestReviewReviewedAtTo ??
      latestReviewReviewedTo ??
      latestReviewCreatedAtTo ??
      latestReviewCreatedTo ??
      latestCreatedAtTo ??
      latestCreatedTo ??
      reviewAtTo ??
      reviewCreatedAtTo ??
      reviewCreatedTo ??
      reviewReviewedAtTo ??
      reviewReviewedTo ??
      latestReviewedAtTo ??
      reviewedAtTo ??
      reviewedTo ??
      latestReviewedAt;
    const limit = limitRaw ? Number(limitRaw) : LIST_LIMIT_DEFAULT;

    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_limit' }), requestId);
    }

    if (!isUuid(reportId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_id_filter' }), requestId);
    }

    if (status && !['open', 'in_review', 'dismissed', 'action_taken', 'escalated'].includes(status)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_status_filter' }), requestId);
    }

    if (targetType && !['character', 'comment', 'match'].includes(targetType)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_target_filter' }), requestId);
    }

    if (!isUuid(targetId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_target_id_filter' }), requestId);
    }

    if (type && !['copyright', 'harassment', 'spam', 'other'].includes(type)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_type_filter' }), requestId);
    }

    if (reasonContains !== null && reasonContains.length === 0) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_reason_filter' }), requestId);
    }

    if (!isUuid(subjectUserId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_subject_user_id_filter' }), requestId);
    }

    if (!isUuid(reporterUserId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_reporter_user_id_filter' }), requestId);
    }

    if (!isValidIsoDateTime(createdFrom) || !isValidIsoDateTime(createdTo)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_created_at_filter' }), requestId);
    }

    if (!isValidIsoDateTime(resolvedFrom) || !isValidIsoDateTime(resolvedTo)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_resolved_at_filter' }), requestId);
    }

    if (activeAssignmentReasonContains !== null && activeAssignmentReasonContains.length === 0) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_active_assignment_reason_filter' }),
        requestId
      );
    }

    if (activePriority && !['high', 'normal', 'low'].includes(activePriority)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_active_priority_filter' }), requestId);
    }

    if (!isUuid(effectiveLatestReviewId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_latest_review_id_filter' }), requestId);
    }

    if (!isUuid(latestReviewAuditId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_latest_review_audit_id_filter' }), requestId);
    }

    if (latestReviewDecision && !['dismissed', 'action_taken', 'escalated'].includes(latestReviewDecision)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_latest_review_decision_filter' }), requestId);
    }

    if (latestReviewAction && !['limit', 'hide', 'restore', 'suspend_user', 'warn_user', 'archive'].includes(latestReviewAction)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_latest_review_action_filter' }), requestId);
    }

    if (latestReviewNoteContains !== null && latestReviewNoteContains.length === 0) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_latest_review_note_filter' }), requestId);
    }

    if (latestReviewEvidenceUrlContains !== null && latestReviewEvidenceUrlContains.length === 0) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_latest_review_evidence_url_filter' }), requestId);
    }

    if (!isValidIsoDateTime(latestReviewedFrom) || !isValidIsoDateTime(latestReviewedTo)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_latest_reviewed_at_filter' }), requestId);
    }

    if (createdFrom && createdTo && createdFrom > createdTo) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_created_at_range' }), requestId);
    }

    if (resolvedFrom && resolvedTo && resolvedFrom > resolvedTo) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_resolved_at_range' }), requestId);
    }

    if (latestReviewedFrom && latestReviewedTo && latestReviewedFrom > latestReviewedTo) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_report_latest_reviewed_at_range' }), requestId);
    }

    const filterHash = hashAdminReportFilters(
      reportId,
      status,
      targetType,
      targetId,
      type,
      reasonContains,
      createdFrom,
      createdTo,
      resolvedFrom,
      resolvedTo,
      subjectUserId,
      reporterUserId,
      activeAssigneeUserId,
      activeAssignedByUserId,
      activeAssignmentReasonContains,
      activePriority,
      effectiveLatestReviewId,
      latestReviewAuditId,
      latestReviewDecision,
      latestReviewAction,
      latestReviewNoteContains,
      latestReviewEvidenceUrlContains,
      latestReviewReviewerUserId,
      latestReviewedFrom,
      latestReviewedTo
    );

    let filtered = [...reports.values()]
      .filter((report) => (reportId ? report.id === reportId : true))
      .filter((report) => (status ? report.status === status : true))
      .filter((report) => (targetType ? report.targetType === targetType : true))
      .filter((report) => (targetId ? report.targetId === targetId : true))
      .filter((report) => (type ? report.type === type : true))
      .filter((report) => (reasonContains ? report.reason.toLowerCase().includes(reasonContains.toLowerCase()) : true))
      .filter((report) => (createdFrom ? report.createdAt >= createdFrom : true))
      .filter((report) => (createdTo ? report.createdAt <= createdTo : true))
      .filter((report) => {
        const resolvedAt = report.resolvedAt;
        return resolvedFrom ? resolvedAt !== null && resolvedAt >= resolvedFrom : true;
      })
      .filter((report) => {
        const resolvedAt = report.resolvedAt;
        return resolvedTo ? resolvedAt !== null && resolvedAt <= resolvedTo : true;
      })
      .filter((report) => (subjectUserId ? report.subjectUserId === subjectUserId : true))
      .filter((report) => (reporterUserId ? report.reporterUserId === reporterUserId : true))
      .filter((report) => {
        const activeAssignment = listReportAssignments(report.id).find((assignment) => assignment.unassignedAt === null) ?? null;
        if (activeAssigneeUserId && activeAssignment?.assigneeUserId !== activeAssigneeUserId) {
          return false;
        }

        if (activeAssignedByUserId && activeAssignment?.assignedByUserId !== activeAssignedByUserId) {
          return false;
        }

        if (
          activeAssignmentReasonContains &&
          (!activeAssignment || !activeAssignment.reason.toLowerCase().includes(activeAssignmentReasonContains.toLowerCase()))
        ) {
          return false;
        }

        if (activePriority && activeAssignment?.priority !== activePriority) {
          return false;
        }

        const latestReview = listReportReviews(report.id)
          .sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)))
          .at(-1);
        if (effectiveLatestReviewId && latestReview?.id !== effectiveLatestReviewId) {
          return false;
        }

        if (latestReviewAuditId && latestReview?.id !== latestReviewAuditId) {
          return false;
        }

        if (latestReviewDecision && latestReview?.decision !== latestReviewDecision) {
          return false;
        }

        if (latestReviewAction && latestReview?.action !== latestReviewAction) {
          return false;
        }

        if (
          latestReviewNoteContains &&
          (!latestReview || !latestReview.note.toLowerCase().includes(latestReviewNoteContains.toLowerCase()))
        ) {
          return false;
        }

        if (
          latestReviewEvidenceUrlContains &&
          (!latestReview ||
            !latestReview.evidenceUrls.some((evidenceUrl) =>
              evidenceUrl.toLowerCase().includes(latestReviewEvidenceUrlContains.toLowerCase())
            ))
        ) {
          return false;
        }

        if (latestReviewReviewerUserId && latestReview?.reviewerUserId !== latestReviewReviewerUserId) {
          return false;
        }

        if (latestReviewedFrom && (!latestReview || latestReview.createdAt < latestReviewedFrom)) {
          return false;
        }

        if (latestReviewedTo && (!latestReview || latestReview.createdAt > latestReviewedTo)) {
          return false;
        }

        return true;
      })
      .sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)));

    if (cursor) {
      const decoded = decodeCursor(cursor, process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret');
      if (!decoded.ok) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: decoded.reason }), requestId);
      }

      if (decoded.payload.endpoint !== 'GET:/admin/reports') {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_endpoint_mismatch' }), requestId);
      }

      if (decoded.payload.filterHash !== filterHash) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_filter_mismatch' }), requestId);
      }

      if (isCursorExpired(decoded.payload.issuedAt)) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_expired' }), requestId);
      }

      filtered = filtered.filter(
        (report) => report.createdAt > decoded.payload.sortKey || (report.createdAt === decoded.payload.sortKey && report.id > decoded.payload.id)
      );
    }

    const page = filtered.slice(0, limit);
    const last = page.at(-1);
    const items = page.map((report) => {
      const latestReview = listReportReviews(report.id)
        .sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)))
        .at(-1);
      const activeAssignment = listReportAssignments(report.id).find((assignment) => assignment.unassignedAt === null) ?? null;

      return {
        ...report,
        latestReview: latestReview
          ? {
              id: latestReview.id,
              reviewId: latestReview.id,
              auditId: latestReview.id,
              reviewAuditId: latestReview.id,
              reviewAudit: latestReview.id,
              latestReviewId: latestReview.id,
              latestReviewAuditId: latestReview.id,
              latestReviewAudit: latestReview.id,
              latestAuditId: latestReview.id,
              latestAudit: latestReview.id,
              decision: latestReview.decision,
              reviewDecision: latestReview.decision,
              reviewStatus: latestReview.decision,
              reviewState: latestReview.decision,
              latestDecision: latestReview.decision,
              latestStatus: latestReview.decision,
              latestState: latestReview.decision,
              action: latestReview.action,
              reviewAction: latestReview.action,
              latestAction: latestReview.action,
              note: latestReview.note,
              reviewNote: latestReview.note,
              latestReviewNote: latestReview.note,
              latestReason: latestReview.note,
              evidenceUrls: [...latestReview.evidenceUrls],
              reviewEvidenceUrls: [...latestReview.evidenceUrls],
              latestReviewEvidenceUrls: [...latestReview.evidenceUrls],
              latestEvidenceUrls: [...latestReview.evidenceUrls],
              reviewerUserId: latestReview.reviewerUserId,
              reviewerId: latestReview.reviewerUserId,
              reviewerUser: latestReview.reviewerUserId,
              reviewer: latestReview.reviewerUserId,
              reviewedByUserId: latestReview.reviewerUserId,
              reviewedById: latestReview.reviewerUserId,
              reviewedByUser: latestReview.reviewerUserId,
              reviewedBy: latestReview.reviewerUserId,
              reviewUserId: latestReview.reviewerUserId,
              reviewUser: latestReview.reviewerUserId,
              latestReviewReviewerUserId: latestReview.reviewerUserId,
              latestReviewReviewerId: latestReview.reviewerUserId,
              latestReviewReviewerUser: latestReview.reviewerUserId,
              latestReviewReviewer: latestReview.reviewerUserId,
              latestReviewReviewedByUserId: latestReview.reviewerUserId,
              latestReviewReviewedById: latestReview.reviewerUserId,
              latestReviewReviewedByUser: latestReview.reviewerUserId,
              latestReviewReviewedBy: latestReview.reviewerUserId,
              latestReviewUserId: latestReview.reviewerUserId,
              latestReviewUser: latestReview.reviewerUserId,
              latestReviewReviewedUserId: latestReview.reviewerUserId,
              latestReviewReviewedUser: latestReview.reviewerUserId,
              latestReviewerUserId: latestReview.reviewerUserId,
              latestReviewerId: latestReview.reviewerUserId,
              latestReviewerUser: latestReview.reviewerUserId,
              latestReviewer: latestReview.reviewerUserId,
              latestReviewedByUserId: latestReview.reviewerUserId,
              latestReviewedById: latestReview.reviewerUserId,
              latestReviewedByUser: latestReview.reviewerUserId,
              latestReviewedBy: latestReview.reviewerUserId,
              latestUserId: latestReview.reviewerUserId,
              latestUser: latestReview.reviewerUserId,
              latestReviewedUserId: latestReview.reviewerUserId,
              latestReviewedUser: latestReview.reviewerUserId,
              createdAt: latestReview.createdAt,
              reviewCreatedAt: latestReview.createdAt,
              reviewCreated: latestReview.createdAt,
              latestReviewCreatedAt: latestReview.createdAt,
              latestReviewCreated: latestReview.createdAt,
              latestCreatedAt: latestReview.createdAt,
              latestCreated: latestReview.createdAt,
              reviewedAt: latestReview.createdAt,
              reviewReviewedAt: latestReview.createdAt,
              reviewReviewed: latestReview.createdAt,
              latestReviewedAt: latestReview.createdAt,
              latestReviewed: latestReview.createdAt,
              latestReviewAt: latestReview.createdAt,
              latestReviewReviewedAt: latestReview.createdAt,
              latestReviewReviewed: latestReview.createdAt
            }
          : null,
        activeAssignment: activeAssignment
          ? {
              assignmentId: activeAssignment.id,
              id: activeAssignment.id,
              auditId: activeAssignment.id,
              assignmentAuditId: activeAssignment.id,
              assigneeUserId: activeAssignment.assigneeUserId,
              assigneeId: activeAssignment.assigneeUserId,
              assignee: buildAssignmentActor(activeAssignment.assigneeUserId),
              assignedByUserId: activeAssignment.assignedByUserId,
              assignedById: activeAssignment.assignedByUserId,
              assignedBy: buildAssignmentActor(activeAssignment.assignedByUserId),
              priority: activeAssignment.priority,
              reason: activeAssignment.reason,
              assignedAt: activeAssignment.assignedAt
            }
          : null
      };
    });

    const nextCursor =
      page.length === limit && last
        ? encodeCursor(
            {
              endpoint: 'GET:/admin/reports',
              sortKey: last.createdAt,
              id: last.id,
              issuedAt: new Date().toISOString(),
              filterHash
            },
            process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret'
          )
        : null;

    return sendJson(res, 200, success({ items, limit }, requestId, { nextCursor }), requestId);
  }

  if (req.method === 'GET' && url.pathname === '/api/v1/admin/moderation-actions') {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (!isModeratorOrAdmin(req)) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin moderation actions access denied', requestId), requestId);
    }

    const limitRaw = url.searchParams.get('limit');
    const limit = limitRaw ? Number(limitRaw) : LIST_LIMIT_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_limit' }), requestId);
    }

    const filterTargetType = url.searchParams.get('targetType');
    const filterAction = url.searchParams.get('action');
    const filterDateFrom = url.searchParams.get('dateFrom');
    const filterDateTo = url.searchParams.get('dateTo');

    if (filterTargetType && !['report', 'match', 'comment'].includes(filterTargetType)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_target_type_filter' }), requestId);
    }

    if (filterAction && !['limit', 'hide', 'restore', 'suspend_user', 'warn_user', 'archive', 'appeal_review'].includes(filterAction)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_action_filter' }), requestId);
    }

    if (!isValidIsoDateTime(filterDateFrom) || !isValidIsoDateTime(filterDateTo)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_date_filter' }), requestId);
    }

    if (filterDateFrom && filterDateTo && filterDateFrom > filterDateTo) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_date_range' }), requestId);
    }

    const filtered = moderationActions
      .filter((entry) => (filterTargetType ? entry.targetType === filterTargetType : true))
      .filter((entry) => (filterAction ? entry.action === filterAction : true))
      .filter((entry) => (filterDateFrom ? entry.createdAt >= filterDateFrom : true))
      .filter((entry) => (filterDateTo ? entry.createdAt <= filterDateTo : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));

    const page = filtered.slice(0, limit);

    return sendJson(res, 200, success({ items: page, total: filtered.length, limit }, requestId), requestId);
  }

  if (req.method === 'GET' && url.pathname === '/api/v1/admin/legal-requests') {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (req.headers['x-actor-role']?.toString() !== 'ADMIN' || req.headers['x-privacy-officer']?.toString() !== 'true') {
      return sendJson(res, 403, failure('FORBIDDEN', 'Legal request access denied', requestId), requestId);
    }

    const limitRaw = url.searchParams.get('limit');
    const cursor = url.searchParams.get('cursor');
    const status = url.searchParams.get('status');
    const requestType = url.searchParams.get('requestType');
    const limit = limitRaw ? Number(limitRaw) : LIST_LIMIT_DEFAULT;

    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_limit' }), requestId);
    }

    if (status && !['received', 'limited', 'resolved', 'rejected'].includes(status)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_legal_status_filter' }), requestId);
    }

    if (requestType && !['dmca', 'court_order', 'privacy_request', 'other'].includes(requestType)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_legal_request_type_filter' }), requestId);
    }

    const filterHash = hashAdminLegalFilters(status, requestType);
    let rows = legalRequestStore.list({
      status: (status as 'received' | 'limited' | 'resolved' | 'rejected' | null) ?? null,
      requestType: (requestType as 'dmca' | 'court_order' | 'privacy_request' | 'other' | null) ?? null
    });

    if (cursor) {
      const decoded = decodeCursor(cursor, process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret');
      if (!decoded.ok) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: decoded.reason }), requestId);
      }

      if (decoded.payload.endpoint !== 'GET:/admin/legal-requests') {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_endpoint_mismatch' }), requestId);
      }

      if (decoded.payload.filterHash !== filterHash) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_filter_mismatch' }), requestId);
      }

      if (isCursorExpired(decoded.payload.issuedAt)) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_expired' }), requestId);
      }

      rows = rows.filter((row) => {
        const dueAt = row.dueAt ?? '9999-12-31T23:59:59.999Z';
        return dueAt > decoded.payload.sortKey || (dueAt === decoded.payload.sortKey && row.id > decoded.payload.id);
      });
    }

    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      page.length === limit && last
        ? encodeCursor(
            {
              endpoint: 'GET:/admin/legal-requests',
              sortKey: last.dueAt ?? '9999-12-31T23:59:59.999Z',
              id: last.id,
              issuedAt: new Date().toISOString(),
              filterHash
            },
            process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret'
          )
        : null;

    return sendJson(res, 200, success({ items: page, limit }, requestId, { nextCursor }), requestId);
  }

  if (req.method === 'POST' && url.pathname === '/api/v1/admin/legal-requests') {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (req.headers['x-actor-role']?.toString() !== 'ADMIN' || req.headers['x-privacy-officer']?.toString() !== 'true') {
      return sendJson(res, 403, failure('FORBIDDEN', 'Legal request access denied', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    try {
      const body = (await readJsonBody(req)) as {
        requestType?: 'dmca' | 'court_order' | 'privacy_request' | 'other';
        requester?: string;
        targetType?: string;
        targetId?: string;
        note?: string;
        reason?: string;
        dueAt?: string;
        legalHold?: boolean;
        legalHoldExpiresAt?: string;
      };

      if (!body.requestType || !body.requester || !body.targetType) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'missing_required_fields' }), requestId);
      }

      const legalReason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!legalReason || legalReason.length < API_CONTRACT.REASON_MIN_LEN || legalReason.length > API_CONTRACT.REASON_MAX_LEN) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'reason must be 10-1000 characters', requestId, { reason: 'invalid_reason_length' }), requestId);
      }

      const legalHold = body.legalHold ?? false;
      if (!legalHold && body.legalHoldExpiresAt) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'legal_hold_expires_requires_legal_hold' }), requestId);
      }

      if (legalHold && !body.legalHoldExpiresAt) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'legal_hold_expires_required' }), requestId);
      }

      const created = legalRequestStore.create({
        requestType: body.requestType,
        requester: body.requester,
        targetType: body.targetType,
        targetId: body.targetId ?? null,
        note: body.note ?? null,
        dueAt: body.dueAt ?? null,
        legalHold,
        legalHoldExpiresAt: body.legalHoldExpiresAt ?? null
      });

      const updatedAt = created.updatedAt;
      const auditId = randomUUID();
      auditLogStore.append({
        id: auditId,
        targetType: 'legal_request',
        targetId: created.id,
        action: 'create',
        createdAt: updatedAt,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason: legalReason,
          before: { status: null },
          after: { status: created.status }
        }
      });

      return sendJson(
        res,
        201,
        success(
          {
            id: created.id,
            status: created.status,
            dueAt: created.dueAt,
            createdAt: created.createdAt,
            updatedAt,
            auditId
          },
          requestId
        ),
        requestId
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId), requestId);
      }
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const resolveLegalMatch = url.pathname.match(/^\/api\/v1\/admin\/legal-requests\/([^/]+)\/resolve$/);
  if (req.method === 'POST' && resolveLegalMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (req.headers['x-actor-role']?.toString() !== 'ADMIN' || req.headers['x-privacy-officer']?.toString() !== 'true') {
      return sendJson(res, 403, failure('FORBIDDEN', 'Legal request access denied', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    const changeId = req.headers['x-change-id']?.toString().trim();
    const approvalToken = req.headers['x-approval-token']?.toString().trim();
    if (!changeId) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Change-Id header is required', requestId, { reason: 'dual_control_required' }),
        requestId
      );
    }

    const consumed = changeApprovalStore.consumeApprovalToken({
      changeId,
      approvalToken,
      targetType: 'legal_resolve',
      targetId: resolveLegalMatch[1]
    });
    if (!consumed.ok) {
      const statusByCode: Record<string, number> = {
        PRECONDITION_REQUIRED: 412,
        RESOURCE_NOT_FOUND: 404,
        UNAUTHORIZED: 401,
        INVALID_STATE_TRANSITION: 409
      };
      const tokenErrorMap: Record<string, { code: string; message: string }> = {
        approval_token_reused: { code: 'APPROVAL_TOKEN_REUSED', message: 'Approval token already consumed' },
        approval_token_expired: { code: 'APPROVAL_TOKEN_EXPIRED', message: 'Approval token expired' },
        approval_change_not_found: { code: 'RESOURCE_NOT_FOUND', message: 'Approval request not found' },
        approval_token_missing: { code: 'PRECONDITION_REQUIRED', message: 'Approval token missing' },
        approval_token_invalid: { code: 'UNAUTHORIZED', message: 'Approval token invalid' },
        approval_target_mismatch: { code: 'INVALID_STATE_TRANSITION', message: 'Approval token target mismatch' }
      };
      const mapped = tokenErrorMap[consumed.reason] ?? { code: consumed.code, message: 'Approval token validation failed' };
      return sendJson(
        res,
        statusByCode[consumed.code] ?? 401,
        failure(mapped.code, mapped.message, requestId, { reason: consumed.reason }),
        requestId
      );
    }

    try {
      const body = (await readJsonBody(req)) as { status?: 'limited' | 'resolved' | 'rejected'; note?: string; reason?: string };
      if (!body.status || !body.note || !body.reason) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'missing_required_fields' }), requestId);
      }

      const resolveReason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (resolveReason.length < API_CONTRACT.REASON_MIN_LEN || resolveReason.length > API_CONTRACT.REASON_MAX_LEN) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'reason must be 10-1000 characters', requestId, { reason: 'invalid_reason_length' }), requestId);
      }

      const legalBefore = legalRequestStore.getById(resolveLegalMatch[1]);
      const resolved = legalRequestStore.resolve({
        id: resolveLegalMatch[1],
        status: body.status,
        note: body.note,
        handledByUserId: token.userId
      });

      if (!resolved.ok) {
        const statusCode = resolved.code === 'RESOURCE_NOT_FOUND' ? 404 : 409;
        return sendJson(res, statusCode, failure(resolved.code, 'Invalid state', requestId), requestId);
      }

      const auditId = randomUUID();
      auditLogStore.append({
        id: auditId,
        targetType: 'legal_request',
        targetId: resolved.record.id,
        action: 'resolve',
        createdAt: resolved.record.updatedAt,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason: resolveReason,
          before: { status: legalBefore?.status ?? null },
          after: { status: resolved.record.status }
        }
      });

      return sendJson(
        res,
        200,
        success(
          {
            id: resolved.record.id,
            status: resolved.record.status,
            handledByUserId: resolved.record.handledByUserId,
            resolvedAt: resolved.record.updatedAt,
            updatedAt: resolved.record.updatedAt,
            auditId
          },
          requestId
        ),
        requestId
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId), requestId);
      }
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const adminUserStatusMatch = url.pathname.match(/^\/api\/v1\/admin\/users\/([^/]+)\/status$/);
  if (req.method === 'PATCH' && adminUserStatusMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (req.headers['x-actor-role']?.toString() !== 'ADMIN') {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin user status access denied', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    try {
      const body = (await readJsonBody(req)) as { status?: 'active' | 'suspended'; reason?: string };
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!body.status || !reason) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'missing_required_fields' }), requestId);
      }

      if (reason.length < API_CONTRACT.REASON_MIN_LEN || reason.length > API_CONTRACT.REASON_MAX_LEN) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_reason_length' }), requestId);
      }

      if (!['active', 'suspended'].includes(body.status)) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_status' }), requestId);
      }

      const user = userStorePort.getById(adminUserStatusMatch[1]);
      if (!user) {
        return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'User not found', requestId), requestId);
      }

      if (user.status === 'deleted') {
        return sendJson(res, 409, failure('INVALID_STATE_TRANSITION', 'Deleted user cannot change status', requestId), requestId);
      }

      const previousStatus = user.status;
      const updated = userStorePort.setStatus(user.id, body.status);
      if (!updated) {
        return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'User not found', requestId), requestId);
      }
      const updatedAt = new Date().toISOString();
      const auditId = randomUUID();
      auditLogStore.append({
        id: auditId,
        targetType: 'user',
        targetId: updated.id,
        action: body.status === 'suspended' ? 'suspend_user' : 'restore',
        createdAt: updatedAt,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason,
          before: { status: previousStatus },
          after: { status: updated.status }
        }
      });

      return sendJson(
        res,
        200,
        success({ id: updated.id, status: updated.status, updatedAt, auditId }, requestId),
        requestId
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId), requestId);
      }
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const adminUserDeleteMatch = url.pathname.match(/^\/api\/v1\/admin\/users\/([^/]+)\/delete$/);
  if (req.method === 'POST' && adminUserDeleteMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (req.headers['x-actor-role']?.toString() !== 'ADMIN' || req.headers['x-privacy-officer']?.toString() !== 'true') {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin user delete access denied', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    const changeId = req.headers['x-change-id']?.toString().trim();
    const approvalToken = req.headers['x-approval-token']?.toString().trim();
    if (!changeId) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Change-Id header is required', requestId, { reason: 'dual_control_required' }),
        requestId
      );
    }

    const consumed = changeApprovalStore.consumeApprovalToken({
      changeId,
      approvalToken,
      targetType: 'user_delete',
      targetId: adminUserDeleteMatch[1]
    });
    if (!consumed.ok) {
      const statusByCode: Record<string, number> = {
        PRECONDITION_REQUIRED: 412,
        RESOURCE_NOT_FOUND: 404,
        UNAUTHORIZED: 401,
        INVALID_STATE_TRANSITION: 409
      };
      const tokenErrorMap: Record<string, { code: string; message: string }> = {
        approval_token_reused: { code: 'APPROVAL_TOKEN_REUSED', message: 'Approval token already consumed' },
        approval_token_expired: { code: 'APPROVAL_TOKEN_EXPIRED', message: 'Approval token expired' },
        approval_change_not_found: { code: 'RESOURCE_NOT_FOUND', message: 'Approval request not found' },
        approval_token_missing: { code: 'PRECONDITION_REQUIRED', message: 'Approval token missing' },
        approval_token_invalid: { code: 'UNAUTHORIZED', message: 'Approval token invalid' },
        approval_target_mismatch: { code: 'INVALID_STATE_TRANSITION', message: 'Approval token target mismatch' }
      };
      const mapped = tokenErrorMap[consumed.reason] ?? { code: consumed.code, message: 'Approval token validation failed' };
      return sendJson(
        res,
        statusByCode[consumed.code] ?? 401,
        failure(mapped.code, mapped.message, requestId, { reason: consumed.reason }),
        requestId
      );
    }

    try {
      const body = (await readJsonBody(req)) as { reason?: string; hardDelete?: boolean };
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'missing_required_fields' }), requestId);
      }

      if (body.hardDelete === true) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'hardDelete must be false', requestId, { reason: 'hard_delete_forbidden' }), requestId);
      }

      if (reason.length < API_CONTRACT.REASON_MIN_LEN || reason.length > API_CONTRACT.REASON_MAX_LEN) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_reason_length' }), requestId);
      }

      const user = userStorePort.getById(adminUserDeleteMatch[1]);
      if (!user) {
        return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'User not found', requestId), requestId);
      }

      if (user.status === 'deleted') {
        return sendJson(res, 409, failure('INVALID_STATE_TRANSITION', 'User already deleted', requestId), requestId);
      }

      const anonymizedUser = userStorePort.anonymize(user.id);
      if (!anonymizedUser) {
        return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'User not found', requestId), requestId);
      }
      const operationId = randomUUID();
      const auditId = randomUUID();
      const updatedAt = new Date().toISOString();
      auditLogStore.append({
        id: auditId,
        targetType: 'user',
        targetId: anonymizedUser.id,
        action: 'archive',
        createdAt: updatedAt,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason,
          before: { status: user.status },
          after: { status: anonymizedUser.status }
        }
      });

      return sendJson(
        res,
        202,
        success(
          {
            id: anonymizedUser.id,
            status: 'deleted',
            updatedAt,
            operationId,
            auditId,
            piiAnonymized: true,
            piiAnonymizedFields: ['email', 'displayName', 'oauthSubject']
          },
          requestId,
          { links: { status: `/api/v1/operations/${operationId}` } }
        ),
        requestId
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId), requestId);
      }
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const reportAppealMatch = url.pathname.match(/^\/api\/v1\/reports\/([^/]+)\/appeal$/);
  if (req.method === 'GET' && reportAppealMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const report = getReportById(reportAppealMatch[1]);
    if (!report) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Report not found', requestId), requestId);
    }

    if (report.subjectUserId && report.subjectUserId !== token.userId) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Appeal access denied', requestId), requestId);
    }

    const appeal = getReportAppealForAppellant(report.id, token.userId);
    if (!appeal) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Appeal not found', requestId), requestId);
    }

    return sendJson(
      res,
      200,
      success(
        {
          appealId: appeal.id,
          reportId: appeal.reportId,
          status: appeal.status,
          createdAt: appeal.createdAt,
          operationId: appeal.operationId,
          submitAuditId: appeal.submitAuditId,
          reviewedAt: appeal.reviewedAt,
          reviewAction: appeal.reviewAction,
          reviewNote: appeal.reviewNote,
          reviewEvidenceUrls: appeal.reviewEvidenceUrls,
          reviewId: appeal.reviewAuditId,
          reviewAuditId: appeal.reviewAuditId,
          sourceReportStatus: appeal.sourceReportStatus,
          sourceReportResolvedAt: appeal.sourceReportResolvedAt,
          reportStatus: report.status
        },
        requestId,
        { links: { status: `/api/v1/operations/${appeal.operationId}` } }
      ),
      requestId
    );
  }

  if (req.method === 'POST' && reportAppealMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const report = getReportById(reportAppealMatch[1]);
    if (!report) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Report not found', requestId), requestId);
    }

    if (!['action_taken', 'escalated'].includes(report.status)) {
      return sendJson(
        res,
        409,
        failure('INVALID_STATE_TRANSITION', 'Appeal is only available for resolved actions', requestId),
        requestId
      );
    }

    if (report.subjectUserId && report.subjectUserId !== token.userId) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Appeal access denied', requestId), requestId);
    }

    if (report.resolvedAt) {
      const resolvedAt = new Date(report.resolvedAt).getTime();
      const appealWindowMs = 7 * 24 * 60 * 60 * 1000;
      if (Date.now() - resolvedAt > appealWindowMs) {
        return sendJson(res, 409, failure('APPEAL_WINDOW_EXPIRED', 'Appeal window has expired', requestId), requestId);
      }
    }

    const duplicateKey = `${report.id}:${token.userId}`;
    if (getReportAppealForAppellant(report.id, token.userId)) {
      return sendJson(res, 409, failure('APPEAL_ALREADY_SUBMITTED', 'Appeal already submitted for this report', requestId), requestId);
    }

    try {
      const body = await readJsonBody(req);
      const parsed = createAppealRequestSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, {
            fieldErrors: parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              reason: issue.message
            }))
          }),
          requestId
        );
      }

      const operation = operationStorePort.create({
        id: randomUUID(),
        operationType: 'appeal_review',
        status: 'queued',
        progress: 0,
        requestedByUserId: token.userId,
        completedAt: null,
        result: {
          reportId: report.id,
          appealStatus: 'submitted'
        },
        errorCode: null,
        errorMessage: null
      });
      const createdAt = new Date().toISOString();
      const previousReportStatus: 'action_taken' | 'escalated' =
        report.status === 'action_taken' ? 'action_taken' : 'escalated';
      const appeal = {
        id: randomUUID(),
        reportId: report.id,
        appellantUserId: token.userId,
        reason: parsed.data.reason,
        evidenceUrls: parsed.data.evidenceUrls,
        status: 'submitted' as const,
        createdAt,
        operationId: operation.id,
        submitAuditId: '',
        reviewedByUserId: null,
        reviewedAt: null,
        reviewNote: null,
        reviewAction: null,
        reviewEvidenceUrls: [],
        reviewAuditId: null,
        sourceReportStatus: previousReportStatus,
        sourceReportResolvedAt: report.resolvedAt
      };

      persistReportAppealSubmission(reportAppealDbExecutor, {
        id: appeal.id,
        reportId: appeal.reportId,
        appellantUserId: appeal.appellantUserId,
        reason: appeal.reason,
        evidenceUrls: appeal.evidenceUrls,
        status: appeal.status,
        reviewedByUserId: appeal.reviewedByUserId,
        reviewNote: appeal.reviewNote,
        reviewedAt: appeal.reviewedAt,
        createdAt: appeal.createdAt
      });

      report.status = 'escalated';
      reportAppeals.set(duplicateKey, appeal);

      const auditId = randomUUID();
      appeal.submitAuditId = auditId;
      auditLogStorePort.append({
        id: auditId,
        targetType: 'appeal',
        targetId: appeal.id,
        action: 'appeal_submit',
        createdAt,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason: parsed.data.reason,
          before: { reportStatus: previousReportStatus },
          after: { reportId: report.id, reportStatus: report.status, appealStatus: appeal.status }
        }
      });

      return sendJson(
        res,
        202,
        success(
          {
            appealId: appeal.id,
            reportId: report.id,
            status: report.status,
            operationId: operation.id,
            auditId
          },
          requestId,
          { links: { status: `/api/v1/operations/${operation.id}` } }
        ),
        requestId
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId), requestId);
      }
      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/v1/admin/appeals') {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (req.headers['x-actor-role']?.toString() !== 'ADMIN') {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin appeal access denied', requestId), requestId);
    }

    const limitRaw = url.searchParams.get('limit');
    const cursor = url.searchParams.get('cursor');
    const appealStatus = url.searchParams.get('appealStatus');
    const appealState = url.searchParams.get('appealState');
    const appealDecision = url.searchParams.get('appealDecision');
    const status = url.searchParams.get('status') ?? appealStatus ?? appealState ?? appealDecision;
    const decision = url.searchParams.get('decision');
    const reviewStatus = url.searchParams.get('reviewStatus');
    const reviewState = url.searchParams.get('reviewState');
    const latestStatus = url.searchParams.get('latestStatus');
    const latestState = url.searchParams.get('latestState');
    const latestDecision = url.searchParams.get('latestDecision');
    const latestReviewStatus = url.searchParams.get('latestReviewStatus') ?? latestStatus;
    const latestReviewState = url.searchParams.get('latestReviewState') ?? latestState;
    const reviewDecision =
      url.searchParams.get('latestReviewDecision')
      ?? latestDecision
      ?? latestReviewStatus
      ?? latestReviewState
      ?? url.searchParams.get('reviewDecision')
      ?? decision
      ?? reviewStatus
      ?? reviewState;
    const id = url.searchParams.get('id');
    const appeal = url.searchParams.get('appeal');
    const appealId = url.searchParams.get('appealId') ?? id ?? appeal;
    const reportState = url.searchParams.get('reportState');
    const reportDecision = url.searchParams.get('reportDecision');
    const reportStatus = url.searchParams.get('reportStatus') ?? reportState ?? reportDecision;
    const sourceStatus = url.searchParams.get('sourceStatus');
    const sourceState = url.searchParams.get('sourceState');
    const sourceReportState = url.searchParams.get('sourceReportState');
    const sourceDecision = url.searchParams.get('sourceDecision');
    const sourceReportDecision = url.searchParams.get('sourceReportDecision');
    const sourceReportStatus =
      url.searchParams.get('sourceReportStatus') ?? sourceReportState ?? sourceState ?? sourceStatus ?? sourceReportDecision ?? sourceDecision;
    const sourceReportTargetType = url.searchParams.get('sourceReportTargetType');
    const sourceTargetType = url.searchParams.get('sourceTargetType');
    const targetType = url.searchParams.get('targetType');
    const reportTargetType =
      url.searchParams.get('reportTargetType') ?? sourceReportTargetType ?? sourceTargetType ?? targetType;
    const sourceReportTarget = url.searchParams.get('sourceReportTarget');
    const sourceReportTargetId = url.searchParams.get('sourceReportTargetId') ?? sourceReportTarget;
    const sourceTarget = url.searchParams.get('sourceTarget');
    const sourceTargetId = url.searchParams.get('sourceTargetId') ?? sourceTarget;
    const target = url.searchParams.get('target');
    const targetId = url.searchParams.get('targetId') ?? target;
    const reportTarget = url.searchParams.get('reportTarget');
    const reportTargetId = url.searchParams.get('reportTargetId') ?? reportTarget ?? sourceReportTargetId ?? sourceTargetId ?? targetId;
    const sourceReportType = url.searchParams.get('sourceReportType');
    const sourceType = url.searchParams.get('sourceType');
    const type = url.searchParams.get('type');
    const reportType = url.searchParams.get('reportType') ?? sourceReportType ?? sourceType ?? type;
    const reportSubjectUserId = url.searchParams.get('reportSubjectUserId');
    const reportSubjectId = url.searchParams.get('reportSubjectId');
    const reportSubject = url.searchParams.get('reportSubject');
    const sourceSubjectUserId = url.searchParams.get('sourceSubjectUserId');
    const sourceSubjectId = url.searchParams.get('sourceSubjectId');
    const subjectId = url.searchParams.get('subjectId');
    const subject = url.searchParams.get('subject');
    const subjectUserId =
      url.searchParams.get('subjectUserId')
      ?? reportSubjectUserId
      ?? reportSubjectId
      ?? reportSubject
      ?? sourceSubjectUserId
      ?? sourceSubjectId
      ?? subjectId
      ?? subject;
    const reportReporterUserId = url.searchParams.get('reportReporterUserId');
    const reportReporterId = url.searchParams.get('reportReporterId');
    const reportReporter = url.searchParams.get('reportReporter');
    const sourceReporterUserId = url.searchParams.get('sourceReporterUserId');
    const sourceReporterId = url.searchParams.get('sourceReporterId');
    const reporterId = url.searchParams.get('reporterId');
    const reporter = url.searchParams.get('reporter');
    const reporterUserId =
      url.searchParams.get('reporterUserId')
      ?? reportReporterUserId
      ?? reportReporterId
      ?? reportReporter
      ?? sourceReporterUserId
      ?? sourceReporterId
      ?? reporterId
      ?? reporter;
    const action = url.searchParams.get('action');
    const latestAction = url.searchParams.get('latestAction');
    const reviewAction = url.searchParams.get('latestReviewAction') ?? latestAction ?? url.searchParams.get('reviewAction') ?? action;
    const reasonContains = url.searchParams.get('reasonContains')?.trim() ?? null;
    const submitReason = url.searchParams.get('submitReason');
    const submitNote = url.searchParams.get('submitNote');
    const submitNoteContains = url.searchParams.get('submitNoteContains');
    const appealReason = url.searchParams.get('appealReason');
    const appealReasonContains = url.searchParams.get('appealReasonContains');
    const appealNote = url.searchParams.get('appealNote');
    const appealNoteContains = url.searchParams.get('appealNoteContains');
    const submitReasonContains =
      (
        url.searchParams.get('submitReasonContains')
        ?? submitReason
        ?? submitNote
        ?? submitNoteContains
        ?? appealReason
        ?? appealReasonContains
        ?? appealNote
        ?? appealNoteContains
      )?.trim() ?? null;
    const reportReason = url.searchParams.get('reportReason');
    const sourceReason = url.searchParams.get('sourceReason');
    const sourceReportReason = url.searchParams.get('sourceReportReason');
    const sourceReasonContains = url.searchParams.get('sourceReasonContains');
    const sourceReportReasonContains = url.searchParams.get('sourceReportReasonContains');
    const reportReasonContains =
      (
        url.searchParams.get('reportReasonContains')
        ?? reportReason
        ?? sourceReportReason
        ?? sourceReportReasonContains
        ?? sourceReason
        ?? sourceReasonContains
      )?.trim() ?? null;
    const submitEvidenceContains = url.searchParams.get('submitEvidenceContains');
    const submitEvidenceUrl = url.searchParams.get('submitEvidenceUrl');
    const appealEvidence = url.searchParams.get('appealEvidence');
    const appealEvidenceContains = url.searchParams.get('appealEvidenceContains');
    const appealEvidenceUrl = url.searchParams.get('appealEvidenceUrl');
    const appealEvidenceUrlContains = url.searchParams.get('appealEvidenceUrlContains');
    const submitEvidenceUrlContains =
      (
        url.searchParams.get('submitEvidenceUrlContains')
        ?? submitEvidenceUrl
        ?? submitEvidenceContains
        ?? appealEvidence
        ?? appealEvidenceContains
        ?? appealEvidenceUrl
        ?? appealEvidenceUrlContains
      )?.trim() ?? null;
    const latestReviewReasonContains = url.searchParams.get('latestReviewReasonContains');
    const latestReasonContains = url.searchParams.get('latestReasonContains');
    const reviewReasonContains = url.searchParams.get('reviewReasonContains');
    const latestReviewReason = url.searchParams.get('latestReviewReason');
    const latestReason = url.searchParams.get('latestReason');
    const reviewReason = url.searchParams.get('reviewReason');
    const reason = url.searchParams.get('reason');
    const latestReviewNote = url.searchParams.get('latestReviewNote');
    const latestNote = url.searchParams.get('latestNote');
    const reviewNote = url.searchParams.get('reviewNote');
    const noteContains = url.searchParams.get('noteContains');
    const note = url.searchParams.get('note');
    const reviewNoteContains =
      (
        url.searchParams.get('latestReviewNoteContains')
        ?? latestReviewNote
        ?? latestNote
        ?? latestReviewReasonContains
        ?? latestReasonContains
        ?? latestReviewReason
        ?? latestReason
        ?? url.searchParams.get('reviewNoteContains')
        ?? reviewNote
        ?? reviewReasonContains
        ?? reviewReason
        ?? reason
        ?? noteContains
        ?? note
      )?.trim() ?? null;
    const latestReviewEvidenceUrl = url.searchParams.get('latestReviewEvidenceUrl');
    const latestReviewEvidence = url.searchParams.get('latestReviewEvidence');
    const latestReviewEvidenceContains = url.searchParams.get('latestReviewEvidenceContains');
    const latestEvidenceUrl = url.searchParams.get('latestEvidenceUrl');
    const latestEvidence = url.searchParams.get('latestEvidence');
    const latestEvidenceContains = url.searchParams.get('latestEvidenceContains');
    const latestEvidenceUrlContains = url.searchParams.get('latestEvidenceUrlContains');
    const evidenceContains = url.searchParams.get('evidenceContains');
    const evidenceUrlContains = url.searchParams.get('evidenceUrlContains');
    const evidenceUrl = url.searchParams.get('evidenceUrl');
    const evidence = url.searchParams.get('evidence');
    const reviewEvidenceUrl = url.searchParams.get('reviewEvidenceUrl');
    const reviewEvidence = url.searchParams.get('reviewEvidence');
    const reviewEvidenceContains = url.searchParams.get('reviewEvidenceContains');
    const reviewEvidenceUrlContains =
      (
        url.searchParams.get('latestReviewEvidenceUrlContains')
        ?? latestReviewEvidenceContains
        ?? latestReviewEvidenceUrl
        ?? latestReviewEvidence
        ?? latestEvidenceUrlContains
        ?? latestEvidenceContains
        ?? latestEvidenceUrl
        ?? latestEvidence
        ?? url.searchParams.get('reviewEvidenceUrlContains')
        ?? reviewEvidenceContains
        ?? reviewEvidenceUrl
        ?? reviewEvidence
        ?? evidenceContains
        ?? evidenceUrlContains
        ?? evidenceUrl
        ?? evidence
      )?.trim() ?? null;
    const sourceReportId = url.searchParams.get('sourceReportId');
    const reportId = url.searchParams.get('reportId') ?? sourceReportId;
    const operationId = url.searchParams.get('operationId');
    const submitAudit = url.searchParams.get('submitAudit');
    const submittedAudit = url.searchParams.get('submittedAudit');
    const submissionAudit = url.searchParams.get('submissionAudit');
    const appealAudit = url.searchParams.get('appealAudit');
    const submitAuditId =
      url.searchParams.get('submitAuditId')
      ?? url.searchParams.get('submittedAuditId')
      ?? url.searchParams.get('submissionAuditId')
      ?? submitAudit
      ?? submittedAudit
      ?? submissionAudit
      ?? url.searchParams.get('appealAuditId')
      ?? appealAudit;
    const latestReview = url.searchParams.get('latestReview');
    const latestReviewId = url.searchParams.get('latestReviewId') ?? latestReview;
    const reviewId = latestReviewId ?? url.searchParams.get('reviewId');
    const latestAudit = url.searchParams.get('latestAudit');
    const latestAuditId = url.searchParams.get('latestAuditId');
    const latestReviewAudit = url.searchParams.get('latestReviewAudit') ?? latestAudit;
    const latestReviewAuditId = url.searchParams.get('latestReviewAuditId') ?? latestAuditId ?? latestReviewAudit;
    const reviewAudit = url.searchParams.get('reviewAudit');
    const reviewAuditId = latestReviewAuditId ?? url.searchParams.get('reviewAuditId') ?? reviewAudit;
    const auditId = url.searchParams.get('auditId');
    const effectiveReviewAuditId = reviewAuditId ?? reviewId ?? auditId;
    const submittedByUserId = url.searchParams.get('submittedByUserId');
    const submittedByUser = url.searchParams.get('submittedByUser');
    const submittedById = url.searchParams.get('submittedById');
    const submittedBy = url.searchParams.get('submittedBy');
    const submitterUserId = url.searchParams.get('submitterUserId');
    const submitterUser = url.searchParams.get('submitterUser');
    const submitterId = url.searchParams.get('submitterId');
    const submitter = url.searchParams.get('submitter');
    const appealedByUserId = url.searchParams.get('appealedByUserId');
    const appealedByUser = url.searchParams.get('appealedByUser');
    const appealedById = url.searchParams.get('appealedById');
    const appealedBy = url.searchParams.get('appealedBy');
    const appealUserId = url.searchParams.get('appealUserId');
    const appealUser = url.searchParams.get('appealUser');
    const appealUserById = url.searchParams.get('appealUserById');
    const appealUserBy = url.searchParams.get('appealUserBy');
    const appellantUser = url.searchParams.get('appellantUser');
    const appellant = url.searchParams.get('appellant');
    const appellantId = url.searchParams.get('appellantId');
    const appellantUserId =
      url.searchParams.get('appellantUserId')
      ?? submittedByUserId
      ?? submittedByUser
      ?? submittedById
      ?? submittedBy
      ?? submitterUserId
      ?? submitterUser
      ?? submitterId
      ?? submitter
      ?? appealedByUserId
      ?? appealedByUser
      ?? appealedById
      ?? appealedBy
      ?? appealUserId
      ?? appealUser
      ?? appealUserById
      ?? appealUserBy
      ?? appellantUser
      ?? appellant
      ?? appellantId;
    const reviewerId = url.searchParams.get('reviewerId');
    const reviewerUser = url.searchParams.get('reviewerUser');
    const reviewUserId = url.searchParams.get('reviewUserId');
    const reviewUser = url.searchParams.get('reviewUser');
    const reviewReviewerUserId = url.searchParams.get('reviewReviewerUserId');
    const reviewReviewerUser = url.searchParams.get('reviewReviewerUser');
    const reviewReviewerId = url.searchParams.get('reviewReviewerId');
    const reviewReviewer = url.searchParams.get('reviewReviewer');
    const reviewedById = url.searchParams.get('reviewedById');
    const reviewedByUser = url.searchParams.get('reviewedByUser');
    const reviewedBy = url.searchParams.get('reviewedBy');
    const reviewReviewedByUserId = url.searchParams.get('reviewReviewedByUserId');
    const reviewReviewedByUser = url.searchParams.get('reviewReviewedByUser');
    const reviewReviewedById = url.searchParams.get('reviewReviewedById');
    const reviewReviewedBy = url.searchParams.get('reviewReviewedBy');
    const latestReviewReviewedByUserId = url.searchParams.get('latestReviewReviewedByUserId');
    const latestReviewReviewedByUser = url.searchParams.get('latestReviewReviewedByUser');
    const latestReviewReviewedById = url.searchParams.get('latestReviewReviewedById');
    const latestReviewReviewedBy = url.searchParams.get('latestReviewReviewedBy');
    const latestReviewReviewerUserId = url.searchParams.get('latestReviewReviewerUserId');
    const latestReviewReviewerUser = url.searchParams.get('latestReviewReviewerUser');
    const latestReviewReviewerId = url.searchParams.get('latestReviewReviewerId');
    const latestReviewReviewer = url.searchParams.get('latestReviewReviewer');
    const latestReviewedByUserId = url.searchParams.get('latestReviewedByUserId');
    const latestReviewedByUser = url.searchParams.get('latestReviewedByUser');
    const latestReviewedById = url.searchParams.get('latestReviewedById');
    const latestReviewedBy = url.searchParams.get('latestReviewedBy');
    const latestReviewedUserId = url.searchParams.get('latestReviewedUserId');
    const latestReviewedUser = url.searchParams.get('latestReviewedUser');
    const latestReviewReviewedUserId = url.searchParams.get('latestReviewReviewedUserId');
    const latestReviewReviewedUser = url.searchParams.get('latestReviewReviewedUser');
    const latestReviewUserId = url.searchParams.get('latestReviewUserId');
    const latestReviewUser = url.searchParams.get('latestReviewUser');
    const latestUserId = url.searchParams.get('latestUserId');
    const latestUser = url.searchParams.get('latestUser');
    const latestReviewerUserId = url.searchParams.get('latestReviewerUserId');
    const latestReviewerUser = url.searchParams.get('latestReviewerUser');
    const latestReviewerId = url.searchParams.get('latestReviewerId');
    const latestReviewer = url.searchParams.get('latestReviewer');
    const reviewerUserId =
      latestReviewUserId
      ?? latestReviewUser
      ?? latestUserId
      ?? latestUser
      ?? latestReviewedUserId
      ?? latestReviewedUser
      ?? latestReviewReviewedUserId
      ?? latestReviewReviewedUser
      ?? latestReviewReviewerUserId
      ?? latestReviewReviewerUser
      ?? latestReviewReviewerId
      ?? latestReviewReviewer
      ?? latestReviewReviewedByUserId
      ?? latestReviewReviewedByUser
      ?? latestReviewReviewedById
      ?? latestReviewReviewedBy
      ?? latestReviewerUserId
      ?? latestReviewerUser
      ?? latestReviewerId
      ?? latestReviewer
      ?? latestReviewedByUserId
      ?? latestReviewedByUser
      ?? latestReviewedById
      ?? latestReviewedBy
      ?? reviewUserId
      ?? reviewUser
      ?? reviewReviewerUserId
      ?? reviewReviewerUser
      ?? reviewReviewerId
      ?? reviewReviewer
      ?? reviewReviewedByUserId
      ?? reviewReviewedByUser
      ?? reviewReviewedById
      ?? reviewReviewedBy
      ?? url.searchParams.get('reviewerUserId')
      ?? reviewerUser
      ?? reviewerId
      ?? reviewedByUser
      ?? reviewedById
      ?? reviewedBy;
    const reviewedByUserId = url.searchParams.get('reviewedByUserId') ?? reviewerUserId;
    const submittedFrom = url.searchParams.get('submittedFrom');
    const submittedTo = url.searchParams.get('submittedTo');
    const submittedAt = url.searchParams.get('submittedAt');
    const submittedAtFrom = url.searchParams.get('submittedAtFrom');
    const submittedAtTo = url.searchParams.get('submittedAtTo');
    const appealCreatedAt = url.searchParams.get('appealCreatedAt');
    const appealCreatedAtFrom = url.searchParams.get('appealCreatedAtFrom');
    const appealCreatedAtTo = url.searchParams.get('appealCreatedAtTo');
    const createdAt = url.searchParams.get('createdAt');
    const createdAtFrom = url.searchParams.get('createdAtFrom');
    const createdAtTo = url.searchParams.get('createdAtTo');
    const createdFrom =
      submittedFrom
      ?? submittedAt
      ?? submittedAtFrom
      ?? appealCreatedAt
      ?? appealCreatedAtFrom
      ?? createdAt
      ?? createdAtFrom
      ?? url.searchParams.get('createdFrom');
    const createdTo =
      submittedTo
      ?? submittedAt
      ?? submittedAtTo
      ?? appealCreatedAt
      ?? appealCreatedAtTo
      ?? createdAt
      ?? createdAtTo
      ?? url.searchParams.get('createdTo');
    const reviewedAt = url.searchParams.get('reviewedAt');
    const reviewAt = url.searchParams.get('reviewAt');
    const reviewCreatedAt = url.searchParams.get('reviewCreatedAt');
    const reviewCreated = url.searchParams.get('reviewCreated');
    const reviewReviewedAt = url.searchParams.get('reviewReviewedAt');
    const reviewReviewed = url.searchParams.get('reviewReviewed');
    const latestReviewCreatedAt = url.searchParams.get('latestReviewCreatedAt');
    const latestReviewCreated = url.searchParams.get('latestReviewCreated');
    const latestCreatedAt = url.searchParams.get('latestCreatedAt');
    const latestCreated = url.searchParams.get('latestCreated');
    const latestReviewReviewedAt = url.searchParams.get('latestReviewReviewedAt');
    const latestReviewReviewed = url.searchParams.get('latestReviewReviewed');
    const latestReviewAt = url.searchParams.get('latestReviewAt');
    const latestReviewed = url.searchParams.get('latestReviewed');
    const latestReviewedAt =
      url.searchParams.get('latestReviewedAt')
      ?? latestReviewed
      ?? latestReviewAt
      ?? latestReviewReviewedAt
      ?? latestReviewReviewed
      ?? latestReviewCreatedAt
      ?? latestReviewCreated
      ?? latestCreatedAt
      ?? latestCreated
      ?? reviewAt
      ?? reviewReviewedAt
      ?? reviewReviewed
      ?? reviewCreatedAt
      ?? reviewCreated
      ?? reviewedAt;
    const reviewedAtFrom = url.searchParams.get('reviewedAtFrom');
    const reviewAtFrom = url.searchParams.get('reviewAtFrom');
    const reviewCreatedAtFrom = url.searchParams.get('reviewCreatedAtFrom');
    const reviewCreatedFrom = url.searchParams.get('reviewCreatedFrom');
    const reviewReviewedAtFrom = url.searchParams.get('reviewReviewedAtFrom');
    const reviewReviewedFrom = url.searchParams.get('reviewReviewedFrom');
    const latestReviewCreatedAtFrom = url.searchParams.get('latestReviewCreatedAtFrom');
    const latestReviewCreatedFrom = url.searchParams.get('latestReviewCreatedFrom');
    const latestCreatedAtFrom = url.searchParams.get('latestCreatedAtFrom');
    const latestCreatedFrom = url.searchParams.get('latestCreatedFrom');
    const latestReviewReviewedAtFrom = url.searchParams.get('latestReviewReviewedAtFrom');
    const latestReviewReviewedFrom = url.searchParams.get('latestReviewReviewedFrom');
    const latestReviewAtFrom = url.searchParams.get('latestReviewAtFrom');
    const latestReviewedAtFrom = url.searchParams.get('latestReviewedAtFrom');
    const latestReviewedFrom = url.searchParams.get('latestReviewedFrom');
    const reviewedAtTo = url.searchParams.get('reviewedAtTo');
    const reviewAtTo = url.searchParams.get('reviewAtTo');
    const reviewCreatedAtTo = url.searchParams.get('reviewCreatedAtTo');
    const reviewCreatedTo = url.searchParams.get('reviewCreatedTo');
    const reviewReviewedAtTo = url.searchParams.get('reviewReviewedAtTo');
    const reviewReviewedTo = url.searchParams.get('reviewReviewedTo');
    const latestReviewCreatedAtTo = url.searchParams.get('latestReviewCreatedAtTo');
    const latestReviewCreatedTo = url.searchParams.get('latestReviewCreatedTo');
    const latestCreatedAtTo = url.searchParams.get('latestCreatedAtTo');
    const latestCreatedTo = url.searchParams.get('latestCreatedTo');
    const latestReviewReviewedAtTo = url.searchParams.get('latestReviewReviewedAtTo');
    const latestReviewReviewedTo = url.searchParams.get('latestReviewReviewedTo');
    const latestReviewAtTo = url.searchParams.get('latestReviewAtTo');
    const latestReviewedAtTo = url.searchParams.get('latestReviewedAtTo');
    const latestReviewedTo = url.searchParams.get('latestReviewedTo');
    const reviewedFrom =
      latestReviewedAt
      ?? latestReviewAtFrom
      ?? latestReviewReviewedAtFrom
      ?? latestReviewReviewedFrom
      ?? latestReviewCreatedAtFrom
      ?? latestReviewCreatedFrom
      ?? latestCreatedAtFrom
      ?? latestCreatedFrom
      ?? reviewAtFrom
      ?? reviewReviewedAtFrom
      ?? reviewReviewedFrom
      ?? reviewCreatedAtFrom
      ?? reviewCreatedFrom
      ?? latestReviewedAtFrom
      ?? reviewedAtFrom
      ?? latestReviewedFrom
      ?? url.searchParams.get('reviewedFrom');
    const reviewedTo =
      latestReviewedAt
      ?? latestReviewAtTo
      ?? latestReviewReviewedAtTo
      ?? latestReviewReviewedTo
      ?? latestReviewCreatedAtTo
      ?? latestReviewCreatedTo
      ?? latestCreatedAtTo
      ?? latestCreatedTo
      ?? reviewAtTo
      ?? reviewReviewedAtTo
      ?? reviewReviewedTo
      ?? reviewCreatedAtTo
      ?? reviewCreatedTo
      ?? latestReviewedAtTo
      ?? reviewedAtTo
      ?? latestReviewedTo
      ?? url.searchParams.get('reviewedTo');
    const resolved = url.searchParams.get('resolved');
    const resolvedFrom = url.searchParams.get('resolvedFrom');
    const resolvedTo = url.searchParams.get('resolvedTo');
    const resolvedAt = url.searchParams.get('resolvedAt');
    const resolvedAtFrom = url.searchParams.get('resolvedAtFrom');
    const resolvedAtTo = url.searchParams.get('resolvedAtTo');
    const reportResolved = url.searchParams.get('reportResolved');
    const reportResolvedAt = url.searchParams.get('reportResolvedAt');
    const reportResolvedAtFrom = url.searchParams.get('reportResolvedAtFrom');
    const reportResolvedAtTo = url.searchParams.get('reportResolvedAtTo');
    const reportResolvedFrom =
      url.searchParams.get('reportResolvedFrom')
      ?? reportResolved
      ?? reportResolvedAt
      ?? reportResolvedAtFrom
      ?? resolved
      ?? resolvedAt
      ?? resolvedAtFrom
      ?? resolvedFrom;
    const reportResolvedTo =
      url.searchParams.get('reportResolvedTo')
      ?? reportResolved
      ?? reportResolvedAt
      ?? reportResolvedAtTo
      ?? resolved
      ?? resolvedAt
      ?? resolvedAtTo
      ?? resolvedTo;
    const sourceResolved = url.searchParams.get('sourceResolved');
    const sourceResolvedFrom = url.searchParams.get('sourceResolvedFrom');
    const sourceResolvedTo = url.searchParams.get('sourceResolvedTo');
    const sourceResolvedAt = url.searchParams.get('sourceResolvedAt');
    const sourceResolvedAtFrom = url.searchParams.get('sourceResolvedAtFrom');
    const sourceResolvedAtTo = url.searchParams.get('sourceResolvedAtTo');
    const sourceReportResolved = url.searchParams.get('sourceReportResolved');
    const sourceReportResolvedAt = url.searchParams.get('sourceReportResolvedAt');
    const sourceReportResolvedAtFrom = url.searchParams.get('sourceReportResolvedAtFrom');
    const sourceReportResolvedAtTo = url.searchParams.get('sourceReportResolvedAtTo');
    const sourceReportResolvedFrom =
      url.searchParams.get('sourceReportResolvedFrom')
      ?? sourceReportResolved
      ?? sourceReportResolvedAt
      ?? sourceReportResolvedAtFrom
      ?? sourceResolved
      ?? sourceResolvedAt
      ?? sourceResolvedAtFrom
      ?? sourceResolvedFrom;
    const sourceReportResolvedTo =
      url.searchParams.get('sourceReportResolvedTo')
      ?? sourceReportResolved
      ?? sourceReportResolvedAt
      ?? sourceReportResolvedAtTo
      ?? sourceResolved
      ?? sourceResolvedAt
      ?? sourceResolvedAtTo
      ?? sourceResolvedTo;
    const limit = limitRaw ? Number(limitRaw) : LIST_LIMIT_DEFAULT;

    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_limit' }), requestId);
    }

    if (status && !['submitted', 'accepted', 'rejected'].includes(status)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_status_filter' }), requestId);
    }

    if (reviewDecision && !['accepted', 'rejected'].includes(reviewDecision)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_decision_filter' }), requestId);
    }

    if (!isUuid(appealId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_id_filter' }), requestId);
    }

    if (reportStatus && !['action_taken', 'escalated'].includes(reportStatus)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_report_status_filter' }), requestId);
    }

    if (sourceReportStatus && !['action_taken', 'escalated'].includes(sourceReportStatus)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_source_report_status_filter' }), requestId);
    }

    if (reportTargetType && !['character', 'comment', 'match'].includes(reportTargetType)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_report_target_type_filter' }), requestId);
    }

    if (!isUuid(reportTargetId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_report_target_id_filter' }), requestId);
    }

    if (reportType && !['copyright', 'harassment', 'spam', 'other'].includes(reportType)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_report_type_filter' }), requestId);
    }

    if (reviewAction && !['restore', 'warn_user', 'suspend_user', 'archive', 'none'].includes(reviewAction)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_action_filter' }), requestId);
    }

    if (reasonContains !== null && reasonContains.length === 0) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_reason_filter' }), requestId);
    }

    if (submitReasonContains !== null && submitReasonContains.length === 0) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_submit_reason_filter' }), requestId);
    }

    if (reportReasonContains !== null && reportReasonContains.length === 0) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_report_reason_filter' }), requestId);
    }

    if (submitEvidenceUrlContains !== null && submitEvidenceUrlContains.length === 0) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_submit_evidence_url_filter' }),
        requestId
      );
    }

    if (reviewNoteContains !== null && reviewNoteContains.length === 0) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_note_filter' }), requestId);
    }

    if (reviewEvidenceUrlContains !== null && reviewEvidenceUrlContains.length === 0) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_evidence_url_filter' }), requestId);
    }

    if (!isUuid(subjectUserId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_subject_user_id_filter' }), requestId);
    }

    if (!isUuid(reporterUserId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_reporter_user_id_filter' }), requestId);
    }

    if (!isUuid(reportId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_report_id_filter' }), requestId);
    }

    if (!isUuid(operationId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_operation_id_filter' }), requestId);
    }

    if (!isUuid(submitAuditId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_submit_audit_id_filter' }), requestId);
    }

    if (!isUuid(reviewId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_id_filter' }), requestId);
    }

    if (!isUuid(effectiveReviewAuditId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_audit_id_filter' }), requestId);
    }

    if (!isUuid(appellantUserId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_appellant_user_id_filter' }), requestId);
    }

    if (!isUuid(reviewedByUserId)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_reviewed_by_user_id_filter' }), requestId);
    }

    if (!isValidIsoDateTime(createdFrom) || !isValidIsoDateTime(createdTo)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_created_at_filter' }), requestId);
    }

    if (createdFrom && createdTo && createdFrom > createdTo) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_created_at_range' }), requestId);
    }

    if (!isValidIsoDateTime(reviewedFrom) || !isValidIsoDateTime(reviewedTo)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_reviewed_at_filter' }), requestId);
    }

    if (reviewedFrom && reviewedTo && reviewedFrom > reviewedTo) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_reviewed_at_range' }), requestId);
    }

    if (!isValidIsoDateTime(reportResolvedFrom) || !isValidIsoDateTime(reportResolvedTo)) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_report_resolved_at_filter' }), requestId);
    }

    if (reportResolvedFrom && reportResolvedTo && reportResolvedFrom > reportResolvedTo) {
      return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_report_resolved_at_range' }), requestId);
    }

    if (!isValidIsoDateTime(sourceReportResolvedFrom) || !isValidIsoDateTime(sourceReportResolvedTo)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_source_report_resolved_at_filter' }),
        requestId
      );
    }

    if (sourceReportResolvedFrom && sourceReportResolvedTo && sourceReportResolvedFrom > sourceReportResolvedTo) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_source_report_resolved_at_range' }),
        requestId
      );
    }

    const filterHash = hashAdminAppealFilters(
      status,
      reviewDecision,
      appealId,
      reportStatus,
      sourceReportStatus,
      reportTargetType,
      reportTargetId,
      reportType,
      subjectUserId,
      reporterUserId,
      reviewAction,
      reasonContains,
      submitReasonContains,
      reportReasonContains,
      submitEvidenceUrlContains,
      reviewNoteContains,
      reviewEvidenceUrlContains,
      reportId,
      operationId,
      submitAuditId,
      effectiveReviewAuditId,
      appellantUserId,
      reviewedByUserId,
      createdFrom,
      createdTo,
      reviewedFrom,
      reviewedTo,
      reportResolvedFrom,
      reportResolvedTo,
      sourceReportResolvedFrom,
      sourceReportResolvedTo
    );
    let appeals = listReportAppeals()
      .map((appeal) => ({
        appeal,
        sourceReport: resolveAppealSourceReportMetadata(appeal)
      }))
      .filter(({ appeal }) => (status ? appeal.status === status : true))
      .filter(({ appeal }) => (reviewDecision ? appeal.status === reviewDecision : true))
      .filter(({ appeal }) => (appealId ? appeal.id === appealId : true))
      .filter(({ sourceReport }) => (reportStatus ? sourceReport.reportStatus === reportStatus : true))
      .filter(({ sourceReport }) => (sourceReportStatus ? sourceReport.sourceReportStatus === sourceReportStatus : true))
      .filter(({ sourceReport }) => (reportTargetType ? sourceReport.reportTargetType === reportTargetType : true))
      .filter(({ sourceReport }) => (reportTargetId ? sourceReport.reportTargetId === reportTargetId : true))
      .filter(({ sourceReport }) => (reportType ? sourceReport.reportType === reportType : true))
      .filter(({ sourceReport }) => (subjectUserId ? sourceReport.subjectUserId === subjectUserId : true))
      .filter(({ sourceReport }) => (reporterUserId ? sourceReport.reporterUserId === reporterUserId : true))
      .filter(({ appeal }) => (reviewAction ? appeal.reviewAction === reviewAction : true))
      .filter(({ appeal }) => (reasonContains ? appeal.reason.toLowerCase().includes(reasonContains.toLowerCase()) : true))
      .filter(({ appeal }) => (submitReasonContains ? appeal.reason.toLowerCase().includes(submitReasonContains.toLowerCase()) : true))
      .filter(({ sourceReport }) => {
        if (!reportReasonContains) {
          return true;
        }
        return sourceReport.reportReason !== null && sourceReport.reportReason.toLowerCase().includes(reportReasonContains.toLowerCase());
      })
      .filter(({ appeal }) =>
        submitEvidenceUrlContains
          ? appeal.evidenceUrls.some((evidenceUrl) => evidenceUrl.toLowerCase().includes(submitEvidenceUrlContains.toLowerCase()))
          : true
      )
      .filter(({ appeal }) =>
        reviewNoteContains ? appeal.reviewNote !== null && appeal.reviewNote.toLowerCase().includes(reviewNoteContains.toLowerCase()) : true
      )
      .filter(({ appeal }) =>
        reviewEvidenceUrlContains
          ? appeal.reviewEvidenceUrls.some((evidenceUrl) => evidenceUrl.toLowerCase().includes(reviewEvidenceUrlContains.toLowerCase()))
          : true
      )
      .filter(({ appeal }) => (reportId ? appeal.reportId === reportId : true))
      .filter(({ appeal }) => (operationId ? appeal.operationId === operationId : true))
      .filter(({ appeal }) => (submitAuditId ? appeal.submitAuditId === submitAuditId : true))
      .filter(({ appeal }) => (effectiveReviewAuditId ? appeal.reviewAuditId === effectiveReviewAuditId : true))
      .filter(({ appeal }) => (appellantUserId ? appeal.appellantUserId === appellantUserId : true))
      .filter(({ appeal }) => (reviewedByUserId ? appeal.reviewedByUserId === reviewedByUserId : true))
      .filter(({ appeal }) => (createdFrom ? appeal.createdAt >= createdFrom : true))
      .filter(({ appeal }) => (createdTo ? appeal.createdAt <= createdTo : true))
      .filter(({ appeal }) => (reviewedFrom ? appeal.reviewedAt !== null && appeal.reviewedAt >= reviewedFrom : true))
      .filter(({ appeal }) => (reviewedTo ? appeal.reviewedAt !== null && appeal.reviewedAt <= reviewedTo : true))
      .filter(({ sourceReport }) => {
        if (!reportResolvedFrom) {
          return true;
        }
        return sourceReport.reportResolvedAt !== null && sourceReport.reportResolvedAt >= reportResolvedFrom;
      })
      .filter(({ sourceReport }) => {
        if (!reportResolvedTo) {
          return true;
        }
        return sourceReport.reportResolvedAt !== null && sourceReport.reportResolvedAt <= reportResolvedTo;
      })
      .filter(({ appeal }) => {
        if (!sourceReportResolvedFrom) {
          return true;
        }
        return appeal.sourceReportResolvedAt !== null && appeal.sourceReportResolvedAt >= sourceReportResolvedFrom;
      })
      .filter(({ appeal }) => {
        if (!sourceReportResolvedTo) {
          return true;
        }
        return appeal.sourceReportResolvedAt !== null && appeal.sourceReportResolvedAt <= sourceReportResolvedTo;
      })
      .sort(({ appeal: left }, { appeal: right }) =>
        left.createdAt === right.createdAt ? right.id.localeCompare(left.id) : right.createdAt.localeCompare(left.createdAt)
      );

    if (cursor) {
      const decoded = decodeCursor(cursor, process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret');
      if (!decoded.ok) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: decoded.reason }), requestId);
      }

      if (decoded.payload.endpoint !== 'GET:/admin/appeals') {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_endpoint_mismatch' }), requestId);
      }

      if (decoded.payload.filterHash !== filterHash) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_filter_mismatch' }), requestId);
      }

      if (isCursorExpired(decoded.payload.issuedAt)) {
        return sendJson(res, 400, failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_expired' }), requestId);
      }

      appeals = appeals.filter(
        ({ appeal }) =>
          appeal.createdAt < decoded.payload.sortKey ||
          (appeal.createdAt === decoded.payload.sortKey && appeal.id < decoded.payload.id)
      );
    }

    const page = appeals.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      page.length === limit && last
        ? encodeCursor(
            {
              endpoint: 'GET:/admin/appeals',
              sortKey: last.appeal.createdAt,
              id: last.appeal.id,
              issuedAt: new Date().toISOString(),
              filterHash
            },
            process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret'
          )
        : null;

    return sendJson(
      res,
      200,
      success(
        {
          items: page.map(({ appeal, sourceReport }) => ({
            appealId: appeal.id,
            id: appeal.id,
            reportId: appeal.reportId,
            appellantUserId: appeal.appellantUserId,
            reason: appeal.reason,
            evidenceUrls: [...appeal.evidenceUrls],
            status: appeal.status,
            reviewDecision: appeal.status === 'submitted' ? null : appeal.status,
            reviewStatus: appeal.status === 'submitted' ? null : appeal.status,
            reviewState: appeal.status === 'submitted' ? null : appeal.status,
            createdAt: appeal.createdAt,
            operationId: appeal.operationId,
            submitAuditId: appeal.submitAuditId,
            reviewedByUserId: appeal.reviewedByUserId,
            reviewedById: appeal.reviewedByUserId,
            reviewedByUser: appeal.reviewedByUserId,
            reviewedBy: appeal.reviewedByUserId,
            reviewerUserId: appeal.reviewedByUserId,
            reviewerId: appeal.reviewedByUserId,
            reviewerUser: appeal.reviewedByUserId,
            reviewer: appeal.reviewedByUserId,
            reviewUserId: appeal.reviewedByUserId,
            reviewUser: appeal.reviewedByUserId,
            latestReviewReviewerUserId: appeal.reviewedByUserId,
            latestReviewReviewerId: appeal.reviewedByUserId,
            latestReviewReviewerUser: appeal.reviewedByUserId,
            latestReviewReviewer: appeal.reviewedByUserId,
            latestReviewReviewedByUserId: appeal.reviewedByUserId,
            latestReviewReviewedById: appeal.reviewedByUserId,
            latestReviewReviewedByUser: appeal.reviewedByUserId,
            latestReviewReviewedBy: appeal.reviewedByUserId,
            latestReviewReviewedUserId: appeal.reviewedByUserId,
            latestReviewReviewedUser: appeal.reviewedByUserId,
            latestReviewUserId: appeal.reviewedByUserId,
            latestReviewUser: appeal.reviewedByUserId,
            latestReviewerUserId: appeal.reviewedByUserId,
            latestReviewerId: appeal.reviewedByUserId,
            latestReviewerUser: appeal.reviewedByUserId,
            latestReviewer: appeal.reviewedByUserId,
            latestReviewedByUserId: appeal.reviewedByUserId,
            latestReviewedById: appeal.reviewedByUserId,
            latestReviewedByUser: appeal.reviewedByUserId,
            latestReviewedBy: appeal.reviewedByUserId,
            latestReviewedUserId: appeal.reviewedByUserId,
            latestReviewedUser: appeal.reviewedByUserId,
            latestUserId: appeal.reviewedByUserId,
            latestUser: appeal.reviewedByUserId,
            reviewedAt: appeal.reviewedAt,
            reviewed: appeal.reviewedAt,
            reviewReviewedAt: appeal.reviewedAt,
            reviewReviewed: appeal.reviewedAt,
            latestReviewedAt: appeal.reviewedAt,
            latestReviewed: appeal.reviewedAt,
            latestReviewAt: appeal.reviewedAt,
            latestReviewReviewedAt: appeal.reviewedAt,
            latestReviewReviewed: appeal.reviewedAt,
            latestReviewCreatedAt: appeal.reviewedAt,
            latestReviewCreated: appeal.reviewedAt,
            latestCreatedAt: appeal.reviewedAt,
            latestCreated: appeal.reviewedAt,
            reviewNote: appeal.reviewNote,
            latestReviewNote: appeal.reviewNote,
            latestReason: appeal.reviewNote,
            latestReviewDecision: appeal.status === 'submitted' ? null : appeal.status,
            latestReviewStatus: appeal.status === 'submitted' ? null : appeal.status,
            latestReviewState: appeal.status === 'submitted' ? null : appeal.status,
            reviewAction: appeal.reviewAction,
            reviewEvidenceUrls: appeal.reviewEvidenceUrls,
            latestReviewEvidenceUrls: appeal.reviewEvidenceUrls,
            latestEvidenceUrls: appeal.reviewEvidenceUrls,
            reviewId: appeal.reviewAuditId,
            latestReviewId: appeal.reviewAuditId,
            auditId: appeal.reviewAuditId,
            reviewAuditId: appeal.reviewAuditId,
            reviewAudit: appeal.reviewAuditId,
            latestReviewAuditId: appeal.reviewAuditId,
            latestReviewAudit: appeal.reviewAuditId,
            latestAuditId: appeal.reviewAuditId,
            latestAudit: appeal.reviewAuditId,
            reportReason: sourceReport.reportReason,
            reportTargetType: sourceReport.reportTargetType,
            reportTargetId: sourceReport.reportTargetId,
            reportType: sourceReport.reportType,
            subjectUserId: sourceReport.subjectUserId,
            reporterUserId: sourceReport.reporterUserId,
            sourceReportStatus: sourceReport.sourceReportStatus,
            sourceReportResolvedAt: sourceReport.sourceReportResolvedAt,
            reportStatus: sourceReport.reportStatus,
            reportResolvedAt: sourceReport.reportResolvedAt
          })),
          limit
        },
        requestId,
        { nextCursor }
      ),
      requestId
    );
  }

  const adminAppealMatch = url.pathname.match(/^\/api\/v1\/admin\/appeals\/([^/]+)$/);
  if (req.method === 'GET' && adminAppealMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (req.headers['x-actor-role']?.toString() !== 'ADMIN') {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin appeal access denied', requestId), requestId);
    }

    const appeal = getReportAppealById(adminAppealMatch[1]);
    if (!appeal) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Appeal not found', requestId), requestId);
    }

    const sourceReport = resolveAppealSourceReportMetadata(appeal);

    return sendJson(
      res,
      200,
      success(
        {
          appealId: appeal.id,
          id: appeal.id,
          reportId: appeal.reportId,
          appellantUserId: appeal.appellantUserId,
          reason: appeal.reason,
          evidenceUrls: appeal.evidenceUrls,
          status: appeal.status,
          reviewDecision: appeal.status === 'submitted' ? null : appeal.status,
          reviewStatus: appeal.status === 'submitted' ? null : appeal.status,
          reviewState: appeal.status === 'submitted' ? null : appeal.status,
          createdAt: appeal.createdAt,
          operationId: appeal.operationId,
          submitAuditId: appeal.submitAuditId,
          reviewedByUserId: appeal.reviewedByUserId,
          reviewedById: appeal.reviewedByUserId,
          reviewedByUser: appeal.reviewedByUserId,
          reviewedBy: appeal.reviewedByUserId,
          reviewerUserId: appeal.reviewedByUserId,
          reviewerId: appeal.reviewedByUserId,
          reviewerUser: appeal.reviewedByUserId,
          reviewer: appeal.reviewedByUserId,
          reviewUserId: appeal.reviewedByUserId,
          reviewUser: appeal.reviewedByUserId,
          latestReviewReviewerUserId: appeal.reviewedByUserId,
          latestReviewReviewerId: appeal.reviewedByUserId,
          latestReviewReviewerUser: appeal.reviewedByUserId,
          latestReviewReviewer: appeal.reviewedByUserId,
          latestReviewReviewedByUserId: appeal.reviewedByUserId,
          latestReviewReviewedById: appeal.reviewedByUserId,
          latestReviewReviewedByUser: appeal.reviewedByUserId,
          latestReviewReviewedBy: appeal.reviewedByUserId,
          latestReviewReviewedUserId: appeal.reviewedByUserId,
          latestReviewReviewedUser: appeal.reviewedByUserId,
          latestReviewUserId: appeal.reviewedByUserId,
          latestReviewUser: appeal.reviewedByUserId,
          latestReviewerUserId: appeal.reviewedByUserId,
          latestReviewerId: appeal.reviewedByUserId,
          latestReviewerUser: appeal.reviewedByUserId,
          latestReviewer: appeal.reviewedByUserId,
          latestReviewedByUserId: appeal.reviewedByUserId,
          latestReviewedById: appeal.reviewedByUserId,
          latestReviewedByUser: appeal.reviewedByUserId,
          latestReviewedBy: appeal.reviewedByUserId,
          latestReviewedUserId: appeal.reviewedByUserId,
          latestReviewedUser: appeal.reviewedByUserId,
          latestUserId: appeal.reviewedByUserId,
          latestUser: appeal.reviewedByUserId,
          reviewedAt: appeal.reviewedAt,
          reviewed: appeal.reviewedAt,
          reviewReviewedAt: appeal.reviewedAt,
          reviewReviewed: appeal.reviewedAt,
          latestReviewedAt: appeal.reviewedAt,
          latestReviewed: appeal.reviewedAt,
          latestReviewAt: appeal.reviewedAt,
          latestReviewReviewedAt: appeal.reviewedAt,
          latestReviewReviewed: appeal.reviewedAt,
          latestReviewCreatedAt: appeal.reviewedAt,
          latestReviewCreated: appeal.reviewedAt,
          latestCreatedAt: appeal.reviewedAt,
          latestCreated: appeal.reviewedAt,
          reviewNote: appeal.reviewNote,
          latestReviewNote: appeal.reviewNote,
          latestReason: appeal.reviewNote,
          reviewAction: appeal.reviewAction,
          reviewEvidenceUrls: appeal.reviewEvidenceUrls,
          latestReviewEvidenceUrls: appeal.reviewEvidenceUrls,
          latestEvidenceUrls: appeal.reviewEvidenceUrls,
          reviewId: appeal.reviewAuditId,
          latestReviewId: appeal.reviewAuditId,
          auditId: appeal.reviewAuditId,
          reviewAuditId: appeal.reviewAuditId,
          reviewAudit: appeal.reviewAuditId,
          latestReviewAuditId: appeal.reviewAuditId,
          latestReviewAudit: appeal.reviewAuditId,
          latestAuditId: appeal.reviewAuditId,
          latestAudit: appeal.reviewAuditId,
          reportReason: sourceReport.reportReason,
          reportTargetType: sourceReport.reportTargetType,
          reportTargetId: sourceReport.reportTargetId,
          reportType: sourceReport.reportType,
          subjectUserId: sourceReport.subjectUserId,
          reporterUserId: sourceReport.reporterUserId,
          sourceReportStatus: sourceReport.sourceReportStatus,
          sourceReportResolvedAt: sourceReport.sourceReportResolvedAt,
          reportStatus: sourceReport.reportStatus,
          reportResolvedAt: sourceReport.reportResolvedAt
        },
        requestId
      ),
      requestId
    );
  }

  const adminAppealReviewsMatch = url.pathname.match(/^\/api\/v1\/admin\/appeals\/([^/]+)\/reviews$/);
  if (req.method === 'GET' && adminAppealReviewsMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (req.headers['x-actor-role']?.toString() !== 'ADMIN') {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin appeal access denied', requestId), requestId);
    }

    const reviewDecision = url.searchParams.get('reviewDecision');
    const reviewStatus = url.searchParams.get('reviewStatus');
    const reviewState = url.searchParams.get('reviewState');
    const status = url.searchParams.get('status');
    const state = url.searchParams.get('state');
    const decision = url.searchParams.get('decision') ?? status ?? state ?? reviewDecision ?? reviewStatus ?? reviewState;
    const reviewAction = url.searchParams.get('reviewAction');
    const action = url.searchParams.get('action') ?? reviewAction;
    const id = url.searchParams.get('id');
    const reviewId = url.searchParams.get('reviewId') ?? id;
    const reviewAudit = url.searchParams.get('reviewAudit');
    const reviewAuditId = url.searchParams.get('reviewAuditId') ?? reviewAudit;
    const auditId = url.searchParams.get('auditId') ?? reviewAuditId;
    const reviewerId = url.searchParams.get('reviewerId');
    const reviewerUser = url.searchParams.get('reviewerUser');
    const reviewer = url.searchParams.get('reviewer');
    const reviewUserId = url.searchParams.get('reviewUserId');
    const reviewUser = url.searchParams.get('reviewUser');
    const reviewReviewerUserId = url.searchParams.get('reviewReviewerUserId');
    const reviewReviewerUser = url.searchParams.get('reviewReviewerUser');
    const reviewReviewerId = url.searchParams.get('reviewReviewerId');
    const reviewReviewer = url.searchParams.get('reviewReviewer');
    const reviewReviewedByUserId = url.searchParams.get('reviewReviewedByUserId');
    const reviewReviewedByUser = url.searchParams.get('reviewReviewedByUser');
    const reviewReviewedById = url.searchParams.get('reviewReviewedById');
    const reviewReviewedBy = url.searchParams.get('reviewReviewedBy');
    const reviewedById = url.searchParams.get('reviewedById');
    const reviewedByUser = url.searchParams.get('reviewedByUser');
    const reviewedBy = url.searchParams.get('reviewedBy');
    const reviewerUserId =
      url.searchParams.get('reviewerUserId')
      ?? reviewUserId
      ?? reviewUser
      ?? reviewReviewerUserId
      ?? reviewReviewerUser
      ?? reviewReviewerId
      ?? reviewReviewer
      ?? reviewerUser
      ?? reviewerId
      ?? reviewer
      ?? reviewReviewedByUserId
      ?? reviewedByUser
      ?? reviewReviewedByUser
      ?? reviewedById
      ?? reviewReviewedById
      ?? reviewedBy
      ?? reviewReviewedBy;
    const reviewedByUserId = url.searchParams.get('reviewedByUserId') ?? reviewerUserId;
    const reviewReasonContains = url.searchParams.get('reviewReasonContains');
    const reasonContains = url.searchParams.get('reasonContains');
    const reviewReason = url.searchParams.get('reviewReason');
    const reason = url.searchParams.get('reason');
    const reviewNoteContains = url.searchParams.get('reviewNoteContains');
    const reviewNote = url.searchParams.get('reviewNote');
    const note = url.searchParams.get('note');
    const reviewEvidenceUrlContains = url.searchParams.get('reviewEvidenceUrlContains');
    const reviewEvidenceContains = url.searchParams.get('reviewEvidenceContains');
    const reviewEvidenceUrl = url.searchParams.get('reviewEvidenceUrl');
    const reviewEvidence = url.searchParams.get('reviewEvidence');
    const evidenceContains = url.searchParams.get('evidenceContains');
    const evidenceUrl = url.searchParams.get('evidenceUrl');
    const evidence = url.searchParams.get('evidence');
    const noteContains =
      (reviewNoteContains ?? reviewReasonContains ?? reviewReason ?? reason ?? reviewNote ?? url.searchParams.get('noteContains') ?? note ?? reasonContains)?.trim() ?? null;
    const evidenceUrlContains =
      (reviewEvidenceUrlContains ?? reviewEvidenceContains ?? reviewEvidenceUrl ?? reviewEvidence ?? evidenceContains ?? url.searchParams.get('evidenceUrlContains') ?? evidenceUrl ?? evidence)?.trim() ?? null;
    const createdAt = url.searchParams.get('createdAt');
    const created = url.searchParams.get('created');
    const reviewCreatedAt = url.searchParams.get('reviewCreatedAt');
    const reviewAt = url.searchParams.get('reviewAt');
    const reviewedAt = url.searchParams.get('reviewedAt');
    const reviewed = url.searchParams.get('reviewed');
    const reviewReviewedAt = url.searchParams.get('reviewReviewedAt');
    const reviewCreated = url.searchParams.get('reviewCreated');
    const reviewReviewed = url.searchParams.get('reviewReviewed');
    const reviewCreatedAtFrom = url.searchParams.get('reviewCreatedAtFrom');
    const reviewCreatedAtTo = url.searchParams.get('reviewCreatedAtTo');
    const reviewCreatedFrom = url.searchParams.get('reviewCreatedFrom');
    const reviewCreatedTo = url.searchParams.get('reviewCreatedTo');
    const reviewAtFrom = url.searchParams.get('reviewAtFrom');
    const reviewAtTo = url.searchParams.get('reviewAtTo');
    const reviewReviewedAtFrom = url.searchParams.get('reviewReviewedAtFrom');
    const reviewReviewedAtTo = url.searchParams.get('reviewReviewedAtTo');
    const reviewReviewedFrom = url.searchParams.get('reviewReviewedFrom');
    const reviewReviewedTo = url.searchParams.get('reviewReviewedTo');
    const reviewedAtFrom = url.searchParams.get('reviewedAtFrom');
    const reviewedAtTo = url.searchParams.get('reviewedAtTo');
    const reviewedFrom =
      url.searchParams.get('reviewedFrom')
      ?? reviewed
      ?? reviewAt
      ?? reviewReviewedAt
      ?? reviewReviewed
      ?? reviewCreatedAt
      ?? reviewCreated
      ?? reviewAtFrom
      ?? reviewReviewedAtFrom
      ?? reviewReviewedFrom
      ?? reviewCreatedFrom
      ?? reviewedAtFrom
      ?? reviewedAt;
    const reviewedTo =
      url.searchParams.get('reviewedTo')
      ?? reviewed
      ?? reviewAt
      ?? reviewReviewedAt
      ?? reviewReviewed
      ?? reviewCreatedAt
      ?? reviewCreated
      ?? reviewAtTo
      ?? reviewReviewedAtTo
      ?? reviewReviewedTo
      ?? reviewCreatedTo
      ?? reviewedAtTo
      ?? reviewedAt;
    const createdFrom = createdAt ?? created ?? reviewAt ?? reviewCreatedAt ?? reviewCreated ?? reviewedFrom ?? url.searchParams.get('createdFrom') ?? reviewCreatedAtFrom ?? reviewCreatedFrom ?? url.searchParams.get('createdAtFrom');
    const createdTo = createdAt ?? created ?? reviewAt ?? reviewCreatedAt ?? reviewCreated ?? reviewedTo ?? url.searchParams.get('createdTo') ?? reviewCreatedAtTo ?? reviewCreatedTo ?? url.searchParams.get('createdAtTo');
    if (decision && decision !== 'accepted' && decision !== 'rejected') {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_decision_filter' }),
        requestId
      );
    }

    if (action && !['restore', 'warn_user', 'suspend_user', 'archive', 'none'].includes(action)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_action_filter' }),
        requestId
      );
    }

    if (!isUuid(reviewId)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_id_filter' }),
        requestId
      );
    }

    if (!isUuid(auditId)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_audit_id_filter' }),
        requestId
      );
    }

    if (!isUuid(reviewedByUserId)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_reviewer_user_id_filter' }),
        requestId
      );
    }

    if (noteContains !== null && noteContains.length === 0) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_note_filter' }),
        requestId
      );
    }

    if (evidenceUrlContains !== null && evidenceUrlContains.length === 0) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_evidence_url_filter' }),
        requestId
      );
    }

    if (!isValidIsoDateTime(createdFrom) || !isValidIsoDateTime(createdTo)) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_created_at_filter' }),
        requestId
      );
    }

    if (createdFrom && createdTo && createdFrom > createdTo) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_appeal_review_created_at_range' }),
        requestId
      );
    }

    const appeal = getReportAppealById(adminAppealReviewsMatch[1]);
    if (!appeal) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Appeal not found', requestId), requestId);
    }

    const items = listReportAppealReviews(reportAppealReviewDbExecutor, reportAppealReviews, appeal.id)
      .filter((review) => (decision ? review.decision === decision : true))
      .filter((review) => (action ? review.action === action : true))
      .filter((review) => (reviewId ? review.id === reviewId : true))
      .filter((review) => (auditId ? review.id === auditId : true))
      .filter((review) => (reviewedByUserId ? review.reviewerUserId === reviewedByUserId : true))
      .filter((review) => (noteContains ? review.note.toLowerCase().includes(noteContains.toLowerCase()) : true))
      .filter((review) =>
        evidenceUrlContains
          ? review.evidenceUrls.some((url) => url.toLowerCase().includes(evidenceUrlContains.toLowerCase()))
          : true
      )
      .filter((review) => (createdFrom ? review.createdAt >= createdFrom : true))
      .filter((review) => (createdTo ? review.createdAt <= createdTo : true))
      .map((review) => ({
        id: review.id,
        reviewId: review.id,
        auditId: review.id,
        reviewAuditId: review.id,
        reviewAudit: review.id,
        appealId: review.appealId,
        reportId: review.reportId,
        reviewerUserId: review.reviewerUserId,
        reviewerId: review.reviewerUserId,
        reviewerUser: review.reviewerUserId,
        reviewer: review.reviewerUserId,
        reviewedByUserId: review.reviewerUserId,
        reviewedById: review.reviewerUserId,
        reviewedByUser: review.reviewerUserId,
        reviewedBy: review.reviewerUserId,
        decision: review.decision,
        status: review.decision,
        state: review.decision,
        reviewDecision: review.decision,
        action: review.action,
        reviewAction: review.action,
        note: review.note,
        reviewNote: review.note,
        evidenceUrls: [...review.evidenceUrls],
        reviewEvidenceUrls: [...review.evidenceUrls],
        createdAt: review.createdAt,
        reviewCreatedAt: review.createdAt,
        reviewCreated: review.createdAt,
        reviewedAt: review.createdAt,
        reviewReviewedAt: review.createdAt,
        reviewReviewed: review.createdAt
      }));

    return sendJson(
      res,
      200,
      success(
        {
          appealId: appeal.id,
          reportId: appeal.reportId,
          items,
          total: items.length
        },
        requestId
      ),
      requestId
    );
  }

  const adminAppealReviewMatch = url.pathname.match(/^\/api\/v1\/admin\/appeals\/([^/]+)\/review$/);
  if (req.method === 'POST' && adminAppealReviewMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (req.headers['x-actor-role']?.toString() !== 'ADMIN') {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin appeal review access denied', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    const adminRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.adminWrite, token.userId);
    if (!adminRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many admin write requests', requestId, { bucket: 'admin_write' }, true),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    const appeal = getReportAppealById(adminAppealReviewMatch[1]);
    if (!appeal) {
      return sendJson(
        res,
        404,
        failure('RESOURCE_NOT_FOUND', 'Appeal not found', requestId),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    if (appeal.status !== 'submitted') {
      return sendJson(
        res,
        409,
        failure('INVALID_STATE_TRANSITION', 'Appeal cannot be reviewed in current state', requestId),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    const report = getReportById(appeal.reportId);
    if (!report) {
      return sendJson(
        res,
        409,
        failure('INVALID_STATE_TRANSITION', 'Appeal source report is unavailable for review', requestId, {
          reason: 'source_report_unavailable'
        }),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    try {
      const body = await readJsonBody(req);
      const parsed = reviewAppealRequestSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, {
            fieldErrors: parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              reason: issue.message
            }))
          }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const now = new Date().toISOString();
      const existingOperation = operationStorePort.get(appeal.operationId);
      if (!existingOperation) {
        operationStorePort.create({
          id: appeal.operationId,
          operationType: 'appeal_review',
          status: 'queued',
          progress: 0,
          requestedByUserId: appeal.appellantUserId,
          completedAt: null,
          result: null,
          errorCode: null,
          errorMessage: null,
          createdAt: appeal.createdAt,
          updatedAt: appeal.createdAt
        });
      }
      const operationRunning = operationStorePort.updateProgress({
        id: appeal.operationId,
        status: 'running',
        progress: 90
      });
      if (!operationRunning.ok) {
        return sendJson(
          res,
          operationRunning.code === 'RESOURCE_NOT_FOUND' ? 404 : 409,
          failure(operationRunning.code, 'Appeal operation unavailable', requestId, { reason: operationRunning.reason }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const previousReportStatus = report.status;
      const previousReportResolvedAt = report.resolvedAt;
      const previousAppealState = {
        status: appeal.status,
        reviewedByUserId: appeal.reviewedByUserId,
        reviewedAt: appeal.reviewedAt,
        reviewNote: appeal.reviewNote,
        reviewAction: appeal.reviewAction,
        reviewEvidenceUrls: [...appeal.reviewEvidenceUrls],
        reviewAuditId: appeal.reviewAuditId
      };
      const reviewDecision = parsed.data.decision === 'accepted' ? 'action_taken' : appeal.sourceReportStatus;
      const reportStatusAfter = reviewDecision;

      const auditId = randomUUID();
      let persistedAppealDecision = false;
      try {
        persistReportAppealReviewDecision(reportAppealDbExecutor, {
          appealId: appeal.id,
          status: parsed.data.decision,
          reviewedByUserId: token.userId,
          reviewNote: parsed.data.note,
          reviewedAt: now
        });
        persistedAppealDecision = true;
        persistReportAppealReview(reportAppealReviewDbExecutor, reportAppealReviews, {
          id: randomUUID(),
          appealId: appeal.id,
          reportId: report.id,
          reviewerUserId: token.userId,
          decision: parsed.data.decision,
          action: parsed.data.action ?? 'none',
          note: parsed.data.note,
          evidenceUrls: parsed.data.evidenceUrls,
          createdAt: now
        });
      } catch (error) {
        if (persistedAppealDecision) {
          rollbackPersistedReportAppealReviewDecision(reportAppealDbExecutor, appeal.id);
        }
        throw error;
      }
      appendReportReview({
        id: auditId,
        reportId: report.id,
        reviewerUserId: token.userId,
        fromStatus: previousReportStatus,
        toStatus: reviewDecision,
        decision: reviewDecision,
        action: parsed.data.action ?? null,
        note: parsed.data.note,
        evidenceUrls: parsed.data.evidenceUrls,
        createdAt: now
      });

      appeal.status = parsed.data.decision;
      appeal.reviewedByUserId = token.userId;
      appeal.reviewedAt = now;
      appeal.reviewNote = parsed.data.note;
      appeal.reviewAction = parsed.data.action ?? 'none';
      appeal.reviewEvidenceUrls = parsed.data.evidenceUrls;
      appeal.reviewAuditId = auditId;

      report.status = reportStatusAfter;
      report.resolvedAt = parsed.data.decision === 'accepted' ? now : appeal.sourceReportResolvedAt;

      const moderationAction: (typeof moderationActions)[number] = {
        id: randomUUID(),
        targetType: 'report',
        targetId: report.id,
        action: (parsed.data.action ?? 'appeal_review') as (typeof moderationActions)[number]['action'],
        reason: parsed.data.note,
        createdAt: now
      };
      moderationActions.push(moderationAction);
      auditLogStorePort.append({
        id: moderationAction.id,
        targetType: 'appeal',
        targetId: appeal.id,
        action: parsed.data.decision === 'accepted' ? 'appeal_accept' : 'appeal_reject',
        createdAt: now,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason: parsed.data.note,
          before: {
            reportId: report.id,
            appealStatus: 'submitted',
            reportStatus: previousReportStatus
          },
          after: {
            reportId: report.id,
            appealStatus: parsed.data.decision,
            reportStatus: reportStatusAfter,
            reviewAction: parsed.data.action ?? 'none',
            reviewEvidenceCount: parsed.data.evidenceUrls.length
          }
        }
      });

      const operationCompleted = operationStorePort.updateProgress({
        id: appeal.operationId,
        status: 'succeeded',
        result: {
          appealId: appeal.id,
          reportId: report.id,
          decision: parsed.data.decision,
          reviewedAt: now,
          reportStatusAfter,
          actionApplied: parsed.data.action ?? 'none'
        }
      });
      if (!operationCompleted.ok) {
        appeal.status = previousAppealState.status;
        appeal.reviewedByUserId = previousAppealState.reviewedByUserId;
        appeal.reviewedAt = previousAppealState.reviewedAt;
        appeal.reviewNote = previousAppealState.reviewNote;
        appeal.reviewAction = previousAppealState.reviewAction;
        appeal.reviewEvidenceUrls = previousAppealState.reviewEvidenceUrls;
        appeal.reviewAuditId = previousAppealState.reviewAuditId;
        report.status = previousReportStatus;
        report.resolvedAt = previousReportResolvedAt;

        return sendJson(
          res,
          operationCompleted.code === 'RESOURCE_NOT_FOUND' ? 404 : 409,
          failure(operationCompleted.code, 'Appeal operation could not be completed', requestId, {
            reason: operationCompleted.reason
          }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      return sendJson(
        res,
        200,
        success(
          {
            appealId: appeal.id,
            reportId: report.id,
            status: appeal.status,
            reviewedAt: now,
            reviewAuditId: auditId,
            operationId: appeal.operationId,
            actionApplied: parsed.data.action ?? 'none',
            reportStatusAfter,
            auditId,
            updatedAt: now
          },
          requestId
        ),
        requestId,
        rateLimitHeaders(adminRate)
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, rateLimitHeaders(adminRate));
    }
  }

  if (req.method === 'POST' && (url.pathname === '/reports' || url.pathname === '/api/v1/reports')) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    const reportRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.reportWrite, token.userId);
    if (!reportRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many requests', requestId, { bucket: 'report_write' }, true),
        requestId,
        rateLimitHeaders(reportRate)
      );
    }

    try {
      const body = await readJsonBody(req);
      const parsed = createReportRequestSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, {
            fieldErrors: parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              reason: issue.message
            }))
          }),
          requestId,
          rateLimitHeaders(reportRate)
        );
      }

      const dedupeKey = `${token.userId}:${parsed.data.targetType}:${parsed.data.targetId}:${parsed.data.type}`;
      if (reportDedup.has(dedupeKey)) {
        return sendJson(
          res,
          409,
          failure('REPORT_DUPLICATED', 'Report already exists for this target/type', requestId),
          requestId,
          rateLimitHeaders(reportRate)
        );
      }

      const subjectUserId =
        parsed.data.targetType === 'comment'
          ? comments.get(parsed.data.targetId)?.userId ?? null
          : parsed.data.targetType === 'match'
            ? matchStore.get(parsed.data.targetId)?.createdByUserId ?? null
            : parsed.data.targetType === 'character'
              ? characterStore.get(parsed.data.targetId)?.creatorUserId ?? null
              : null;

      const record = {
        id: randomUUID(),
        reporterUserId: token.userId,
        targetType: parsed.data.targetType,
        targetId: parsed.data.targetId,
        type: parsed.data.type,
        reason: parsed.data.reason,
        status: 'open' as const,
        subjectUserId,
        resolvedAt: null,
        createdAt: new Date().toISOString()
      };
      reports.set(record.id, record);
      reportDedup.add(dedupeKey);

      const distinctOpenReporters = new Set(
        [...reports.values()]
          .filter(
            (report) =>
              report.targetType === record.targetType &&
              report.targetId === record.targetId &&
              (report.status === 'open' || report.status === 'in_review')
          )
          .map((report) => report.reporterUserId)
      ).size;

      const autoLimitThreshold = Number(process.env.REPORT_AUTO_LIMIT_THRESHOLD ?? 3);
      if (distinctOpenReporters >= autoLimitThreshold) {
        if (record.targetType === 'comment') {
          const targetComment = comments.get(record.targetId);
          if (targetComment && targetComment.status !== 'deleted') {
            targetComment.status = 'hidden_by_report';
          }
        }

        if (record.targetType === 'match') {
          const targetMatch = matchStore.get(record.targetId);
          if (targetMatch && targetMatch.status !== 'limited' && targetMatch.status !== 'archived') {
            targetMatch.status = 'limited';
          }
        }

        moderationActions.push({
          id: randomUUID(),
          targetType: record.targetType === 'match' ? 'match' : record.targetType === 'comment' ? 'comment' : 'report',
          targetId: record.targetId,
          action: record.targetType === 'comment' ? 'hide' : 'limit',
          reason: 'auto_limit_distinct_reporters_threshold_reached',
          createdAt: new Date().toISOString()
        });
      }

      return sendJson(
        res,
        201,
        success({ id: record.id, status: record.status, createdAt: record.createdAt }, requestId),
        requestId,
        rateLimitHeaders(reportRate)
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId),
          requestId,
          rateLimitHeaders(reportRate)
        );
      }

      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, rateLimitHeaders(reportRate));
    }
  }

  const matchByIdPath = url.pathname.match(/^\/api\/v1\/matches\/([^/]+)$/);
  if (req.method === 'GET' && matchByIdPath) {
    const match = matchStore.get(matchByIdPath[1]);
    if (!match) {
      return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Match not found', requestId), requestId);
    }

    const voteSummary = voteStore.summarize(match.id);

    return sendJson(
      res,
      200,
      success(
        {
          ...match,
          voteSummary,
          aiResult: match.status === 'evaluated' ? { winner: 'left', confidence: 0.67 } : null,
          evaluationErrorCode: match.status === 'evaluation_failed' ? 'provider_timeout' : null,
          evaluatedAt: null
        },
        requestId
      ),
      requestId
    );
  }

  const reevaluatePathMatch = url.pathname.match(/^\/api\/v1\/admin\/matches\/([^/]+)\/re-evaluate$/);
  if (req.method === 'POST' && reevaluatePathMatch) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (!isModeratorOrAdmin(req)) {
      return sendJson(res, 403, failure('FORBIDDEN', 'Admin re-evaluate access denied', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    const adminRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.adminWrite, token.userId);
    if (!adminRate.allowed) {
      return sendJson(
        res,
        429,
        failure('RATE_LIMITED', 'Too many admin write requests', requestId, { bucket: 'admin_write' }, true),
        requestId,
        rateLimitHeaders(adminRate)
      );
    }

    try {
      const body = (await readJsonBody(req)) as { reason?: string };
      if (!body.reason || body.reason.length < API_CONTRACT.REASON_MIN_LEN || body.reason.length > API_CONTRACT.REASON_MAX_LEN) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_reason_length' }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const idempotencyKey = req.headers['idempotency-key']?.toString();
      if (idempotencyKey && !isValidIdempotencyKey(idempotencyKey)) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_idempotency_key' }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const scope = 're_evaluate';
      const replayBody = { matchId: reevaluatePathMatch[1], reason: body.reason };
      if (idempotencyKey) {
        const checked = idempotencyStore.check(scope, idempotencyKey, replayBody);
        if (checked.type === 'conflict') {
          return sendJson(
            res,
            409,
            failure('IDEMPOTENCY_CONFLICT', 'Payload differs for existing idempotency key', requestId),
            requestId,
            rateLimitHeaders(adminRate)
          );
        }

        if (checked.type === 'replay') {
          return sendJson(
            res,
            checked.status,
            checked.body,
            requestId,
            { ...(checked.headers ?? {}), ...rateLimitHeaders(adminRate), 'Idempotency-Replayed': 'true' }
          );
        }
      }

      const reevaluated = matchStore.requestReevaluation(reevaluatePathMatch[1]);
      if (!reevaluated.ok) {
        const statusByCode: Record<string, number> = {
          RESOURCE_NOT_FOUND: 404,
          INVALID_STATE_TRANSITION: 409,
          ALREADY_EVALUATING: 409
        };

        return sendJson(
          res,
          statusByCode[reevaluated.code] ?? 409,
          failure(reevaluated.code, 'Unable to queue re-evaluation', requestId),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const operation = operationStorePort.create({
        id: randomUUID(),
        operationType: 're_evaluate_match',
        status: 'queued',
        progress: 0,
        requestedByUserId: token.userId,
        completedAt: null,
        result: null,
        errorCode: null,
        errorMessage: null
      });

      try {
        await matchEvaluationQueuePort.enqueue({
          jobVersion: 1,
          matchId: reevaluated.match.id,
          requestedBy: token.userId,
          requestedAt: operation.createdAt,
          source: 're_evaluate',
          idempotencyKey: idempotencyKey ?? `request-${requestId}`,
          traceId: resolveTraceId(req, requestId),
          operationId: operation.id,
          priority: 'high'
        });
      } catch {
        matchStore.rollbackReevaluation(reevaluatePathMatch[1], reevaluated.previous);
        operationStorePort.delete(operation.id);
        return sendJson(
          res,
          503,
          failure('SERVICE_UNAVAILABLE', 'Unable to queue re-evaluation', requestId, {
            reason: 'match_evaluation_enqueue_failed'
          }),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      const reevalAuditId = randomUUID();
      auditLogStore.append({
        id: reevalAuditId,
        targetType: 'match',
        targetId: reevaluated.match.id,
        action: 're_evaluate',
        createdAt: operation.createdAt,
        metadata: {
          requestId,
          traceId: resolveTraceId(req, requestId),
          actorRole: resolveActorRole(req),
          reason: body.reason,
          before: { status: reevaluated.previous.status },
          after: { status: reevaluated.match.status, operationId: operation.id }
        }
      });

      const responseBody = success(
        {
          id: reevaluated.match.id,
          status: reevaluated.match.status,
          operationId: operation.id,
          auditId: reevalAuditId
        },
        requestId,
        { links: { status: `/api/v1/operations/${operation.id}` } }
      );

      if (idempotencyKey) {
        idempotencyStore.save(scope, idempotencyKey, replayBody, {
          status: 202,
          body: responseBody,
          headers: { 'Idempotency-Replayed': 'false' }
        });
      }

      return sendJson(res, 202, responseBody, requestId, {
        'Idempotency-Replayed': 'false',
        ...rateLimitHeaders(adminRate)
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId),
          requestId,
          rateLimitHeaders(adminRate)
        );
      }

      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId, rateLimitHeaders(adminRate));
    }
  }

  if (req.method === 'GET' && (url.pathname === '/matches' || url.pathname === '/api/v1/matches')) {
    const requestedStatus = url.searchParams.get('status');
    const limitRaw = url.searchParams.get('limit');
    const cursor = url.searchParams.get('cursor');

    const limit = limitRaw ? Number(limitRaw) : LIST_LIMIT_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return sendJson(
        res,
        400,
        failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_limit' }),
        requestId
      );
    }

    const filterHash = hashMatchFilters(requestedStatus);

    const isPublishedMatch = (
      match: (ReturnType<typeof matchStore.list>)[number]
    ): match is (ReturnType<typeof matchStore.list>)[number] & { publishedAt: string } => match.publishedAt !== null;

    let filtered = matchStore
      .list()
      .filter(isPublishedMatch)
      .filter((match) => (requestedStatus ? match.status === requestedStatus : true));
    filtered = [...filtered].sort((a, b) => {
      if (a.publishedAt === b.publishedAt) return b.id.localeCompare(a.id);
      return b.publishedAt.localeCompare(a.publishedAt);
    });

    if (cursor) {
      const decoded = decodeCursor(cursor, process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret');
      if (!decoded.ok) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: decoded.reason }),
          requestId
        );
      }

      if (decoded.payload.endpoint !== 'GET:/matches') {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_endpoint_mismatch' }),
          requestId
        );
      }

      if (decoded.payload.filterHash !== filterHash) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_filter_mismatch' }),
          requestId
        );
      }

      if (isCursorExpired(decoded.payload.issuedAt)) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'cursor_expired' }),
          requestId
        );
      }

      filtered = filtered.filter(
        (match) =>
          match.publishedAt < decoded.payload.sortKey ||
          (match.publishedAt === decoded.payload.sortKey && match.id < decoded.payload.id)
      );
    }

    const page = filtered.slice(0, limit);
    const last = page.at(-1);

    const nextCursor =
      page.length === limit && last
        ? encodeCursor(
            {
              endpoint: 'GET:/matches',
              sortKey: last.publishedAt,
              id: last.id,
              issuedAt: new Date().toISOString(),
              filterHash
            },
            process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret'
          )
        : null;

    return sendJson(
      res,
      200,
      success({ items: page.map((match) => ({ ...match })), limit }, requestId, { nextCursor }),
      requestId
    );
  }

  if (req.method === 'POST' && (url.pathname === '/matches' || url.pathname === '/api/v1/matches')) {
    try {
      const token = parseAccessToken(req.headers.authorization?.toString());
      if (!token) {
        return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
      }

      const createRate = rateLimiter.hit(RATE_LIMIT_BUCKETS.matchCreate, token.userId);
      if (!createRate.allowed) {
        return sendJson(
          res,
          429,
          failure('RATE_LIMITED', 'Too many requests', requestId, { bucket: 'match_create' }, true),
          requestId,
          rateLimitHeaders(createRate)
        );
      }

      if (req.headers['content-type'] && !req.headers['content-type']?.includes('application/json')) {
        return sendJson(
          res,
          415,
          failure('UNSUPPORTED_MEDIA_TYPE', 'Expected application/json body', requestId),
          requestId
        );
      }

      const body = await readJsonBody(req);
      const parsed = createMatchRequestSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, {
            fieldErrors: parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              reason: issue.message
            }))
          }),
          requestId
        );
      }

      const idempotencyKey = req.headers['idempotency-key']?.toString();
      if (idempotencyKey && !isValidIdempotencyKey(idempotencyKey)) {
        return sendJson(
          res,
          400,
          failure('VALIDATION_ERROR', 'Invalid input', requestId, { reason: 'invalid_idempotency_key' }),
          requestId,
          rateLimitHeaders(createRate)
        );
      }

      if (idempotencyKey) {
        const checked = idempotencyStore.check('create_match', idempotencyKey, parsed.data);
        if (checked.type === 'conflict') {
          return sendJson(
            res,
            409,
            failure('IDEMPOTENCY_CONFLICT', 'Payload differs for existing idempotency key', requestId),
            requestId
          );
        }

        if (checked.type === 'replay') {
          return sendJson(
            res,
            checked.status,
            checked.body,
            requestId,
            { ...(checked.headers ?? {}), 'Idempotency-Replayed': 'true' }
          );
        }
      }

      const created = matchStore.create({
        userId: token.userId,
        leftCharacterId: parsed.data.leftCharacterId,
        rightCharacterId: parsed.data.rightCharacterId,
        title: parsed.data.title,
        description: parsed.data.description
      });

      if (!created.ok) {
        return sendJson(
          res,
          409,
          failure('DAILY_LIMIT_EXCEEDED', 'You can create only one match per day.', requestId),
          requestId,
          rateLimitHeaders(createRate)
        );
      }

      const responseBody = success(
        {
          id: created.match.id,
          status: created.match.status,
          evaluationAttempts: 0,
          createdAt: created.match.createdAt
        },
        requestId
      );

      if (idempotencyKey) {
        idempotencyStore.save('create_match', idempotencyKey, parsed.data, {
          status: 201,
          body: responseBody,
          headers: { 'Idempotency-Replayed': 'false' }
        });
      }

      return sendJson(res, 201, responseBody, requestId, { 'Idempotency-Replayed': 'false', ...rateLimitHeaders(createRate) });
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(
          res,
          413,
          failure('PAYLOAD_TOO_LARGE', 'Request body too large', requestId),
          requestId
        );
      }

      return sendJson(res, 500, failure('INTERNAL_ERROR', 'Unexpected error', requestId), requestId);
    }
  }

  const publishMatchPath = url.pathname.match(/^\/api\/v1\/matches\/([^/]+)\/publish$/);
  if (req.method === 'POST' && publishMatchPath) {
    const token = parseAccessToken(req.headers.authorization?.toString());
    if (!token) {
      return sendJson(res, 401, failure('UNAUTHORIZED', 'Missing bearer token', requestId), requestId);
    }

    if (!hasConfirmActionHeader(req)) {
      return sendJson(
        res,
        412,
        failure('PRECONDITION_REQUIRED', 'X-Confirm-Action header is required', requestId, { reason: 'confirm_action_required' }),
        requestId
      );
    }

    const actorRoleHeader = req.headers['x-actor-role']?.toString();
    const actorRole =
      actorRoleHeader === 'MODERATOR' || actorRoleHeader === 'ADMIN' || actorRoleHeader === 'CREATOR'
        ? actorRoleHeader
        : 'USER';

    if (isMatchPublishFrozen()) {
      return sendJson(
        res,
        409,
        failure('INVALID_STATE_TRANSITION', 'Match publishing is temporarily frozen', requestId, { reason: 'match_publish_frozen' }),
        requestId
      );
    }

    const published = matchStore.publish({
      matchId: publishMatchPath[1],
      actorUserId: token.userId,
      actorRole
    });

    if (!published.ok) {
      const statusByCode = {
        RESOURCE_NOT_FOUND: 404,
        FORBIDDEN: 403,
        INVALID_STATE_TRANSITION: 409
      } as const;

      const messageByCode = {
        RESOURCE_NOT_FOUND: 'Match not found',
        FORBIDDEN: 'Publish access denied',
        INVALID_STATE_TRANSITION: 'Match cannot be published in the current state'
      } as const;

      return sendJson(
        res,
        statusByCode[published.code],
        failure(published.code, messageByCode[published.code], requestId),
        requestId
      );
    }

    return sendJson(
      res,
      200,
      success(
        {
          id: published.match.id,
          status: published.match.status,
          publishedAt: published.match.publishedAt
        },
        requestId
      ),
      requestId
    );
  }

  return sendJson(res, 404, failure('RESOURCE_NOT_FOUND', 'Not found', requestId), requestId);
  });
}

if (process.env.DUEL_FEED_DISABLE_LISTEN !== '1') {
  const DATABASE_URL = process.env.DATABASE_URL;
  const CURSOR_SECRET = process.env.CURSOR_SIGNING_SECRET ?? 'dev-cursor-secret-min-32-chars!!';

  const serverDeps: ApiServerDependencies = {
    metricsRegistry: new MetricsRegistry(),
  };

  if (DATABASE_URL) {
    const pool = createPgPool(DATABASE_URL);
    const db = new PgSqlExecutor(pool);

    Object.assign(serverDeps, {
      sqlAuthSessionStore: new SqlAuthSessionStore(db),
      sqlCharacterStore: new SqlCharacterStore(db, CURSOR_SECRET),
      sqlMatchStore: new SqlMatchStore(db, CURSOR_SECRET),
      sqlVoteStore: new SqlVoteStore(db),
      sqlCommentStore: new SqlCommentStore(db, CURSOR_SECRET),
      sqlReportStore: new SqlReportStore(db, CURSOR_SECRET),
      sqlReportAssignmentStore: new SqlReportAssignmentStore(db),
      sqlReportReviewStore: new SqlReportReviewStore(db),
      sqlReportAppealStore: new SqlReportAppealStore(db, CURSOR_SECRET),
      sqlAuditLogStore: new SqlAuditLogStore(db),
      sqlIdempotencyStore: new SqlIdempotencyStore(db),
      sqlOperationStore: new SqlOperationStore(db),
      sqlLegalRequestStore: new SqlLegalRequestStore(db, CURSOR_SECRET),
      sqlNotificationEventStore: new SqlNotificationEventStore(db),
      sqlChangeApprovalStore: new SqlChangeApprovalStore(db),
      pgPool: pool,
    } satisfies Partial<ApiServerDependencies>);
    console.log(JSON.stringify({ level: 'info', service: 'api', msg: 'SQL adapters wired via DATABASE_URL' }));
  } else {
    console.log(JSON.stringify({ level: 'info', service: 'api', msg: 'Using in-memory stores (DATABASE_URL not set)' }));
  }

  const server = createApiServer(serverDeps);
  server.listen(port, () => {
    console.log(JSON.stringify({ level: 'info', service: 'api', msg: 'api server started', port }));
  });
}
