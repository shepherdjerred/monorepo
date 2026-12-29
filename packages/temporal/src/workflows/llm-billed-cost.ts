import { log, proxyActivities } from "@temporalio/workflow";
import type { LlmBilledCostActivities } from "#activities/agent/llm-billed-cost.ts";
import type {
  LlmLedgerActivities,
  LlmPriceBackfillPage,
  LlmPriceBackfillPosition,
} from "#activities/ops/llm/gateway-ledger.ts";
import type { LlmBillingSnapshot } from "#shared/llm-billing/shared.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { reconcileLlmBilledCost } = proxyActivities<LlmBilledCostActivities>({
  taskQueue: TASK_QUEUES.BILLING,
  startToCloseTimeout: "2 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "30 seconds",
    backoffCoefficient: 2,
    maximumInterval: "2 minutes",
  },
});

export async function runLlmBilledCostReconciliation(
  cadence?: "weekly",
): Promise<LlmBillingSnapshot> {
  if (cadence === "weekly") {
    const result = await reconcileLlmBilledCost(62);
    if (result.balances && result.balances.discrepant > 0) {
      log.warn(
        "Verified provider balances differ from the gateway ledger",
        result.balances,
      );
    }
    return result;
  }
  return await reconcileLlmBilledCost();
}

const { reconcileAnthropicBatches } = proxyActivities<LlmLedgerActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "30 seconds",
  retry: {
    // A retry observes in-flight leases and can dispatch work into free slots.
    maximumAttempts: 3,
  },
});

async function runAnthropicBatchReconciliation() {
  const result = await reconcileAnthropicBatches();
  if (result.failed.length > 0 || result.unresolved_submissions > 0) {
    log.warn("Anthropic batch reconciliation needs attention", result);
  }
  return result;
}

const { checkLlmBudgetTotals } = proxyActivities<LlmLedgerActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "1 minute",
  // The gateway answers 503 while its one report connection is taken.
  retry: { initialInterval: "10 seconds", maximumAttempts: 5 },
});

async function runLlmBudgetTotalsCheck() {
  const result = await checkLlmBudgetTotals();
  if (result.different > 0) {
    log.warn("LLM budget totals do not match the recorded turns", result);
  }
  return result;
}

/** 100,000 turns. A run that stops here reports itself incomplete. */
const MAX_PAGES = 100;

const { backfillLlmPricesPage } = proxyActivities<LlmLedgerActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 3 },
});

export type LlmPriceBackfillResult = {
  readonly scanned: number;
  readonly priced: number;
  readonly apiUsd: number;
  readonly subscriptionEquivalentUsd: number;
  readonly complete: boolean;
};

async function runLlmPriceBackfill(): Promise<LlmPriceBackfillResult> {
  let scanned = 0;
  let priced = 0;
  let apiUsd = 0;
  let subscriptionEquivalentUsd = 0;
  let after: LlmPriceBackfillPosition | null = null;
  let complete = false;
  for (let pages = 0; !complete && pages < MAX_PAGES; pages += 1) {
    const page: LlmPriceBackfillPage = await backfillLlmPricesPage(after);
    scanned += page.scanned;
    priced += page.priced;
    apiUsd += page.api_usd;
    subscriptionEquivalentUsd += page.subscription_equivalent_usd;
    after = page.next;
    complete = after === null;
  }
  const result = {
    scanned,
    priced,
    apiUsd,
    subscriptionEquivalentUsd,
    complete,
  };
  if (!complete) log.warn("LLM price backfill reached its page limit", result);
  return result;
}

export const llmLedgerWorkflows = {
  runAnthropicBatchReconciliation,
  runLlmBudgetTotalsCheck,
  runLlmPriceBackfill,
};
