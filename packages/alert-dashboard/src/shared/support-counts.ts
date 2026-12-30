import { z } from "zod";

export const SupportCounts = z.object({
  needsReply: z.number().int().nonnegative(),
  draftsToReview: z.number().int().nonnegative(),
  overdue: z.number().int().nonnegative(),
  deliveryProblems: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
