import { randomUUID } from 'node:crypto';

export type MatchStatus = 'draft' | 'evaluating' | 'evaluated' | 'evaluation_failed' | 'limited' | 'archived';

export type MatchRecord = {
  id: string;
  createdByUserId: string;
  leftCharacterId: string;
  rightCharacterId: string;
  status: MatchStatus;
  title: string;
  description: string | null;
  publishedAt: string | null;
  createdAt: string;
  evaluationAttempts?: number;
  evaluatedAt?: string | null;
  aiResult?: Record<string, unknown> | null;
  evaluationErrorCode?: string | null;
};

type CreateMatchInput = {
  userId: string;
  leftCharacterId: string;
  rightCharacterId: string;
  title: string;
  description?: string;
  now?: Date;
};

type PublishMatchInput = {
  matchId: string;
  actorUserId: string;
  actorRole: 'USER' | 'CREATOR' | 'MODERATOR' | 'ADMIN';
  now?: Date;
};

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function toKstDateKey(date: Date): string {
  const shifted = new Date(date.getTime() + KST_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

export class MatchStore {
  private readonly matches = new Map<string, MatchRecord>();
  private readonly dailyCreate = new Set<string>();
  private readonly activeReevaluation = new Set<string>();

  constructor(seed: MatchRecord[] = []) {
    for (const item of seed) {
      this.matches.set(item.id, {
        ...item,
        evaluationAttempts: item.evaluationAttempts ?? 0,
        evaluatedAt: item.evaluatedAt ?? null,
        aiResult: item.aiResult ?? null,
        evaluationErrorCode: item.evaluationErrorCode ?? null
      });
    }
  }

  list() {
    return [...this.matches.values()];
  }

  get(matchId: string) {
    return this.matches.get(matchId) ?? null;
  }

  create(input: CreateMatchInput):
    | { ok: true; match: MatchRecord }
    | { ok: false; code: 'DAILY_LIMIT_EXCEEDED' } {
    const now = input.now ?? new Date();
    const dateKey = `${input.userId}:${toKstDateKey(now)}`;
    if (this.dailyCreate.has(dateKey)) {
      return { ok: false, code: 'DAILY_LIMIT_EXCEEDED' };
    }

    const match: MatchRecord = {
      id: randomUUID(),
      createdByUserId: input.userId,
      leftCharacterId: input.leftCharacterId,
      rightCharacterId: input.rightCharacterId,
      status: 'evaluating',
      title: input.title,
      description: input.description ?? null,
      publishedAt: null,
      createdAt: now.toISOString(),
      evaluationAttempts: 0,
      evaluatedAt: null,
      aiResult: null,
      evaluationErrorCode: null
    };

    this.matches.set(match.id, match);
    this.dailyCreate.add(dateKey);

    return { ok: true, match };
  }

  requestReevaluation(matchId: string):
    | {
        ok: true;
        match: MatchRecord;
        previous: Pick<MatchRecord, 'status' | 'evaluationErrorCode' | 'aiResult' | 'evaluatedAt'>;
      }
    | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'INVALID_STATE_TRANSITION' | 'ALREADY_EVALUATING' } {
    const record = this.matches.get(matchId);
    if (!record) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    if (!['evaluated', 'evaluation_failed'].includes(record.status)) {
      return { ok: false, code: 'INVALID_STATE_TRANSITION' };
    }

    if (this.activeReevaluation.has(matchId)) {
      return { ok: false, code: 'ALREADY_EVALUATING' };
    }

    const previous = {
      status: record.status,
      evaluationErrorCode: record.evaluationErrorCode ?? null,
      aiResult: record.aiResult ?? null,
      evaluatedAt: record.evaluatedAt ?? null
    };

    this.activeReevaluation.add(matchId);
    record.status = 'evaluating';
    record.evaluationErrorCode = null;
    record.aiResult = null;
    record.evaluatedAt = null;
    return { ok: true, match: record, previous };
  }

  rollbackReevaluation(
    matchId: string,
    previous: Pick<MatchRecord, 'status' | 'evaluationErrorCode' | 'aiResult' | 'evaluatedAt'>
  ) {
    const record = this.matches.get(matchId);
    if (!record) {
      return false;
    }

    record.status = previous.status;
    record.evaluationErrorCode = previous.evaluationErrorCode;
    record.aiResult = previous.aiResult;
    record.evaluatedAt = previous.evaluatedAt;
    this.activeReevaluation.delete(matchId);
    return true;
  }

  completeEvaluationSuccess(input: {
    matchId: string;
    aiResult: Record<string, unknown>;
    now?: Date;
  }): { ok: true; match: MatchRecord } | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'INVALID_STATE_TRANSITION' } {
    const record = this.matches.get(input.matchId);
    if (!record) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    if (record.status !== 'evaluating') {
      return { ok: false, code: 'INVALID_STATE_TRANSITION' };
    }

    record.status = 'evaluated';
    record.aiResult = input.aiResult;
    record.evaluationErrorCode = null;
    record.evaluationAttempts = (record.evaluationAttempts ?? 0) + 1;
    record.evaluatedAt = (input.now ?? new Date()).toISOString();
    this.activeReevaluation.delete(input.matchId);

    return { ok: true, match: record };
  }

  completeEvaluationFailure(input: {
    matchId: string;
    errorCode: string;
    finalFailure: boolean;
    providerAttempted?: boolean;
  }): { ok: true; match: MatchRecord } | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'INVALID_STATE_TRANSITION' } {
    const record = this.matches.get(input.matchId);
    if (!record) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    if (record.status !== 'evaluating') {
      return { ok: false, code: 'INVALID_STATE_TRANSITION' };
    }

    if (input.providerAttempted !== false) {
      record.evaluationAttempts = (record.evaluationAttempts ?? 0) + 1;
    }

    if (input.finalFailure) {
      record.status = 'evaluation_failed';
      record.evaluationErrorCode = input.errorCode;
      this.activeReevaluation.delete(input.matchId);
    }

    return { ok: true, match: record };
  }

  publish(input: PublishMatchInput):
    | { ok: true; match: MatchRecord }
    | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'FORBIDDEN' | 'INVALID_STATE_TRANSITION' } {
    const record = this.matches.get(input.matchId);
    if (!record) {
      return { ok: false, code: 'RESOURCE_NOT_FOUND' };
    }

    const hasPrivilege = input.actorRole === 'MODERATOR' || input.actorRole === 'ADMIN';
    if (!hasPrivilege && record.createdByUserId !== input.actorUserId) {
      return { ok: false, code: 'FORBIDDEN' };
    }

    if (record.publishedAt !== null) {
      return { ok: false, code: 'INVALID_STATE_TRANSITION' };
    }

    if (!['evaluated', 'evaluation_failed'].includes(record.status)) {
      return { ok: false, code: 'INVALID_STATE_TRANSITION' };
    }

    record.publishedAt = (input.now ?? new Date()).toISOString();
    return { ok: true, match: record };
  }
}
