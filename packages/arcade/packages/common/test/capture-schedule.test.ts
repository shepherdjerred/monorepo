import { expect, it } from "vitest";
import { CaptureSchedule } from "@arcade/common/runtime/capture-schedule.ts";

it("selects near the output cadence despite early and jittered renders", () => {
  const schedule = new CaptureSchedule(30);
  const frames = Array.from(
    { length: 121 },
    (_, index) => index * 16.1 + (index % 3) * 0.5,
  );
  const selected = frames.filter((time) => schedule.take(time));
  expect(selected.length).toBe(59);
  expect(
    Math.max(
      ...selected
        .slice(1)
        .map((time, index) => time - (selected[index] ?? time)),
    ),
  ).toBeLessThan(50);
});

it("resumes at the current slot after a stall without selecting catch-up frames", () => {
  const schedule = new CaptureSchedule(30);
  const times = [0, 16, 32, 1000, 1001, 1016, 1033, 1049, 1066];
  expect(times.filter((time) => schedule.take(time))).toEqual([
    0, 32, 1000, 1033, 1066,
  ]);
});
