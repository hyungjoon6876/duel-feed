import { randomUUID } from 'node:crypto';

export type LegalRequestType = 'dmca' | 'court_order' | 'privacy_request' | 'other';
export type LegalRequestStatus = 'received' | 'limited' | 'resolved' | 'rejected';

export interface LegalRequestRecord {
  id: string;
  requestType: LegalRequestType;
  requester: string;
  targetType: string;
  targetId: string | null;
  note: string | null;
  legalHold: boolean;
  legalHoldExpiresAt: string | null;
  status: LegalRequestStatus;
  dueAt: string | null;
  handledByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export class LegalRequestStore {
  private readonly records = new Map<string, LegalRequestRecord>();

  constructor(seed: LegalRequestRecord[] = []) {
    for (const row of seed) {
      this.records.set(row.id, { ...row });
    }
  }

  list(filters: { status: LegalRequestStatus | null; requestType: LegalRequestType | null }) {
    return [...this.records.values()]
      .filter((row) => (filters.status ? row.status === filters.status : true))
      .filter((row) => (filters.requestType ? row.requestType === filters.requestType : true))
      .sort((a, b) => {
        if (a.dueAt === b.dueAt) return a.id.localeCompare(b.id);
        if (a.dueAt === null) return 1;
        if (b.dueAt === null) return -1;
        return a.dueAt.localeCompare(b.dueAt);
      });
  }

  create(input: {
    requestType: LegalRequestType;
    requester: string;
    targetType: string;
    targetId: string | null;
    note: string | null;
    dueAt: string | null;
    legalHold: boolean;
    legalHoldExpiresAt: string | null;
  }) {
    const now = new Date();
    const createdAt = now.toISOString();

    const dueAt = input.dueAt ?? this.defaultDueAt(input.requestType, now);

    const record: LegalRequestRecord = {
      id: randomUUID(),
      requestType: input.requestType,
      requester: input.requester,
      targetType: input.targetType,
      targetId: input.targetId,
      note: input.note,
      legalHold: input.legalHold,
      legalHoldExpiresAt: input.legalHoldExpiresAt,
      status: 'received',
      dueAt,
      handledByUserId: null,
      createdAt,
      updatedAt: createdAt
    };

    this.records.set(record.id, record);
    return { ...record };
  }

  getById(id: string): LegalRequestRecord | null {
    const row = this.records.get(id);
    return row ? { ...row } : null;
  }

  resolve(input: { id: string; status: 'limited' | 'resolved' | 'rejected'; note: string; handledByUserId: string }) {
    const row = this.records.get(input.id);
    if (!row) return { ok: false as const, code: 'RESOURCE_NOT_FOUND' as const };

    if (row.status === 'resolved' || row.status === 'rejected') {
      return { ok: false as const, code: 'INVALID_STATE_TRANSITION' as const, reason: 'already_terminal' as const };
    }

    row.status = input.status;
    row.note = input.note;
    row.updatedAt = new Date().toISOString();
    if (input.status === 'resolved' || input.status === 'rejected') {
      row.handledByUserId = input.handledByUserId;
    }

    return { ok: true as const, record: { ...row } };
  }

  private defaultDueAt(requestType: LegalRequestType, createdAt: Date) {
    const due = new Date(createdAt);
    if (requestType === 'privacy_request') {
      due.setUTCDate(due.getUTCDate() + 30);
      return due.toISOString();
    }

    if (requestType === 'dmca') {
      due.setUTCHours(due.getUTCHours() + 72);
      return due.toISOString();
    }

    return null;
  }
}
