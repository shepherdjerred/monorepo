import { expect } from "vitest";
import { buildScheduleState } from "#schedules/schedule-state.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

export function expectActiveSchedulePreservesOperatorHold(
  schedule: ScheduleDefinition,
  options: {
    env?: Readonly<Record<string, string | undefined>>;
    validateEnvironment?: boolean;
  } = {},
): void {
  const env = options.env ?? {};
  const validateEnvironment = options.validateEnvironment ?? true;
  expect(schedule.initialPauseNote).toBeUndefined();
  expect(
    buildScheduleState(schedule, env, undefined, validateEnvironment),
  ).toEqual({ paused: false });
  const operatorHold = { paused: true, note: "Paused by operator" };
  expect(
    buildScheduleState(schedule, env, operatorHold, validateEnvironment),
  ).toEqual(operatorHold);
}
