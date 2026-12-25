import { z } from "zod/v4";
import { redactPromotionUrls } from "#activities/promotion/redaction.ts";

const ActionResultSchema = z.looseObject({
  success: z.literal(true),
  navigated: z.boolean(),
  /** Other tabs the action opened. This tab did not switch to them. */
  openedTabIds: z.array(z.string().min(1)),
});
export type PromotionActionResult = z.infer<typeof ActionResultSchema>;

/** Reads the service's report of one checked action, without URL secrets. */
export function parsePromotionActionResult(
  raw: unknown,
): PromotionActionResult {
  return ActionResultSchema.parse(
    JSON.parse(redactPromotionUrls(JSON.stringify(raw))),
  );
}

/**
 * Whether an effect's outcome may be on a page that nobody read. The caller
 * must then treat the effect as uncertain, not as finished.
 */
export function outcomeMayBeElsewhere(result: PromotionActionResult): boolean {
  return result.openedTabIds.length > 0;
}
