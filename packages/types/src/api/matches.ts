import { z } from 'zod';
import { idempotencyKeySchema } from './common.js';

export const createMatchRequestSchema = z
  .object({
    leftCharacterId: z.string().uuid(),
    rightCharacterId: z.string().uuid(),
    title: z.string().min(4).max(120),
    description: z.string().max(5000).optional()
  })
  .refine((value) => value.leftCharacterId !== value.rightCharacterId, {
    message: 'leftCharacterId and rightCharacterId must be different',
    path: ['rightCharacterId']
  });

export const createMatchHeadersSchema = z.object({
  'idempotency-key': idempotencyKeySchema.optional()
});

export type CreateMatchRequest = z.infer<typeof createMatchRequestSchema>;
