import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "./schedule-types.ts";
import { RERUN_DAILY_JOB } from "#schedules/reruns/policy.ts";

export const SITE_HEALTH_AUDIT_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "site-health-audit-daily",
  workflowType: "runSiteHealthAudit",
  args: [],
  // 06:15 PT — staggered between dns-audit-daily (06:00) and
  // homelab-audit-daily (06:30).
  timing: {
    kind: "cron",
    expression: "15 6 * * *",
    timezone: "America/Los_Angeles",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  // Covers 2 × 3-minute Activity attempts plus 30 s retry backoff with margin.
  workflowExecutionTimeout: "10 minutes",
  rerunAfterFailure: RERUN_DAILY_JOB,
  memo: "Daily live HTTP site-health probe across public sites, hidden sites, and active www redirects; publishes site_health_* metrics for SiteHealthRegression alerts",
};
