export type AuditActorRole = 'USER' | 'CREATOR' | 'MODERATOR' | 'ADMIN' | 'SYSTEM_WORKER';

export type AuditMetadata = {
  requestId: string;
  traceId: string;
  actorRole: AuditActorRole;
  reason: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
};

export type AuditRecord = {
  id: string;
  targetType: 'user' | 'character' | 'comment' | 'match' | 'report' | 'appeal' | 'legal_request' | 'change_approval' | 'report_assignment';
  targetId: string;
  action: string;
  metadata: AuditMetadata;
  createdAt: string;
};

export class AuditLogStore {
  private readonly records: AuditRecord[] = [];

  append(record: AuditRecord): void {
    this.assertMetadata(record.metadata);
    this.records.push(record);
  }

  list(): AuditRecord[] {
    return [...this.records];
  }

  private assertMetadata(metadata: AuditMetadata): void {
    if (!metadata.requestId || !metadata.traceId || !metadata.actorRole || !metadata.reason) {
      throw new Error('invalid_audit_metadata_required_fields');
    }

    if (metadata.reason.length < 10 || metadata.reason.length > 1000) {
      throw new Error('invalid_audit_metadata_reason_length');
    }
  }
}
