import { Counter } from "prom-client";
import { OPENAI_BUDGET_CODES } from "#lib/agent-runner/provider-budget.ts";
import { register } from "./metrics.ts";

export const providerBudgetDeferredTotal = new Counter({
  name: "temporal_ai_provider_budget_deferred_total",
  help: "Temporal AI runs that deferred paid work after a provider spend or credit limit",
  labelNames: ["workload", "code"] as const,
  registers: [register],
});
for (const workload of ["renovate-enrichment", "reddit-outreach"]) {
  for (const code of OPENAI_BUDGET_CODES)
    providerBudgetDeferredTotal.inc({ workload, code }, 0);
}
