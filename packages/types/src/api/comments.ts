import { z } from 'zod';

export const createCommentRequestSchema = z.object({
  content: z.string().min(1).max(1000)
});

export const listCommentsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional()
});

export type CreateCommentRequest = z.infer<typeof createCommentRequestSchema>;
