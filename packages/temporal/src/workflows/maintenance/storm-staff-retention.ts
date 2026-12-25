import { log, proxyActivities } from "@temporalio/workflow";
import type { StormStaffRetentionActivities } from "#activities/maintenance/storm-staff-retention.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { FIRST_PARTY_OUTAGE_RETRY } from "#workflows/infra/first-party-retry.ts";

const { expireStormStaffRecords } =
  proxyActivities<StormStaffRetentionActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "1 hour",
    heartbeatTimeout: "1 minute",
    // Each page only removes expired records, so a repeat finds nothing extra.
    retry: FIRST_PARTY_OUTAGE_RETRY,
  });

/** The service's flag decides whether this counts expired records or removes them. */
export async function runStormStaffRetention() {
  const result = await expireStormStaffRecords();
  log.info("Storm staff record retention completed", result);
  return result;
}
