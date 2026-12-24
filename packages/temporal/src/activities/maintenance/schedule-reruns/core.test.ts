import { ApplicationFailure, TimeoutFailure } from "@temporalio/common";
import { expect, test, vi } from "vitest";
import type { RerunnableSchedule } from "#schedules/reruns/policy.ts";
import {
  assessReruns,
  triggerRerun,
  type ScheduleAction,
  type ScheduleRerunServer,
  type ScheduleSnapshot,
} from "./core.ts";

const MINUTE = 60_000;
const SLOT = new Date("2026-12-24T05:00:00.000Z");
const NEXT_SLOT = new Date("2026-12-25T05:00:00.000Z");

const DAILY: RerunnableSchedule = {
  id: "daily",
  cron: { expression: "0 5 * * *", timezone: "UTC" },
  maxReruns: 2,
  delayMs: 30 * MINUTE,
  executionTimeoutMs: 10 * MINUTE,
};

function at(minutes: number): Date {
  return new Date(SLOT.getTime() + minutes * MINUTE);
}

/** A run that started `minutes` after the slot; zero is the slot's own run. */
function ran(minutes: number): ScheduleAction {
  return {
    scheduledAt: at(minutes),
    takenAt: new Date(at(minutes).getTime() + 200),
    workflowId: `daily-${String(minutes)}`,
    runId: `run-${String(minutes)}`,
  };
}

type RunStatus = Awaited<ReturnType<ScheduleRerunServer["describeRun"]>>;

const FAILED_RUN: RunStatus = {
  status: "FAILED",
  closedAt: at(5).toISOString(),
};

function server(
  snapshot: Partial<ScheduleSnapshot> | undefined,
  run = FAILED_RUN,
  failure: unknown = new TimeoutFailure("timed out", undefined, "HEARTBEAT"),
) {
  return {
    describeSchedule: vi.fn<ScheduleRerunServer["describeSchedule"]>(() =>
      Promise.resolve(
        snapshot === undefined
          ? undefined
          : {
              paused: false,
              recentActions: [ran(0)],
              runningRunIds: [],
              nextSlot: NEXT_SLOT,
              ...snapshot,
            },
      ),
    ),
    describeRun: vi.fn<ScheduleRerunServer["describeRun"]>(() =>
      Promise.resolve(run),
    ),
    readFailure: vi.fn<ScheduleRerunServer["readFailure"]>(() =>
      Promise.resolve(failure),
    ),
    trigger: vi.fn<ScheduleRerunServer["trigger"]>(() => Promise.resolve()),
  };
}

async function decisionOf(fake: ScheduleRerunServer, now = at(60)) {
  const [assessment] = await assessReruns(fake, [DAILY], now);
  return assessment?.decision;
}

test("a transient failure is rerun once the delay has passed", async () => {
  expect(await decisionOf(server({}), at(34))).toEqual({
    kind: "pending",
    eligibleAt: at(35).toISOString(),
  });
  expect(await decisionOf(server({}), at(35))).toEqual({
    kind: "rerun",
    failedRunId: "run-0",
    rerunNumber: 1,
  });
});

test.each(["COMPLETED", "RUNNING"] as const)(
  "a %s latest run needs nothing",
  async (status) => {
    const fake = server({}, { status });
    expect(await decisionOf(fake)).toEqual({ kind: "idle" });
    expect(fake.readFailure).not.toHaveBeenCalled();
  },
);

test("nothing is rerun while another run of the schedule is going", async () => {
  const fake = server({ runningRunIds: ["run-older"] });
  expect(await decisionOf(fake)).toEqual({ kind: "idle" });
});

test("a schedule that never ran needs nothing", async () => {
  expect(await decisionOf(server({ recentActions: [] }))).toEqual({
    kind: "idle",
  });
});

test("the count comes from the schedule's own actions after the slot", async () => {
  const closed = { status: "FAILED", closedAt: at(45).toISOString() } as const;
  expect(
    await decisionOf(
      // Yesterday's rerun does not count against today's slot.
      server({ recentActions: [ran(-1400), ran(0), ran(40)] }, closed),
      at(90),
    ),
  ).toEqual({ kind: "rerun", failedRunId: "run-40", rerunNumber: 2 });
  expect(
    await decisionOf(
      server({ recentActions: [ran(0), ran(40), ran(90)] }, closed),
      at(180),
    ),
  ).toEqual({ kind: "exhausted", reruns: 2 });
});

test("a paused schedule is refused, and only when its last run failed", async () => {
  expect(await decisionOf(server({ paused: true }))).toEqual({
    kind: "refused",
    reason: "paused",
  });
  expect(
    await decisionOf(server({ paused: true }, { status: "COMPLETED" })),
  ).toEqual({ kind: "idle" });
});

test.each([
  ["CANCELLED", "operator_stopped"],
  ["TERMINATED", "operator_stopped"],
  ["MISSING", "outcome_unknown"],
  ["UNKNOWN", "outcome_unknown"],
] as const)("a %s run is refused as %s", async (status, reason) => {
  expect(await decisionOf(server({}, { status }))).toEqual({
    kind: "refused",
    reason,
  });
});

test("a failure that is not known to be transient is refused", async () => {
  expect(
    await decisionOf(
      server(
        {},
        FAILED_RUN,
        ApplicationFailure.nonRetryable("HTTP 401", "Auth"),
      ),
    ),
  ).toEqual({ kind: "refused", reason: "non_retryable" });
  expect(
    await decisionOf(
      server(
        {},
        FAILED_RUN,
        ApplicationFailure.create({ message: "HTTP 503" }),
      ),
    ),
  ).toEqual({ kind: "refused", reason: "not_transient" });
});

test("a run from an earlier slot is refused", async () => {
  expect(await decisionOf(server({}), at(24 * 60 + 1))).toEqual({
    kind: "refused",
    reason: "earlier_slot",
  });
});

test("a rerun that could reach the next slot is refused", async () => {
  expect(await decisionOf(server({}), at(24 * 60 - 10))).toEqual({
    kind: "refused",
    reason: "next_slot_too_close",
  });
});

test("a schedule missing from the server is refused", async () => {
  expect(await decisionOf(server(undefined))).toEqual({
    kind: "refused",
    reason: "schedule_missing",
  });
});

test("a trigger happens only for the same failed run on a fresh read", async () => {
  const input = { scheduleId: "daily", failedRunId: "run-0" };
  const due = server({});
  expect(await triggerRerun(due, [DAILY], input, at(60))).toEqual({
    started: true,
  });
  expect(due.trigger).toHaveBeenCalledExactlyOnceWith("daily");

  // The earlier trigger's reply was lost, but its run is on the record.
  for (const fake of [
    server({ recentActions: [ran(0), ran(59)] }, { status: "RUNNING" }),
    server(
      { recentActions: [ran(0), ran(40)] },
      { status: "FAILED", closedAt: at(41).toISOString() },
    ),
    server({ paused: true }),
  ]) {
    expect(await triggerRerun(fake, [DAILY], input, at(120))).toEqual({
      started: false,
    });
    expect(fake.trigger).not.toHaveBeenCalled();
  }
});

test("a schedule that has not opted in is never triggered", async () => {
  const fake = server({});
  expect(
    await triggerRerun(
      fake,
      [],
      { scheduleId: "daily", failedRunId: "run-0" },
      at(60),
    ),
  ).toEqual({ started: false });
  expect(fake.describeSchedule).not.toHaveBeenCalled();
});
