import { log, proxyActivities } from "@temporalio/workflow";
import type { BrowserFreshnessActivities } from "#activities/maintenance/browser/freshness.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { checkBrowserFreshness } = proxyActivities<BrowserFreshnessActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "1 minute",
  retry: {
    maximumAttempts: 2,
    initialInterval: "15 seconds",
    maximumInterval: "1 minute",
  },
});

export async function runBrowserFreshnessCheck() {
  const report = await checkBrowserFreshness();
  if (report.ok) {
    log.info("Browser freshness check passed", report);
  } else {
    log.warn(
      "Browser freshness check reported drift or unhealthy doctor",
      report,
    );
  }
  return report;
}
