import { proxyActivities } from "@temporalio/workflow";
import type {
  LlmCatalogRefreshActivities,
  LlmCatalogRefreshResult,
} from "#activities/agent/llm-catalog-refresh.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { refreshLlmCatalog } = proxyActivities<LlmCatalogRefreshActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  // Long: clones the monorepo, installs the catalog package, runs the
  // deterministic upstream cross-check, and opens a PR on drift. Heartbeats
  // fire every 10s so worker death surfaces in <60s. Pricing and version
  // proposals each need clone/install/check time. Two 40-minute attempts and
  // the 2-minute retry interval fit inside the 90-minute schedule envelope.
  startToCloseTimeout: "40 minutes",
  heartbeatTimeout: "60 seconds",
  retry: {
    maximumAttempts: 2,
    initialInterval: "2 minutes",
    backoffCoefficient: 2,
    maximumInterval: "10 minutes",
  },
});

export async function runLlmCatalogRefresh(): Promise<LlmCatalogRefreshResult> {
  return await refreshLlmCatalog();
}
