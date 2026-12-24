import { ScheduleOverlapPolicy } from "@temporalio/client";
import { msToNumber } from "@temporalio/common/time";
import { CronExpressionParser } from "cron-parser";
import type {
  RerunAfterFailure,
  ScheduleDefinition,
} from "#schedules/schedule-types.ts";

const HOUR_MS = 60 * 60_000;

/** How often `temporal-schedule-reruns` looks, so the longest extra wait. */
export const RERUN_CHECK_INTERVAL_MS = 10 * 60_000;

/** Enough slots to cross a daylight-saving change on a daily schedule. */
const GAP_SAMPLE_SLOTS = 400;
const GAP_SAMPLE_START = new Date("2026-01-01T00:00:00.000Z");

/** The usual budget for a daily job: two reruns, half an hour apart. */
export const RERUN_DAILY_JOB: RerunAfterFailure = {
  maxReruns: 2,
  delay: "30 minutes",
};

/** An opted-in schedule with its budget resolved to milliseconds. */
export type RerunnableSchedule = {
  id: string;
  cron: { expression: string; timezone: string };
  maxReruns: number;
  delayMs: number;
  executionTimeoutMs: number;
};

function smallestSlotGapMs(cron: RerunnableSchedule["cron"]): number {
  const slots = CronExpressionParser.parse(cron.expression, {
    currentDate: GAP_SAMPLE_START,
    tz: cron.timezone,
  });
  let previous = slots.next().getTime();
  let smallest = Number.POSITIVE_INFINITY;
  for (let slot = 1; slot < GAP_SAMPLE_SLOTS; slot += 1) {
    const next = slots.next().getTime();
    smallest = Math.min(smallest, next - previous);
    previous = next;
  }
  return smallest;
}

/** The latest scheduled slot at or before `now`. */
export function currentSlot(
  schedule: Pick<RerunnableSchedule, "cron">,
  now: Date,
): Date {
  return CronExpressionParser.parse(schedule.cron.expression, {
    // `prev` is strictly earlier, and a slot that starts exactly now counts.
    currentDate: new Date(now.getTime() + 1),
    tz: schedule.cron.timezone,
  })
    .prev()
    .toDate();
}

function resolveRerunnable(
  schedule: ScheduleDefinition,
  policy: RerunAfterFailure,
): RerunnableSchedule {
  const invalid = (reason: string) =>
    new Error(`Schedule ${schedule.id} cannot opt in to reruns: ${reason}`);
  if (schedule.timing.kind !== "cron")
    throw invalid("only a cron schedule has a slot to count reruns from");
  if (schedule.overlap !== ScheduleOverlapPolicy.SKIP)
    throw invalid("its overlap policy must be SKIP");
  if (schedule.workflowExecutionTimeout === undefined)
    throw invalid("it needs a workflowExecutionTimeout to bound each run");
  const { expression, timezone } = schedule.timing;
  const resolved: RerunnableSchedule = {
    id: schedule.id,
    cron: { expression, timezone },
    maxReruns: policy.maxReruns,
    delayMs: msToNumber(policy.delay),
    executionTimeoutMs: msToNumber(schedule.workflowExecutionTimeout),
  };
  const gapMs = smallestSlotGapMs(resolved.cron);
  if (gapMs < HOUR_MS) throw invalid("it runs more often than hourly");
  const budgetMs =
    resolved.executionTimeoutMs +
    resolved.maxReruns *
      (resolved.delayMs +
        RERUN_CHECK_INTERVAL_MS +
        resolved.executionTimeoutMs);
  if (budgetMs >= gapMs)
    throw invalid("its last rerun could still be going at the next slot");
  return resolved;
}

/** Every opted-in schedule. Throws when a declaration breaks the contract. */
export function rerunnableSchedules(
  schedules: readonly ScheduleDefinition[],
): RerunnableSchedule[] {
  return schedules.flatMap((schedule) =>
    schedule.rerunAfterFailure === undefined
      ? []
      : [resolveRerunnable(schedule, schedule.rerunAfterFailure)],
  );
}
