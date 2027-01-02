import { describe, expect, test } from "vitest";
import {
  EMPTY_STATE,
  type FormState,
} from "#src/lib/competitions/competition-form-defaults.ts";
import {
  competitionResetNotice,
  changedScoring,
} from "#src/lib/competitions/competition-form-state.ts";

const SAVED: FormState = {
  ...EMPTY_STATE,
  analysisTimezone: "America/Los_Angeles",
  dates: {
    mode: "FIXED_DATES",
    startDate: "2027-01-01",
    endDate: "2027-01-31",
    seasonId: "",
  },
};

const UNCHANGED = { dates: false, criteria: false, gameVariant: false };

describe("changedScoring", () => {
  test("a rename resends nothing", () => {
    expect(changedScoring(SAVED, { ...SAVED, title: "New name" })).toEqual(
      UNCHANGED,
    );
  });

  test("moving a day or the timezone resends the dates", () => {
    const later = { ...SAVED.dates, endDate: "2027-02-01" };
    expect(changedScoring(SAVED, { ...SAVED, dates: later }).dates).toBe(true);
    expect(
      changedScoring(SAVED, { ...SAVED, analysisTimezone: "UTC" }).dates,
    ).toBe(true);
  });

  test("a new scoring rule resends only the rule", () => {
    const edited = {
      ...SAVED,
      criteria: {
        ...SAVED.criteria,
        criteriaType: "MOST_WINS_PLAYER" as const,
      },
    };
    expect(changedScoring(SAVED, edited)).toEqual({
      ...UNCHANGED,
      criteria: true,
    });
  });
});

test("says when a rank reset falls inside a rank competition", () => {
  const dates = {
    mode: "FIXED_DATES" as const,
    startDate: "2026-12-20",
    endDate: "2027-01-31",
    seasonId: "",
  };
  const notice = (
    criteriaType: Parameters<typeof competitionResetNotice>[0]["criteriaType"],
    endDate = dates.endDate,
  ) =>
    competitionResetNotice({
      criteriaType,
      dates: { ...dates, endDate },
      timezone: "America/Los_Angeles",
    });
  expect(notice("MOST_RANK_CLIMB")).toBe(
    "Ranks reset around January 6. This climb ends then.",
  );
  expect(notice("HIGHEST_RANK")).toBe(
    "Riot resets ranks on January 6. Ranks from before then still count.",
  );
  expect(notice("MOST_RANK_CLIMB", "2027-01-03")).toBeNull();
  expect(notice("MOST_RANK_CLIMB", "")).toBeNull();
  expect(notice("MOST_GAMES_PLAYED")).toBeNull();
});
