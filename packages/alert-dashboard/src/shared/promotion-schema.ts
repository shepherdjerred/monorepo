import { z } from "zod";

export const PromotionHistoryInputSchema = z.object({
  targetId: z.string().min(1).max(120).optional(),
  batchId: z.string().min(1).max(120).optional(),
  mode: z
    .enum(["preview", "run", "reconcile", "cleanup", "unknown"])
    .optional(),
  since: z.string().min(1).max(64).optional(),
  cursor: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type PromotionHistoryInput = z.infer<typeof PromotionHistoryInputSchema>;

export const PromotionRedditPostsInputSchema = z.object({
  runId: z.string().min(1).max(256),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type PromotionRedditPostsInput = z.infer<
  typeof PromotionRedditPostsInputSchema
>;

export const PromotionNewsDraftInputSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "Expected YYYY-MM-DD date"),
});

const NewsDateSchema = z.iso.date();
const NewsRevisionSchema = z.hash("sha256");
const NewsTargetSchema = z.string().regex(/^[a-z0-9-]+$/u);

export const PromotionNewsReviewInputSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal(["list", "resume-scan"]) }),
  z.strictObject({ action: z.literal("show"), id: NewsDateSchema }),
  z.strictObject({
    action: z.literal("reject"),
    id: NewsDateSchema,
    revision: NewsRevisionSchema,
  }),
  z.strictObject({
    action: z.literal("approve"),
    id: NewsDateSchema,
    revision: NewsRevisionSchema,
    targetIds: z.array(NewsTargetSchema).min(1),
  }),
  z.strictObject({
    action: z.literal("revise"),
    id: NewsDateSchema,
    revision: NewsRevisionSchema,
    targetId: NewsTargetSchema,
    body: z.string().trim().min(1).max(5000),
    title: z.string().trim().min(1).max(300).optional(),
  }),
]);
export type PromotionNewsReviewInput = z.infer<
  typeof PromotionNewsReviewInputSchema
>;
