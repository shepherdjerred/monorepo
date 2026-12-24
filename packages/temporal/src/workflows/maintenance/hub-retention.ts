import { log, proxyActivities } from "@temporalio/workflow";
import type { HubRetentionActivities } from "#activities/maintenance/hub-retention.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { FIRST_PARTY_OUTAGE_RETRY } from "#workflows/infra/first-party-retry.ts";

const { purgeHubRetention } = proxyActivities<HubRetentionActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "1 minute",
  // Six 30-second request timeouts plus backoff fit the five-minute execution.
  // Deletes only rows past their cutoff, so a repeat finds nothing extra.
  retry: FIRST_PARTY_OUTAGE_RETRY,
});

export async function runHubRetentionPurge() {
  const result = await purgeHubRetention();
  log.info("Hub retention purge completed", result);
  return result;
}
