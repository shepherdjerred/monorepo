import { ScheduleOverlapPolicy } from "@temporalio/client";
import { describe, expect, test } from "vitest";
import { SCOUT_SCHEDULES } from "./scout-schedule-definitions.ts";
import { buildScheduleState } from "./schedule-state.ts";

const retiredNotes = [
  "Paused until the matching Scout Temporal feature family is enabled and legacy work is drained",
  "Paused until the matching Scout Temporal feature family is enabled",
] as const;

describe("declared beta Scout schedule activation", () => {
  for (const schedule of SCOUT_SCHEDULES.filter(
    (candidate) =>
      candidate.namespace === "beta" &&
      candidate.initialPauseNote === undefined,
  )) {
    test(`${schedule.id} activates only recognized migration pauses`, () => {
      expect(buildScheduleState(schedule, {})).toEqual({ paused: false });
      for (const note of retiredNotes) {
        const active = buildScheduleState(schedule, {}, { paused: true, note });
        expect(active).toEqual({ paused: false });
        expect(buildScheduleState(schedule, {}, active)).toEqual(active);
      }
      for (const previous of [
        { paused: true },
        { paused: true, note: "operator pause" },
        { paused: true, note: `${retiredNotes[0]} (operator hold)` },
        {
          paused: true,
          note: "Paused automatically until required Glitter corpus credentials are configured: TOKEN",
        },
      ]) {
        expect(buildScheduleState(schedule, {}, previous)).toEqual(previous);
      }
      expect(
        buildScheduleState(
          { ...schedule, requiredEnvironment: ["TOKEN"] },
          {},
          { paused: true, note: retiredNotes[0] },
        ).paused,
      ).toBe(true);
    });
  }

  test("production and unrelated declarations preserve migration pauses", () => {
    for (const schedule of [
      {},
      ...SCOUT_SCHEDULES.filter((candidate) => candidate.namespace === "prod"),
    ]) {
      for (const note of retiredNotes) {
        const previous = { paused: true, note };
        expect(buildScheduleState(schedule, {}, previous)).toEqual(previous);
      }
    }
  });
  const initialProdPauses = {
    "scout-prod-clash-snapshot": retiredNotes[0],
    "support-github-replies":
      "Awaiting the dedicated GitHub reply worker and scoped credentials",
    "support-content-moderation":
      "Awaiting Support moderation safety acceptance and credential bindings",
  };

  test.each(Object.entries(initialProdPauses))(
    "%s registers paused and stays paused on reconciliation",
    (id, note) => {
      const schedule = SCOUT_SCHEDULES.find(
        (candidate) => candidate.namespace === "prod" && candidate.id === id,
      );
      if (schedule === undefined)
        throw new Error(`Missing prod schedule ${id}`);
      expect(schedule.initialPauseNote).toBe(note);
      const paused = { paused: true, note };
      expect(buildScheduleState(schedule, {})).toEqual(paused);
      expect(buildScheduleState(schedule, {}, paused)).toEqual(paused);
    },
  );

  test("all other Scout prod schedules register active", () => {
    for (const schedule of SCOUT_SCHEDULES.filter(
      (candidate) =>
        candidate.namespace === "prod" &&
        !Object.hasOwn(initialProdPauses, candidate.id),
    )) {
      expect(schedule.initialPauseNote).toBeUndefined();
      expect(buildScheduleState(schedule, {})).toEqual({ paused: false });
    }
  });
});

function crawl(stage: "beta" | "prod") {
  const schedule = SCOUT_SCHEDULES.find(
    (candidate) => candidate.id === `scout-${stage}-participant-crawl`,
  );
  if (schedule === undefined) throw new Error(`no ${stage} crawl schedule`);
  return schedule;
}

const CRAWL_RETIRED_PAUSE_NOTE =
  "Paused until the Scout beta worker bundle exports scoutParticipantCrawlWorkflow and the crawl is enabled";

describe("participant crawl schedule activation", () => {
  test.each(["beta", "prod"] as const)(
    "registers active and clears legacy crawl pause on %s",
    (stage) => {
      const schedule = crawl(stage);
      expect(schedule.initialPauseNote).toBeUndefined();
      expect(buildScheduleState(schedule, {})).toEqual({ paused: false });
      expect(
        buildScheduleState(
          schedule,
          {},
          {
            paused: true,
            note: CRAWL_RETIRED_PAUSE_NOTE,
          },
        ),
      ).toEqual({
        paused: false,
      });
    },
  );

  test("production keeps an operator pause and any other note", () => {
    const schedule = crawl("prod");
    for (const previous of [
      { paused: true },
      { paused: true, note: "operator pause" },
      { paused: true, note: retiredNotes[0] },
    ]) {
      expect(buildScheduleState(schedule, {}, previous)).toEqual(previous);
    }
  });

  test("another production schedule keeps the crawl's legacy pause note", () => {
    const legacy = { paused: true, note: CRAWL_RETIRED_PAUSE_NOTE };
    const other = SCOUT_SCHEDULES.find(
      (candidate) => candidate.id === "scout-prod-postmatch-discovery",
    );
    if (other === undefined) throw new Error("no postmatch schedule");
    expect(buildScheduleState(other, {}, legacy)).toEqual(legacy);
  });
});

test("Scout tip refresh registers active with the approved $20 patch cap", () => {
  const schedule = SCOUT_SCHEDULES.find(
    (candidate) => candidate.id === "scout-tip-weekly-refresh",
  );
  if (schedule === undefined) throw new Error("Missing Scout tip schedule");
  expect(schedule).toMatchObject({
    namespace: "prod",
    workflowType: "runScoutTipRefresh",
    overlap: ScheduleOverlapPolicy.SKIP,
    args: [
      {
        model: "claude-sonnet-5-5",
        maxCostUsd: 20,
        afterDataDragonVersion: "16.23.1",
      },
    ],
  });
  expect(schedule.initialPauseNote).toBeUndefined();
  const active = buildScheduleState(schedule, {});
  expect(active).toEqual({ paused: false });
  expect(buildScheduleState(schedule, {}, active)).toEqual(active);
  const operatorHold = { paused: true, note: "Paused by operator" };
  expect(buildScheduleState(schedule, {}, operatorHold)).toEqual(operatorHold);
});
