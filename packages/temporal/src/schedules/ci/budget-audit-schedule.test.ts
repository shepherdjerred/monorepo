import { ScheduleOverlapPolicy } from "@temporalio/client";
import { describe, expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { buildSchedulePolicies } from "#schedules/register-schedules.ts";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";
import { buildScheduleState } from "#schedules/schedule-state.ts";

describe("ci-budget-audit-weekly schedule", () => {
  test("runs Mondays at 08:00 Pacific on monorepo-workflows, skips overlaps, and starts paused until cutover", () => {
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
    expect(schedule.initialPauseNote).toContain("100% candidate traffic");
    expect(buildScheduleState(schedule, {})).toEqual({
      paused: true,
      note: schedule.initialPauseNote,
    });
    expect(
      buildScheduleState(
        schedule,
        {},
        { paused: false, note: "Candidate promoted to 100%" },
      ),
    ).toEqual({ paused: false });
  });
});
