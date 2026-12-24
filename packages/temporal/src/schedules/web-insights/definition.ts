import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";
import { RERUN_DAILY_JOB } from "#schedules/reruns/policy.ts";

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
