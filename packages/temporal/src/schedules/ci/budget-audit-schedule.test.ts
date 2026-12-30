import { ScheduleOverlapPolicy } from "@temporalio/client";
import { describe, expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { buildSchedulePolicies } from "#schedules/register-schedules.ts";
import { expectActiveSchedulePreservesOperatorHold } from "#schedules/reconciliation/schedule-state.test-support.ts";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";

describe("ci-budget-audit-weekly schedule", () => {
  test("runs Mondays at 08:00 Pacific on monorepo-workflows, skips overlaps, and registers active", () => {
    const schedule = SCHEDULES.find(
      (entry) => entry.id === "ci-budget-audit-weekly",
    );
    expect(schedule).toBeDefined();
    if (schedule === undefined) return;

    expect(schedule).toMatchObject({
      namespace: "prod",
      workflowType: "runCiBudgetAuditWorkflow",
      args: [],
      timing: {
        kind: "cron",
        expression: "0 8 * * 1",
        timezone: "America/Los_Angeles",
      },
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      workflowExecutionTimeout: "15 minutes",
    });
    expect(buildSchedulePolicies(schedule).catchupWindow).toBe("1 hour");
    expectActiveSchedulePreservesOperatorHold(schedule);
  });
});
