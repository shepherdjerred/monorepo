import { log, proxyActivities } from "@temporalio/workflow";
import type { AnalyticsActivities } from "#activities/infra/analytics/index.ts";
import type { AnalyticsMaintenanceResult } from "#activities/infra/analytics/analytics-maintenance.ts";
import type { AnalyticsPinterestSyncResult } from "#activities/infra/analytics/analytics-pinterest-sync.ts";
import type { StormDiscordInvitesSyncResult } from "#activities/infra/analytics/analytics-storm-discord-invites-sync.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { syncAnalyticsPinterest } = proxyActivities<AnalyticsActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "10 minutes",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "30 seconds",
    backoffCoefficient: 2,
    maximumInterval: "5 minutes",
  },
});

const { runAnalyticsMaintenance, syncStormDiscordInvites } =
  proxyActivities<AnalyticsActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "5 minutes",
    heartbeatTimeout: "2 minutes",
    retry: {
      maximumAttempts: 3,
      initialInterval: "30 seconds",
      backoffCoefficient: 2,
      maximumInterval: "2 minutes",
    },
  });

export async function runAnalyticsPinterestSyncWorkflow(): Promise<AnalyticsPinterestSyncResult> {
  const result = await syncAnalyticsPinterest();
  log.info("Analytics Pinterest sync workflow completed", {
    status: result.status,
  });
  return result;
}

export async function runAnalyticsMaintenanceWorkflow(): Promise<AnalyticsMaintenanceResult> {
  const result = await runAnalyticsMaintenance();
  log.info("Analytics maintenance workflow completed", {
    status: result.status,
  });
  return result;
}

export async function runStormDiscordInvitesSyncWorkflow(): Promise<StormDiscordInvitesSyncResult> {
  const result = await syncStormDiscordInvites();
  log.info("Storm Discord invites sync workflow completed", {
    status: result.status,
  });
  return result;
}
