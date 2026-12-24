import { Counter } from "prom-client";
import { z } from "zod";
import { register } from "#observability/metrics.ts";
import { postToLlmGateway } from "./gateway-request.ts";

// Without labels, so that it starts at 0 and the first difference is an increase.
export const llmBudgetTotalsMismatches = new Counter({
  name: "llm_budget_totals_mismatches_total",
  help: "Daily LLM spend totals that did not equal their recorded turns, counted again by each check",
  registers: [register],
});

const TotalsCheckSchema = z.object({
  checked: z.number().int().nonnegative(),
  different: z.number().int().nonnegative(),
});

export type LlmBudgetTotalsCheck = z.infer<typeof TotalsCheckSchema>;

/**
 * Ask the gateway whether the daily totals that budgets read equal the recorded
 * turns, and count the ones that do not for the alert.
 */
async function checkLlmBudgetTotals(): Promise<LlmBudgetTotalsCheck> {
  const result = TotalsCheckSchema.parse(
    await postToLlmGateway({
      path: "/internal/v1/budgets/totals-check",
      failure: "LlmBudgetTotalsCheck",
      timeoutMs: 50_000,
    }),
  );
  llmBudgetTotalsMismatches.inc(result.different);
  return result;
}

export const llmBudgetTotalsActivities = { checkLlmBudgetTotals };

export type LlmBudgetTotalsActivities = typeof llmBudgetTotalsActivities;
