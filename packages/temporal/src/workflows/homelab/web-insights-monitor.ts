import { proxyActivities } from "@temporalio/workflow";
import type { WebInsightsActivities } from "#activities/infra/web-insights/activities.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { WebInsightsRunReport } from "#shared/web-insights/types.ts";

// One Activity collects GSC, Bing, Cloudflare AI-bot, and PageSpeed Insights
// telemetry concurrently on the infra worker and updates each succeeding
// source's Prometheus gauges synchronously. Partial upstream failures are
// recorded in logs and per-source timestamps rather than failing healthy sources.
const { collectWebInsights } = proxyActivities<WebInsightsActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "3 minutes",
  retry: {
    maximumAttempts: 2,
    initialInterval: "30 seconds",
  },
});

const { collectCloudflareR2Usage } = proxyActivities<WebInsightsActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "2 minutes",
  retry: {
    maximumAttempts: 2,
    initialInterval: "30 seconds",
  },
});

/**
 * Collect daily web-insights metrics across GSC, Bing Webmaster Tools,
 * Cloudflare AI/search bot traffic, and flagship PageSpeed Insights URLs,
 * publishing `web_insights_*` Prometheus gauges.
 */
export async function runWebInsightsMonitor(): Promise<WebInsightsRunReport> {
  return collectWebInsights();
}

export async function runCloudflareR2Usage(): Promise<void> {
  await collectCloudflareR2Usage();
}
