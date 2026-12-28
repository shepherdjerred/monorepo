import { describe, expect, it } from "vitest";
import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { ANTISPAM_SCHEDULES } from "./index.ts";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";
import { buildScheduleState } from "#schedules/schedule-state.ts";
import {
  antispamShadowBackfillWorkflow,
  runAntispamDailyMaintenanceWorkflow,
  runAntispamReconcileWorkflow,
} from "#workflows/infra/antispam.ts";

describe("antispam schedules", () => {
  it("registers both antispam schedules in the central SCHEDULES list", () => {
    const ids = new Set(SCHEDULES.map((schedule) => schedule.id));
    expect(ids.has("antispam-reconcile")).toBe(true);
    expect(ids.has("antispam-daily-maintenance")).toBe(true);
  });

  it("exports all antispam workflow entrypoints from #workflows/index.ts", () => {
    expect(typeof runAntispamReconcileWorkflow).toBe("function");
    expect(typeof runAntispamDailyMaintenanceWorkflow).toBe("function");
    expect(typeof antispamShadowBackfillWorkflow).toBe("function");
  });

  it.each([
    {
      id: "antispam-reconcile",
      label: "every 15 minutes",
      workflowType: "runAntispamReconcileWorkflow",
      expression: "*/15 * * * *",
    },
    {
      id: "antispam-daily-maintenance",
      label: "at 11:00 UTC",
      workflowType: "runAntispamDailyMaintenanceWorkflow",
      expression: "0 11 * * *",
    },
  ])(
    "configures $id $label and paused initially",
    ({ id, workflowType, expression }) => {
      const schedule = ANTISPAM_SCHEDULES.find(
        (candidate) => candidate.id === id,
      );
      expect(schedule).toBeDefined();
      expect(schedule?.workflowType).toBe(workflowType);
      expect(schedule?.timing).toEqual({
        kind: "cron",
        expression,
        timezone: "UTC",
      });
      expect(schedule?.taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
      expect(schedule?.overlap).toBe(ScheduleOverlapPolicy.SKIP);
      expect(schedule?.initialPauseNote).toContain("antispam activation");
      if (schedule !== undefined) {
        expect(buildScheduleState(schedule, {})).toEqual({
          paused: true,
          note: schedule.initialPauseNote,
        });
      }
    },
  );
});
