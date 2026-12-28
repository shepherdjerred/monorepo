import { expect, test } from "vitest";
import { SCHEDULES } from "./schedule-definitions.ts";
import { buildScheduleState } from "./schedule-state.ts";

const DATABASE_NOTE = "Awaiting media database and compatible workers";

test.each([
  [
    "media-capacity",
    "Awaiting capacity observation acceptance and compatible workers",
  ],
  ["media-downloads", DATABASE_NOTE],
  ["media-watch", DATABASE_NOTE],
  ["media-feeds", DATABASE_NOTE],
  ["media-due", DATABASE_NOTE],
  ["media-inventory", DATABASE_NOTE],
  [
    "media-playback",
    "AI-605: awaiting final historical playback snapshot and sealed legacy handoff",
  ],
])(
  "%s runs by default and leaves its bootstrap pause, but not an operator's",
  (id, note) => {
    const schedule = SCHEDULES.find((entry) => entry.id === id);
    if (schedule === undefined) throw new Error(`Missing schedule ${id}`);
    expect(buildScheduleState(schedule, {})).toEqual({ paused: false });
    expect(buildScheduleState(schedule, {}, { paused: true, note })).toEqual({
      paused: false,
    });
    const held = { paused: true, note: "Paused by operator" };
    expect(buildScheduleState(schedule, {}, held)).toEqual(held);
  },
);
