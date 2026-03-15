import { z } from 'zod';

export const matchEvaluationJobSchema = z.object({
  jobVersion: z.literal(1),
  matchId: z.string().uuid(),
  requestedBy: z.string().uuid(),
  requestedAt: z.string().datetime(),
  source: z.enum(['create_match', 're_evaluate']),
  idempotencyKey: z.string().min(1),
  traceId: z.string().uuid(),
  operationId: z.string().uuid(),
  priority: z.enum(['normal', 'high'])
});

export type MatchEvaluationJob = z.infer<typeof matchEvaluationJobSchema>;
