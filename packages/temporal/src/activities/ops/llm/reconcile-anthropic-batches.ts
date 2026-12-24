import { z } from "zod";
import { postToLlmGateway } from "./gateway-request.ts";

const ReconciliationSchema = z.object({
  started: z.number().int().nonnegative(),
  active: z.number().int().nonnegative(),
  failed: z.array(z.uuid()),
  unresolved_submissions: z.number().int().nonnegative(),
});

async function reconcileAnthropicBatches() {
  return ReconciliationSchema.parse(
    await postToLlmGateway({
      path: "/internal/v1/anthropic-batches/reconcile",
      failure: "AnthropicBatchReconciliation",
      timeoutMs: 20_000,
    }),
  );
}

export const anthropicBatchReconciliationActivities = {
  reconcileAnthropicBatches,
};

export type AnthropicBatchReconciliationActivities =
  typeof anthropicBatchReconciliationActivities;
