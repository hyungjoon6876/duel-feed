import { createHash, randomBytes } from 'node:crypto';
import type { SqlExecutor } from '../db/sql-executor.ts';

// --- Types ---

export type ApprovalTargetType = 'user_delete' | 'legal_resolve' | 'queue_replay' | 'queue_pause_resume';
export type ApprovalStatus = 'pending' | 'approved' | 'consumed' | 'expired';

export type ApprovalRecord = {
  id: string;
  changeId: string;
  targetType: ApprovalTargetType;
  targetId: string | null;
  requestedByUserId: string;
  approvedByUserId: string | null;
  approvalTokenHash: string;
  status: ApprovalStatus;
  reason: string;
  expiresAt: string;
  approvedAt: string | null;
  consumedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

// --- DB row shape ---

type ApprovalRow = {
  id: string;
  change_id: string;
  target_type: string;
  target_id: string | null;
  requested_by_user_id: string;
  approved_by_user_id: string | null;
  approval_token_hash: string;
  status: string;
  reason: string;
  expires_at: string;
  approved_at: string | null;
  consumed_at: string | null;
  created_at: string;
  updated_at: string;
};

// --- Helpers ---

function rowToRecord(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    changeId: row.change_id,
    targetType: row.target_type as ApprovalTargetType,
    targetId: row.target_id,
    requestedByUserId: row.requested_by_user_id,
    approvedByUserId: row.approved_by_user_id,
    approvalTokenHash: row.approval_token_hash,
    status: row.status as ApprovalStatus,
    reason: row.reason,
    expiresAt: row.expires_at,
    approvedAt: row.approved_at,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const COLUMNS = `id, change_id, target_type, target_id, requested_by_user_id,
                 approved_by_user_id, approval_token_hash, status, reason,
                 expires_at, approved_at, consumed_at, created_at, updated_at`;

const APPROVAL_TOKEN_BYTES = 32;

// --- SQL-backed change approval store ---

type CreateApprovalInput = {
  changeId: string;
  targetType: ApprovalTargetType;
  targetId: string | null;
  requestedByUserId: string;
  reason: string;
};

export class SqlChangeApprovalStore {
  constructor(private readonly db: SqlExecutor) {}

  async createApprovalRequest(
    input: CreateApprovalInput,
  ): Promise<{ approvalToken: string; record: ApprovalRecord }> {
    const token = randomBytes(APPROVAL_TOKEN_BYTES).toString('base64url');
    const tokenHash = sha256(token);

    const row = await this.db.queryOne<ApprovalRow>(
      `INSERT INTO admin_change_approvals
              (change_id, target_type, target_id, requested_by_user_id,
               approval_token_hash, status, reason, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'pending', $6, NOW() + INTERVAL '30 minutes')
       RETURNING ${COLUMNS}`,
      [
        input.changeId,
        input.targetType,
        input.targetId,
        input.requestedByUserId,
        tokenHash,
        input.reason,
      ],
    );

    return { approvalToken: token, record: rowToRecord(row!) };
  }

  async approveChange(
    changeId: string,
    approverUserId: string,
    approvalToken: string,
  ): Promise<
    | { ok: true; record: ApprovalRecord }
    | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'FORBIDDEN' | 'INVALID_STATE_TRANSITION' }
  > {
    const existing = await this.db.queryOne<ApprovalRow>(
      `SELECT ${COLUMNS} FROM admin_change_approvals WHERE change_id = $1`,
      [changeId],
    );

    if (!existing) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    if (existing.status !== 'pending') {
      return { ok: false, code: 'INVALID_STATE_TRANSITION' };
    }

    if (existing.requested_by_user_id === approverUserId) {
      return { ok: false, code: 'FORBIDDEN' };
    }

    const tokenHash = sha256(approvalToken);
    if (tokenHash !== existing.approval_token_hash) {
      return { ok: false, code: 'INVALID_STATE_TRANSITION' };
    }

    const row = await this.db.queryOne<ApprovalRow>(
      `UPDATE admin_change_approvals
          SET status = 'approved',
              approved_by_user_id = $2,
              approved_at = NOW(),
              updated_at = NOW()
        WHERE change_id = $1
          AND status = 'pending'
      RETURNING ${COLUMNS}`,
      [changeId, approverUserId],
    );

    if (!row) {
      return { ok: false, code: 'INVALID_STATE_TRANSITION' };
    }

    return { ok: true, record: rowToRecord(row) };
  }

  async consumeApprovalToken(
    changeId: string,
  ): Promise<
    | { ok: true; record: ApprovalRecord }
    | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'INVALID_STATE_TRANSITION' }
  > {
    const row = await this.db.queryOne<ApprovalRow>(
      `UPDATE admin_change_approvals
          SET status = 'consumed',
              consumed_at = NOW(),
              updated_at = NOW()
        WHERE change_id = $1
          AND status = 'approved'
      RETURNING ${COLUMNS}`,
      [changeId],
    );

    if (!row) {
      const exists = await this.db.queryOne<{ change_id: string }>(
        `SELECT change_id FROM admin_change_approvals WHERE change_id = $1`,
        [changeId],
      );
      return exists
        ? { ok: false, code: 'INVALID_STATE_TRANSITION' }
        : { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    return { ok: true, record: rowToRecord(row) };
  }

  async get(changeId: string): Promise<ApprovalRecord | null> {
    const row = await this.db.queryOne<ApprovalRow>(
      `SELECT ${COLUMNS} FROM admin_change_approvals WHERE change_id = $1`,
      [changeId],
    );
    return row ? rowToRecord(row) : null;
  }
}
