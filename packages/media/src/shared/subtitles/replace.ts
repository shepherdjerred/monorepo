import { z } from "zod";

export const ReplaceSubtitleRequestSchema = z.strictObject({
  language: z.string().trim().min(2).max(32),
  forced: z.boolean().optional().default(false),
  provider: z.string().trim().min(1).max(64).optional(),
  candidateId: z.string().trim().min(1).max(256).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});

export type ReplaceSubtitleRequest = z.output<
  typeof ReplaceSubtitleRequestSchema
>;

export const ReplaceSubtitleResponseSchema = z.strictObject({
  ok: z.literal(true),
  mediaId: z.uuid(),
  assetId: z.uuid(),
  language: z.string(),
  forced: z.boolean(),
  supersededCount: z.int().nonnegative(),
  operationId: z.uuid(),
  enqueued: z.literal(true),
});

export type ReplaceSubtitleResponse = z.output<
  typeof ReplaceSubtitleResponseSchema
>;
