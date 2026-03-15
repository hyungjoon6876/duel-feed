import { z } from 'zod';

export const reportTriageJobSchema = z.object({
  jobVersion: z.literal(1),
  reportId: z.string().uuid(),
  targetType: z.enum(['character', 'comment', 'match']),
  reportType: z.enum(['copyright', 'harassment', 'spam', 'other']),
  createdAt: z.string().datetime(),
  traceId: z.string().uuid()
});

export type ReportTriageJob = z.infer<typeof reportTriageJobSchema>;
