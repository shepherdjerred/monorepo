import { expect, test } from "vitest";
import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { SCHEDULES } from "./schedule-definitions.ts";
import { buildScheduleState } from "./schedule-state.ts";

function requireSeasonalSchedule(id: string): (typeof SCHEDULES)[number] {
  const schedule = SCHEDULES.find((entry) => entry.id === id);
  if (schedule === undefined) {
    throw new Error(`Expected schedule ${id} to be registered`);
  }
  return schedule;
}

test("Storm seasonal calendar and fountain schedules retire bootstrap pauses and preserve operator holds", () => {
  const calendar = requireSeasonalSchedule("the-storm-seasonal-calendar");
  expect(buildScheduleState(calendar, {})).toEqual({ paused: false });
  expect(
    buildScheduleState(
      calendar,
      {},
      {
        paused: true,
        note: "Awaiting 100% candidate traffic for stormSeasonalCalendar, the seasonal forum worker, and the verified Discord destination",
      },
    ),
  ).toEqual({ paused: false });
  const operatorHold = { paused: true, note: "Paused by operator" };
  expect(buildScheduleState(calendar, {}, operatorHold)).toEqual(operatorHold);

  const fountain = requireSeasonalSchedule("the-storm-seasonal-fountain");
  expect(buildScheduleState(fountain, {})).toEqual({ paused: false });
  expect(
    buildScheduleState(
      fountain,
      {},
      {
        paused: true,
        note: "Awaiting approval of the Spawn Town lantern placement and live Paper acceptance",
      },
    ),
  ).toEqual({ paused: false });
  expect(buildScheduleState(fountain, {}, operatorHold)).toEqual(operatorHold);
});

test("Storm seasonal world reconciliation runs every 15 minutes and unpauses after visual sign-off", () => {
  const note =
    "Awaiting Snowy/Festive Spawn overlay deployment and sandbox sign-off";
  const schedule = requireSeasonalSchedule("the-storm-seasonal-world");
  expect(schedule).toMatchObject({
    workflowType: "runStormSeasonalWorldReconciliationWorkflow",
    args: [],
    timing: { kind: "interval", every: "15 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    retiredPauseNotes: [note],
  });
  expect(buildScheduleState(schedule, {})).toEqual({ paused: false });
  expect(buildScheduleState(schedule, {}, { paused: true, note })).toEqual({
    paused: false,
  });
});
