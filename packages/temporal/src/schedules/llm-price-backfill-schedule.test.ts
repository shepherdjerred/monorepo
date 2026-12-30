import { expect, test } from "vitest";
import { SCHEDULES } from "./schedule-definitions.ts";
import { buildScheduleState } from "./schedule-state.ts";

test("the LLM price backfill registers active, and a redeploy keeps what the operator chose", () => {
  const schedule = SCHEDULES.find((entry) => entry.id === "llm-price-backfill");
  if (schedule === undefined) throw new Error("no such schedule");
  expect(schedule.initialPauseNote).toBeUndefined();
  const created = buildScheduleState(schedule, {});
  expect(created).toEqual({ paused: false });

  expect(buildScheduleState(schedule, {}, created)).toEqual(created);
  const held = { paused: true, note: "held by an operator" };
  expect(buildScheduleState(schedule, {}, held)).toEqual(held);
  expect(buildScheduleState(schedule, {}, { paused: false })).toEqual({
    paused: false,
  });
});
