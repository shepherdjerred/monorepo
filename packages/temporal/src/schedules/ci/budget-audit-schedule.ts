import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

// Mondays at 08:00 Pacific (16:00 UTC in PST / 15:00 UTC in PDT).
// Registered paused until the candidate worker carrying runCiBudgetAuditWorkflow
// receives 100% of monorepo-workflows traffic, preventing WorkflowNotFound
// task failures on stable workers during rollout.
export const CI_BUDGET_AUDIT_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "ci-budget-audit-weekly",
  workflowType: "runCiBudgetAuditWorkflow",
  args: [],
  timing: {
    kind: "cron",
    expression: "0 8 * * 1",
    timezone: "America/Los_Angeles",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  // Covers 2 × 6-minute Activity attempts plus backoff with margin.
  workflowExecutionTimeout: "15 minutes",
  memo: "Weekly Monday CI budget and bottleneck audit across Woodpecker timings, SeaweedFS verify diagnostics, step logs, and Merge Train throughput; files or upvotes deduplicated AI Tracker improvement issues",
  initialPauseNote:
    "Awaiting 100% candidate traffic for runCiBudgetAuditWorkflow; stable workers do not register this Workflow",
};
