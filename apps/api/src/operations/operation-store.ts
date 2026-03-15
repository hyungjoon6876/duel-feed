export type OperationType = 're_evaluate_match' | 'appeal_review' | 'user_delete';
export type OperationStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';

export type OperationRecord = {
  id: string;
  operationType: OperationType;
  status: OperationStatus;
  progress: number;
  requestedByUserId: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  result: Record<string, unknown> | null;
  errorCode: string | null;
  errorMessage: string | null;
};

type UpdateProgressInput = {
  id: string;
  status: 'running' | 'succeeded' | 'failed' | 'canceled';
  progress?: number;
  result?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
};

type UpdateProgressResult =
  | { ok: true; record: OperationRecord }
  | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'INVALID_STATE_TRANSITION' | 'VALIDATION_ERROR'; reason: string };

const TERMINAL = new Set<OperationStatus>(['succeeded', 'failed', 'canceled']);

export class OperationStore {
  private readonly records = new Map<string, OperationRecord>();

  create(input: Omit<OperationRecord, 'createdAt' | 'updatedAt'> & { createdAt?: string; updatedAt?: string }) {
    const now = new Date().toISOString();
    const record: OperationRecord = {
      ...input,
      createdAt: input.createdAt ?? now,
      updatedAt: input.updatedAt ?? now
    };

    this.records.set(record.id, record);
    return record;
  }

  seed(record: Omit<OperationRecord, 'createdAt' | 'updatedAt'> & { createdAt?: string; updatedAt?: string }) {
    const now = new Date().toISOString();
    this.records.set(record.id, {
      ...record,
      createdAt: record.createdAt ?? now,
      updatedAt: record.updatedAt ?? now
    });
  }

  get(id: string) {
    return this.records.get(id) ?? null;
  }

  delete(id: string) {
    return this.records.delete(id);
  }

  updateProgress(input: UpdateProgressInput): UpdateProgressResult {
    const current = this.records.get(input.id);
    if (!current) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND', reason: 'operation_not_found' };
    }

    if (TERMINAL.has(current.status)) {
      return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'operation_already_terminal' };
    }

    const now = new Date().toISOString();

    if (input.status === 'running') {
      if (current.status !== 'queued' && current.status !== 'running') {
        return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'running_transition_not_allowed' };
      }

      const progress = input.progress ?? current.progress;
      if (!Number.isInteger(progress) || progress < 10 || progress > 99) {
        return { ok: false, code: 'VALIDATION_ERROR', reason: 'invalid_running_progress' };
      }

      if (progress < current.progress) {
        return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'running_progress_regression' };
      }

      const next: OperationRecord = {
        ...current,
        status: 'running',
        progress,
        updatedAt: now
      };
      this.records.set(next.id, next);
      return { ok: true, record: next };
    }

    if (input.status === 'failed' && !input.errorCode) {
      return { ok: false, code: 'VALIDATION_ERROR', reason: 'error_code_required' };
    }

    if (input.status === 'canceled') {
      if (current.status !== 'queued' && current.status !== 'running') {
        return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'cancel_transition_not_allowed' };
      }

      const next: OperationRecord = {
        ...current,
        status: 'canceled',
        completedAt: now,
        updatedAt: now,
        errorCode: null,
        errorMessage: null
      };
      this.records.set(next.id, next);
      return { ok: true, record: next };
    }

    if (current.status !== 'running') {
      return { ok: false, code: 'INVALID_STATE_TRANSITION', reason: 'terminal_transition_requires_running' };
    }

    const next: OperationRecord = {
      ...current,
      status: input.status,
      progress: 100,
      result: input.status === 'succeeded' ? (input.result ?? current.result) : current.result,
      errorCode: input.status === 'failed' ? (input.errorCode ?? current.errorCode) : null,
      errorMessage: input.status === 'failed' ? (input.errorMessage ?? null) : null,
      completedAt: now,
      updatedAt: now
    };

    this.records.set(next.id, next);
    return { ok: true, record: next };
  }
}
