import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

export const APPLE_ASC_AUDIT_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "apple-asc-audit-daily",
  workflowType: "runAppleAscAudit",
  args: [],
  // 14:00 UTC daily (06:00/07:00 Pacific) — staggered alongside morning infra audits.
  timing: {
    kind: "cron",
    expression: "0 14 * * *",
    timezone: "UTC",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  // Covers 3 × 3-minute Activity attempts plus exponential retry backoff with margin.
  workflowExecutionTimeout: "15 minutes",
  retiredPauseNotes: [
    "Awaiting Temporal workflow/infra-worker rollout with runAppleAscAudit and App Store Connect credentials",
  ],
  memo: "Daily App Store Connect REST API v1 audit of signing certificates, provisioning profiles, and Bundle ID capability drift against packages/homelab/src/apple-apps.json",
};
