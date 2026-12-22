import { describe, expect, test } from "vitest";
import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { SCHEDULES } from "./schedule-definitions.ts";
import { buildScheduleState } from "./schedule-state.ts";

describe("Anthropic batch reconciliation schedule", () => {
  test("starts paused and skips overlapping passes", () => {
    const schedule = SCHEDULES.find(
      (entry) => entry.id === "anthropic-batch-reconciliation",
    );
    expect(schedule).toBeDefined();
    if (schedule === undefined) return;
    expect(schedule).toMatchObject({
      workflowType: "runAnthropicBatchReconciliation",
      args: [],
      timing: { kind: "interval", every: "15 minutes" },
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      workflowExecutionTimeout: "3 minutes",
    });
    expect(buildScheduleState(schedule, {})).toEqual({
      paused: true,
      note: schedule.initialPauseNote,
    });
  });
});
