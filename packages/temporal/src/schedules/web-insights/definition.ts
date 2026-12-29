import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  RERUN_DAILY_JOB,
  type ScheduleDefinition,
} from "#schedules/schedule-types.ts";

export const WEB_INSIGHTS_MONITOR_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "web-insights-monitor-daily",
  workflowType: "runWebInsightsMonitor",
  args: [],
  // 06:45 PT — staggered after site-health-audit-daily (06:15) and
  // homelab-audit-daily (06:30).
  timing: {
    kind: "cron",
    expression: "45 6 * * *",
    timezone: "America/Los_Angeles",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  // Covers 2 × 5-minute Activity attempts plus 30 s retry backoff with margin.
  workflowExecutionTimeout: "15 minutes",
  rerunAfterFailure: RERUN_DAILY_JOB,
  memo: "Daily GSC, Bing Webmaster, Cloudflare AI-bot, and flagship PSI telemetry collection; publishes web_insights_* metrics for WebInsights alerts and Grafana",
};

export const CLOUDFLARE_R2_USAGE_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "cloudflare-r2-usage",
  workflowType: "runCloudflareR2Usage",
  args: [],
  timing: {
    kind: "cron",
    expression: "17 */6 * * *",
    timezone: "UTC",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  workflowExecutionTimeout: "6 minutes",
  memo: "Collect R2 usage and estimated monthly cost every six hours",
};

export const WEB_INSIGHTS_SCHEDULES = [
  WEB_INSIGHTS_MONITOR_SCHEDULE,
  CLOUDFLARE_R2_USAGE_SCHEDULE,
] as const;
