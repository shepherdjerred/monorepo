import { z } from "zod";
import { FINDING_IDENTIFIER_PATTERN } from "#shared/contract.ts";

export const ResolveFindingRefResultSchema = z.object({
  findingId: z.string(),
  identifier: z.string().regex(FINDING_IDENTIFIER_PATTERN),
  projectSlug: z.string(),
  path: z.string().min(1),
});
export type ResolveFindingRefResult = z.infer<
  typeof ResolveFindingRefResultSchema
>;
