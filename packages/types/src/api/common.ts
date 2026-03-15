import { z } from 'zod';

export const requestIdSchema = z.string().uuid();

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string().max(200),
  retryable: z.boolean().default(false),
  details: z.record(z.unknown()).optional()
});

export const metaSchema = z.object({
  requestId: requestIdSchema,
  nextCursor: z.string().nullable().optional()
});

export const reasonSchema = z.string().min(10).max(1000);

export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\x21-\x7E]+$/);
