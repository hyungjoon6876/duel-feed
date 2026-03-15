import { z } from 'zod';

export const visibilitySchema = z.enum(['public', 'limited', 'hidden']);

export const coreStatsSchema = z
  .object({
    power: z.number().int().min(0).max(100),
    speed: z.number().int().min(0).max(100),
    range: z.number().int().min(0).max(100),
    durability: z.number().int().min(0).max(100)
  })
  .strict();

export const createCharacterRequestSchema = z.object({
  name: z.string().min(2).max(60),
  summary: z.string().min(10).max(300),
  avatarUrl: z.string().url().startsWith('https://'),
  coreStats: coreStatsSchema,
  traits: z.record(z.unknown()).default({}),
  isOriginalConfirmed: z.literal(true)
});

export const patchCharacterRequestSchema = z
  .object({
    name: z.string().min(2).max(60).optional(),
    summary: z.string().min(10).max(300).optional(),
    avatarUrl: z.string().url().startsWith('https://').optional(),
    coreStats: coreStatsSchema.optional(),
    traits: z.record(z.unknown()).optional(),
    visibility: visibilitySchema.optional()
  })
  .refine((value) => Object.keys(value).length > 0, 'at_least_one_field_required');

export type CreateCharacterRequest = z.infer<typeof createCharacterRequestSchema>;
export type PatchCharacterRequest = z.infer<typeof patchCharacterRequestSchema>;
