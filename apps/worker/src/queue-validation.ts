import {
  isSupportedJobVersion,
  matchEvaluationJobSchema,
  notificationDeliveryJobSchema,
  reportTriageJobSchema,
  type MatchEvaluationJob,
  type NotificationDeliveryJob,
  type ReportTriageJob
} from '@duel-feed/types';

export type QueueName = 'match-evaluation' | 'report-triage' | 'notification-delivery';

export type QueuePayloadByName = {
  'match-evaluation': MatchEvaluationJob;
  'report-triage': ReportTriageJob;
  'notification-delivery': NotificationDeliveryJob;
};

export type QueueValidationResult<T> =
  | { ok: true; payload: T }
  | { ok: false; failureCode: 'invalid_payload_version' | 'payload_schema_error'; reason: string };

export function validateQueuePayload<TQueue extends QueueName>(
  queue: TQueue,
  payload: unknown
): QueueValidationResult<QueuePayloadByName[TQueue]> {
  const input = payload as { jobVersion?: number };
  if (!isSupportedJobVersion(input?.jobVersion ?? -1)) {
    return { ok: false, failureCode: 'invalid_payload_version', reason: 'unsupported_job_version' };
  }

  const parsed =
    queue === 'match-evaluation'
      ? matchEvaluationJobSchema.safeParse(payload)
      : queue === 'report-triage'
        ? reportTriageJobSchema.safeParse(payload)
        : notificationDeliveryJobSchema.safeParse(payload);

  if (!parsed.success) {
    return {
      ok: false,
      failureCode: 'payload_schema_error',
      reason: parsed.error.issues[0]?.message ?? 'invalid_payload'
    };
  }

  return {
    ok: true,
    payload: parsed.data as QueuePayloadByName[TQueue]
  };
}
