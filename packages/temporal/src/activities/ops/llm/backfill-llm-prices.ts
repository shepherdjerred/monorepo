import { z } from "zod";
import { postToLlmGateway } from "./gateway-request.ts";

const PositionSchema = z.object({
  created_at: z.string().min(1),
  id: z.uuid(),
});

export type LlmPriceBackfillPosition = z.infer<typeof PositionSchema>;

const PageSchema = z.object({
  dry_run: z.literal(false),
  scanned: z.number().int().nonnegative(),
  priced: z.number().int().nonnegative(),
  api_usd: z.number(),
  subscription_equivalent_usd: z.number(),
  next: PositionSchema.nullable(),
});

export type LlmPriceBackfillPage = z.infer<typeof PageSchema>;

/**
 * Price up to 1,000 recorded turns that have no price yet. The gateway never
 * changes a priced turn, so a retry of a page that was saved finds less to do.
 */
async function backfillLlmPricesPage(
  after: LlmPriceBackfillPosition | null,
): Promise<LlmPriceBackfillPage> {
  return PageSchema.parse(
    await postToLlmGateway({
      path: "/internal/v1/spend/backfill",
      failure: "LlmPriceBackfill",
      timeoutMs: 45_000,
      body: { dry_run: false, after },
    }),
  );
}

export const llmPriceBackfillActivities = { backfillLlmPricesPage };

export type LlmPriceBackfillActivities = typeof llmPriceBackfillActivities;
