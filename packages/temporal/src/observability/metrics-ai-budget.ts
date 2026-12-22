import type { ApplicationFailure } from "@temporalio/common";
import { Counter } from "prom-client";
import { deferredProviderBudget } from "#lib/agent-runner/errors.ts";
import {
  OPENAI_BUDGET_CODES,
  type OpenAiBudgetCode,
  type ProviderBudgetExceeded,
} from "#lib/agent-runner/provider-budget.ts";
import {
  OPENAI_WORKLOAD_CREDENTIALS,
  type OpenAiWorkload,
} from "#shared/agent/openai-workload-credentials.ts";
import { register } from "./metrics.ts";

export const providerBudgetDeferredTotal = new Counter({
  name: "temporal_ai_provider_budget_deferred_total",
  help: "Temporal AI runs that deferred paid work after a provider spend or credit limit",
  labelNames: ["workload", "code"] as const,
  registers: [register],
});

// Pre-initialize every workload × budget code series to 0 so Prometheus
// `increase(...[1h])` captures the very first `0 -> 1` deferral instead of
// dropping an `absent -> 1` transition.
for (const workload of Object.keys(OPENAI_WORKLOAD_CREDENTIALS)) {
  for (const code of OPENAI_BUDGET_CODES)
    providerBudgetDeferredTotal.inc({ workload, code }, 0);
}

export function recordAiProviderBudgetDeferred(
  workload: OpenAiWorkload,
  code: OpenAiBudgetCode,
): void {
  providerBudgetDeferredTotal.inc({ workload, code });
}

export function deferAiProviderBudget(
  workload: OpenAiWorkload,
  budget: ProviderBudgetExceeded,
): ApplicationFailure {
  recordAiProviderBudgetDeferred(workload, budget.code);
  return deferredProviderBudget(budget);
}

export async function readAiProviderBudgetDeferredCount(
  workload: OpenAiWorkload,
  code: OpenAiBudgetCode,
): Promise<number> {
  const metric = await providerBudgetDeferredTotal.get();
  return (
    metric.values.find(
      (entry) =>
        entry.labels["workload"] === workload && entry.labels["code"] === code,
    )?.value ?? 0
  );
}
