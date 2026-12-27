import { describe, expect, test } from "vitest";
import { cohortPath, returnWeek } from "./retention.ts";
import { sortItems } from "./sort.ts";
import { ExploreQuerySchema } from "@shepherdjerred/storm-stats/shared/explore.ts";
const cohort = {
  cohortWeek: "2026-02-23",
  newPlayers: 4,
  week1Retained: 0,
  week2Retained: 1,
  week4Retained: 0,
  week1Percent: 0,
  week2Percent: 25,
  week4Percent: 0,
};
describe("Pacific cohort display", () => {
  test("retains real zero, handles empty cohorts and crosses daylight savings", () => {
    expect(returnWeek(cohort, 1, "2026-03-01")).toMatchObject({
      status: "Pending",
      percent: null,
    });
    expect(returnWeek(cohort, 1, "2026-03-08")).toMatchObject({
      status: "Partial",
      end: "2026-03-08",
    });
    expect(returnWeek(cohort, 1, "2026-03-09")).toMatchObject({
      status: "Complete",
      percent: 0,
    });
    expect(returnWeek(cohort, 2, "2026-03-16").percent).toBe(25);
    expect(
      returnWeek({ ...cohort, newPlayers: 0 }, 4, "2026-04-30").percent,
    ).toBeNull();
  });
  test("unobserved cells sort after measured zero in either direction", () => {
    for (const direction of ["ascending", "descending"] as const) {
      const sorted = sortItems(
        [null, 0, 10],
        { column: "value", direction },
        { value: { kind: "number", getValue: (v) => v } },
      );
      expect(sorted.at(-1)).toBeNull();
    }
  });
  test("links to the full cohort and selected return window", () => {
    const query = cohortPath(cohort.cohortWeek, "2026-03-16", 2).split("?")[1];
    expect(
      ExploreQuerySchema.parse(Object.fromEntries(new URLSearchParams(query))),
    ).toMatchObject({
      from: "2026-02-23",
      to: "2026-03-01",
      horizon: "w2",
      result: "returned",
    });
  });
});
