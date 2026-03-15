import { createHash, randomBytes } from 'node:crypto';

type ApprovalTargetType = 'user_delete' | 'legal_resolve' | 'queue_replay' | 'queue_pause_resume';

type ApprovalStatus = 'pending' | 'approved' | 'consumed' | 'expired' | 'revoked';

type ApprovalRequest = {
  changeId: string;
  targetType: ApprovalTargetType;
  targetId?: string;
  reason: string;
  requestedByUserId: string;
};

type ApprovalRecord = {
  changeId: string;
  targetType: ApprovalTargetType;
  targetId?: string;
  requestedByUserId: string;
  approvedByUserId?: string;
  reason: string;
  status: ApprovalStatus;
  approvalTokenHash?: string;
  approvalTokenExpiresAtMs?: number;
  createdAtMs: number;
  requestExpiresAtMs: number;
  approvedAtMs?: number;
  consumedAtMs?: number;
};

export type CreateApprovalResult =
  | { ok: true; record: ApprovalRecord }
  | { ok: false; code: 'APPROVAL_ALREADY_EXISTS' | 'VALIDATION_ERROR'; message: string };

export type ApproveChangeResult =
  | {
      ok: true;
      record: ApprovalRecord;
      approvalToken: string;
      expiresAt: string;
    }
  | {
      ok: false;
      code: 'RESOURCE_NOT_FOUND' | 'FORBIDDEN' | 'INVALID_STATE_TRANSITION' | 'VALIDATION_ERROR';
      reason:
        | 'change_not_found'
        | 'self_approval_not_allowed'
        | 'change_not_pending'
        | 'change_expired'
        | 'reason_too_short'
        | 'reason_too_long';
    };

export type ConsumeApprovalTokenResult =
  | { ok: true; record: ApprovalRecord }
  | {
      ok: false;
      code: 'UNAUTHORIZED' | 'PRECONDITION_REQUIRED' | 'RESOURCE_NOT_FOUND' | 'INVALID_STATE_TRANSITION';
      reason:
        | 'approval_token_missing'
        | 'approval_change_not_found'
        | 'approval_token_invalid'
        | 'approval_token_expired'
        | 'approval_token_reused'
        | 'approval_target_mismatch';
    };

const CHANGE_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;
const REASON_MIN = 10;
const REASON_MAX = 1000;
const APPROVAL_TOKEN_BYTES = 32;
const DEFAULT_APPROVAL_TTL_MS = 30 * 60 * 1000;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function toIso(tsMs: number): string {
  return new Date(tsMs).toISOString();
}

export class ChangeApprovalStore {
  private readonly approvals = new Map<string, ApprovalRecord>();
  private readonly approvalTokenToChangeId = new Map<string, string>();

  constructor(private readonly approvalTtlMs: number = DEFAULT_APPROVAL_TTL_MS) {}

  createApprovalRequest(input: ApprovalRequest, nowMs: number = Date.now()): CreateApprovalResult {
    this.expireOldApprovals(nowMs);

    if (!CHANGE_ID_REGEX.test(input.changeId)) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'changeId must be 1..64 alnum, -, _' };
    }

    const reasonTrimmed = input.reason.trim();
    if (reasonTrimmed.length < REASON_MIN || reasonTrimmed.length > REASON_MAX) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: `reason must be ${REASON_MIN}..${REASON_MAX} chars`
      };
    }

    const existing = this.approvals.get(input.changeId);
    if (existing) {
      if (existing.status === 'expired') {
        this.approvals.delete(input.changeId);
      } else {
        return { ok: false, code: 'APPROVAL_ALREADY_EXISTS', message: 'approval already exists for changeId' };
      }
    }

    const record: ApprovalRecord = {
      changeId: input.changeId,
      targetType: input.targetType,
      targetId: input.targetId,
      requestedByUserId: input.requestedByUserId,
      reason: reasonTrimmed,
      status: 'pending',
      createdAtMs: nowMs,
      requestExpiresAtMs: nowMs + this.approvalTtlMs
    };

    this.approvals.set(input.changeId, record);
    return { ok: true, record };
  }

  approveChange(params: {
    changeId: string;
    approvedByUserId: string;
    reason: string;
  }, nowMs: number = Date.now()): ApproveChangeResult {
    this.expireOldApprovals(nowMs);

    const record = this.approvals.get(params.changeId);
    if (!record) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND', reason: 'change_not_found' };
    }

    if (record.status === 'expired') {
      return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'change_expired' };
    }

    if (record.status !== 'pending') {
      return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'change_not_pending' };
    }

    if (record.requestedByUserId === params.approvedByUserId) {
      return { ok: false, code: 'FORBIDDEN', reason: 'self_approval_not_allowed' };
    }

    const reasonLen = params.reason.trim().length;
    if (reasonLen < REASON_MIN) {
      return { ok: false, code: 'VALIDATION_ERROR', reason: 'reason_too_short' };
    }

    if (reasonLen > REASON_MAX) {
      return { ok: false, code: 'VALIDATION_ERROR', reason: 'reason_too_long' };
    }

    const token = randomBytes(APPROVAL_TOKEN_BYTES).toString('base64url');
    const tokenHash = sha256(token);

    record.status = 'approved';
    record.approvedByUserId = params.approvedByUserId;
    record.approvedAtMs = nowMs;
    record.approvalTokenHash = tokenHash;
    record.approvalTokenExpiresAtMs = nowMs + this.approvalTtlMs;

    this.approvalTokenToChangeId.set(tokenHash, record.changeId);

    return {
      ok: true,
      record,
      approvalToken: token,
      expiresAt: toIso(record.approvalTokenExpiresAtMs)
    };
  }

  consumeApprovalToken(params: {
    changeId: string;
    approvalToken?: string;
    targetType?: ApprovalTargetType;
    targetId?: string;
  }, nowMs: number = Date.now()): ConsumeApprovalTokenResult {
    this.expireOldApprovals(nowMs);

    const record = this.approvals.get(params.changeId);
    if (!record) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND', reason: 'approval_change_not_found' };
    }

    if (!params.approvalToken) {
      return { ok: false, code: 'PRECONDITION_REQUIRED', reason: 'approval_token_missing' };
    }

    if (record.status === 'consumed') {
      return { ok: false, code: 'UNAUTHORIZED', reason: 'approval_token_reused' };
    }

    if (record.status === 'expired') {
      return { ok: false, code: 'UNAUTHORIZED', reason: 'approval_token_expired' };
    }

    if (record.status !== 'approved' || !record.approvalTokenHash || !record.approvalTokenExpiresAtMs) {
      return { ok: false, code: 'UNAUTHORIZED', reason: 'approval_token_invalid' };
    }

    const tokenHash = sha256(params.approvalToken);
    if (tokenHash !== record.approvalTokenHash) {
      return { ok: false, code: 'UNAUTHORIZED', reason: 'approval_token_invalid' };
    }

    if (record.approvalTokenExpiresAtMs <= nowMs) {
      record.status = 'expired';
      this.approvalTokenToChangeId.delete(tokenHash);
      record.approvalTokenHash = undefined;
      record.approvalTokenExpiresAtMs = undefined;
      return { ok: false, code: 'UNAUTHORIZED', reason: 'approval_token_expired' };
    }

    if (
      (params.targetType !== undefined && record.targetType !== params.targetType) ||
      (params.targetId !== undefined && record.targetId !== params.targetId)
    ) {
      return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'approval_target_mismatch' };
    }

    record.status = 'consumed';
    record.consumedAtMs = nowMs;
    this.approvalTokenToChangeId.delete(tokenHash);

    return { ok: true, record };
  }

  get(changeId: string, nowMs: number = Date.now()): ApprovalRecord | null {
    this.expireOldApprovals(nowMs);
    return this.approvals.get(changeId) ?? null;
  }

  private expireOldApprovals(nowMs: number) {
    for (const record of this.approvals.values()) {
      if (record.status === 'pending' && record.requestExpiresAtMs <= nowMs) {
        record.status = 'expired';
        continue;
      }

      if (
        record.status === 'approved' &&
        record.approvalTokenExpiresAtMs !== undefined &&
        record.approvalTokenExpiresAtMs <= nowMs
      ) {
        record.status = 'expired';
        if (record.approvalTokenHash) {
          this.approvalTokenToChangeId.delete(record.approvalTokenHash);
        }
        record.approvalTokenHash = undefined;
        record.approvalTokenExpiresAtMs = undefined;
      }
    }
  }
}
