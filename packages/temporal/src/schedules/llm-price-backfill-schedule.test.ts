import { expect, test } from "vitest";
import { SCHEDULES } from "./schedule-definitions.ts";
import { buildScheduleState } from "./schedule-state.ts";

test("the LLM price backfill starts paused, and a redeploy keeps what the operator chose", () => {
  const schedule = SCHEDULES.find((entry) => entry.id === "llm-price-backfill");
  if (schedule === undefined) throw new Error("no such schedule");
  const created = buildScheduleState(schedule, {});
  expect(created).toEqual({ paused: true, note: schedule.initialPauseNote });
  expect(created.note).toContain("repeated turns are marked");
  expect(created.note).toContain("dry run");

  expect(buildScheduleState(schedule, {}, created)).toEqual(created);
  const held = { paused: true, note: "held by an operator" };
  expect(buildScheduleState(schedule, {}, held)).toEqual(held);
  expect(buildScheduleState(schedule, {}, { paused: false })).toEqual({
    paused: false,
  });
});
