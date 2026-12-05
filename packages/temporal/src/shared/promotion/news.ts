import { z } from "zod/v4";

export const StormNewsDraftIdSchema = z.iso.date();
export const StormNewsRevisionSchema = z.hash("sha256");
export const StormNewsTargetIdSchema = z.string().regex(/^[a-z0-9-]+$/);

// The model accepts a string pattern, but rejects Zod's sha1_hex format.
const StormNewsCommitIdSchema = z.string().regex(z.regexes.sha1_hex);

export const StormNewsScreeningSchema = z.strictObject({
  commits: z.array(StormNewsCommitIdSchema),
});

export const StormNewsAssignmentSchema = z.strictObject({
  draftId: StormNewsDraftIdSchema,
  revision: StormNewsRevisionSchema,
  occurrenceId: z.string().min(1),
});
export type StormNewsAssignment = z.infer<typeof StormNewsAssignmentSchema>;

export const StormNewsCopySchema = z.strictObject({
  targetId: StormNewsTargetIdSchema,
  title: z.string().trim().min(1).max(300).nullable(),
  body: z.string().trim().min(1).max(5000),
  commits: z.array(StormNewsCommitIdSchema).min(1),
});

export const StormNewsDecisionSchema = z.strictObject({
  reason: z.string().trim().min(1).max(400),
  updates: z.array(StormNewsCopySchema),
});

export const StormNewsReviewSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("show"), id: StormNewsDraftIdSchema }),
  z.strictObject({
    action: z.literal("approve"),
    id: StormNewsDraftIdSchema,
    revision: StormNewsRevisionSchema,
    targetIds: z.array(StormNewsTargetIdSchema).min(1),
  }),
  z.strictObject({
    action: z.literal("reject"),
    id: StormNewsDraftIdSchema,
    revision: StormNewsRevisionSchema,
  }),
  z.strictObject({
    action: z.literal("revise"),
    id: StormNewsDraftIdSchema,
    revision: StormNewsRevisionSchema,
    targetId: StormNewsTargetIdSchema,
    body: StormNewsCopySchema.shape.body,
    title: StormNewsCopySchema.shape.title.optional(),
  }),
  z.strictObject({ action: z.literal("resume-scan") }),
]);
export type StormNewsReview = z.infer<typeof StormNewsReviewSchema>;

export function stormNewsOccurrenceId(
  draftId: string,
  revision: string,
  targetId: string,
): string {
  return `storm-news/${draftId}/${revision}/${targetId}`;
}
