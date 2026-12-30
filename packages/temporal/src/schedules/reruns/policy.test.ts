import { ScheduleOverlapPolicy } from "@temporalio/client";
import { expect, test } from "vitest";
import { SCHEDULE_RERUNS_SCHEDULE } from "#schedules/maintenance/schedule-reruns.ts";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";
import {
  RERUN_DAILY_JOB,
  type ScheduleDefinition,
} from "#schedules/schedule-types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { CronExpressionParser } from "cron-parser";
import {
  currentSlot,
  RERUN_CHECK_INTERVAL_MS,
  rerunnableSchedules,
} from "./policy.ts";

function definition(
  overrides: Partial<ScheduleDefinition> = {},
): ScheduleDefinition {
  return {
    namespace: "prod",
    id: "example",
    workflowType: "example",
    args: [],
    timing: { kind: "cron", expression: "0 5 * * *", timezone: "UTC" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "10 minutes",
    memo: "example",
    rerunAfterFailure: RERUN_DAILY_JOB,
    ...overrides,
  };
}

test("the opted-in schedules are exactly the reviewed ones", () => {
  // Add a schedule only after reading its Activities: a second run must be
  // safe after any partial first run, and must not reach a person twice.
  expect(
    rerunnableSchedules(SCHEDULES)
      .map(({ id }) => id)
      .toSorted(),
  ).toEqual([
    "analytics-maintenance",
    "fetcher-skill-capped",
    "site-health-audit-daily",
    "turbo-cache-clean-daily",
    "velero-orphan-audit",
    "web-insights-monitor-daily",
  ]);
});

test("a schedule without the opt-in is never rerun", () => {
  const { rerunAfterFailure: _omitted, ...plain } = definition();
  expect(rerunnableSchedules([plain])).toEqual([]);
});

test.each<[string, Partial<ScheduleDefinition>, RegExp]>([
  [
    "an interval",
    { timing: { kind: "interval", every: "24 hours" } },
    /only a cron schedule/u,
  ],
  [
    "another overlap policy",
    { overlap: ScheduleOverlapPolicy.BUFFER_ONE },
    /must be SKIP/u,
  ],
  [
    "a cadence under an hour",
    {
      timing: { kind: "cron", expression: "*/30 * * * *", timezone: "UTC" },
      workflowExecutionTimeout: "1 minute",
    },
    /more often than hourly/u,
  ],
  [
    "a budget that reaches the next slot",
    { workflowExecutionTimeout: "8 hours" },
    /still be going at the next slot/u,
  ],
])("%s cannot opt in", (_name, overrides, message) => {
  expect(() => rerunnableSchedules([definition(overrides)])).toThrow(message);
});

test("an opt-in needs an execution timeout", () => {
  const { workflowExecutionTimeout: _omitted, ...unbounded } = definition();
  expect(() => rerunnableSchedules([unbounded])).toThrow(
    /workflowExecutionTimeout/u,
  );
});

test("the current slot follows the schedule's timezone", () => {
  const cron = { expression: "0 5 * * *", timezone: "America/Los_Angeles" };
  const slot = new Date("2026-12-24T13:00:00.000Z");
  expect(currentSlot({ cron }, slot)).toEqual(slot);
  expect(currentSlot({ cron }, new Date(slot.getTime() + 1))).toEqual(slot);
  expect(currentSlot({ cron }, new Date(slot.getTime() - 1))).toEqual(
    new Date("2026-12-23T13:00:00.000Z"),
  );
});

test("the maintenance schedule keeps the check interval the budget assumes", () => {
  const { timing } = SCHEDULE_RERUNS_SCHEDULE;
  if (timing.kind !== "cron") throw new Error("expected a cron schedule");
  const slots = CronExpressionParser.parse(timing.expression, {
    tz: timing.timezone,
  });
  const starts = Array.from({ length: 12 }, () => slots.next().getTime());
  for (const [index, start] of starts.slice(1).entries())
    expect(start - (starts[index] ?? 0)).toBe(RERUN_CHECK_INTERVAL_MS);
  expect(SCHEDULE_RERUNS_SCHEDULE.initialPauseNote).toBeUndefined();
});
