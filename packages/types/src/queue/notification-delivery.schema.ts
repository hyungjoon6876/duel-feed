import { z } from 'zod';

export const notificationDeliveryJobSchema = z.object({
  jobVersion: z.literal(1),
  eventId: z.string().uuid(),
  eventType: z.enum(['report_decision', 'account_suspended', 'account_restored', 'legal_request_updated']),
  channel: z.enum(['in_app', 'email', 'webhook']),
  recipientUserId: z.string().uuid().nullable(),
  attempt: z.number().int().min(1),
  traceId: z.string().uuid()
});

export type NotificationDeliveryJob = z.infer<typeof notificationDeliveryJobSchema>;
