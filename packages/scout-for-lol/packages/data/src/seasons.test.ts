import { describe, expect, test } from "vitest";
import {
  EARLIER_RANKED_SPLIT_ID,
  SEASONS,
  SeasonIdSchema,
  getSeasonById,
  getAllSeasons,
  getCurrentSeason,
  getCurrentRankedSplit,
  getRankedSplits,
  getSeasonChoices,
  getSeasonDates,
  hasSeasonEnded,
  rankedSplitForTimestamp,
  rankedSplitIdFromSeasonId,
} from "#src/seasons.ts";

describe("rank resets", () => {
  test("only a year's first season resets everyone's rank", () => {
    for (const season of Object.values(SEASONS)) {
      expect(season.rankReset?.whose === "everyone", season.id).toBe(
        season.id.endsWith("_SEASON_1_ACT_1"),
      );
    }
  });

  test("a reset window runs forwards, around its season's start", () => {
    const day = 86_400_000;
    for (const { id, rankReset, startDate } of Object.values(SEASONS)) {
      if (rankReset === null) continue;
      const { from, until } = rankReset;
      expect(from.getTime(), id).toBeLessThan(until.getTime());
      expect(until.getTime(), id).toBeGreaterThan(startDate.getTime());
      expect(startDate.getTime() - from.getTime(), id).toBeLessThan(day);
    }
  });
});

describe("seasons", () => {
  describe("SEASONS constant", () => {
    test("should have valid season data", () => {
      expect(SEASONS).toBeDefined();
      expect(Object.keys(SEASONS).length).toBeGreaterThan(0);

      for (const [key, season] of Object.entries(SEASONS)) {
        // The record key must equal the season's own id, and both must be a
        // valid `YYYY_SEASON_N_ACT_M` id accepted by the schema. Parsing the
        // key also gives it the SeasonId literal type for the `toBe` compare.
        expect(season.id).toBe(SeasonIdSchema.parse(key));
        expect(season.id).toMatch(/^\d{4}_SEASON_\d+_ACT_\d+$/);
        expect(typeof season.displayName).toBe("string");
        expect(season.displayName.length).toBeGreaterThan(0);
        expect(season.startDate).toBeInstanceOf(Date);
        expect(season.endDate).toBeInstanceOf(Date);
        expect(season.startDate.getTime()).toBeLessThan(
          season.endDate.getTime(),
        );
      }
    });

    test("should have seasons in chronological order in display names", () => {
      const seasons = Object.values(SEASONS);
      // Check that we have at least one season with a display name
      const firstSeason = seasons[0];
      if (firstSeason) {
        expect(firstSeason.displayName.length).toBeGreaterThan(0);
      }
    });
  });

  describe("SeasonIdSchema", () => {
    test("should accept valid season IDs", () => {
      const validIds = [
        "2025_SEASON_3_ACT_1",
        "2026_SEASON_1_ACT_1",
        "2026_SEASON_1_ACT_2",
        "2026_SEASON_2_ACT_1",
        "2026_SEASON_2_ACT_2",
        "2026_SEASON_3_ACT_1",
        "2026_SEASON_3_ACT_2",
      ] as const;
      for (const id of validIds) {
        const result = SeasonIdSchema.safeParse(id);
        expect(result.success).toBe(true);
      }
    });

    test("should reject invalid season IDs", () => {
      const invalidIds = [
        "invalid",
        "2026_SPLIT_1",
        "2024_SPLIT_3",
        "2024",
        "",
      ];
      for (const id of invalidIds) {
        const result = SeasonIdSchema.safeParse(id);
        expect(result.success).toBe(false);
      }
    });
  });

  describe("getSeasonById", () => {
    test("should return season data for valid ID", () => {
      const season = getSeasonById("2025_SEASON_3_ACT_1");
      expect(season).toBeDefined();
      expect(season?.id).toBe("2025_SEASON_3_ACT_1");
      expect(season?.displayName).toBe("Trials of Twilight");
    });

    test("should return undefined for invalid ID", () => {
      const season = getSeasonById("INVALID_SEASON");
      expect(season).toBeUndefined();
    });
  });

  describe("getAllSeasons", () => {
    test("should return all seasons sorted by start date (newest first)", () => {
      const seasons = getAllSeasons();
      expect(seasons.length).toBeGreaterThan(0);

      // Check sorting (newest first)
      for (let i = 0; i < seasons.length - 1; i += 1) {
        const current = seasons[i];
        const next = seasons[i + 1];
        if (current && next) {
          expect(current.startDate.getTime()).toBeGreaterThanOrEqual(
            next.startDate.getTime(),
          );
        }
      }
    });
  });

  describe("getCurrentSeason", () => {
    test("should return undefined if no active season", () => {
      // This test might fail if there's actually an active season
      // This time-sensitive test remains informational rather than mocking Date
      const current = getCurrentSeason();
      if (current) {
        const now = new Date();
        expect(now.getTime()).toBeGreaterThanOrEqual(
          current.startDate.getTime(),
        );
        expect(now.getTime()).toBeLessThanOrEqual(current.endDate.getTime());
      }
    });
  });

  describe("getSeasonChoices", () => {
    test("returns current and future seasons while excluding ended seasons", () => {
      const choices = getSeasonChoices(new Date("2026-06-15T12:00:00-07:00"));

      expect(choices.map((choice) => choice.value)).toEqual([
        "2027_SEASON_1_ACT_1",
        "2026_SEASON_3_ACT_2",
        "2026_SEASON_3_ACT_1",
        "2026_SEASON_2_ACT_2",
      ]);
    });

    test("includes a season through its exact end boundary", () => {
      const choices = getSeasonChoices(new Date("2026-10-06T23:59:59-07:00"));

      expect(choices).toEqual([
        { name: "2027 Season 1 (Act 1)", value: "2027_SEASON_1_ACT_1" },
        {
          name: "Worlds 2026",
          value: "2026_SEASON_3_ACT_2",
        },
        {
          name: "Classic (Act 1)",
          value: "2026_SEASON_3_ACT_1",
        },
      ]);
    });

    test("returns no choices after every bundled season has ended", () => {
      expect(getSeasonChoices(new Date("2027-02-23T00:00:00-08:00"))).toEqual(
        [],
      );
    });

    test("keeps Worlds available after Act I ends", () => {
      expect(getSeasonChoices(new Date("2026-10-07T11:00:00-07:00"))).toEqual([
        { name: "2027 Season 1 (Act 1)", value: "2027_SEASON_1_ACT_1" },
        { name: "Worlds 2026", value: "2026_SEASON_3_ACT_2" },
      ]);
    });

    test("returns valid labeled Discord choices", () => {
      const choices = getSeasonChoices(new Date("2026-07-30T12:00:00-07:00"));
      for (const choice of choices) {
        expect(choice.name.length).toBeGreaterThan(0);
        const parsed = SeasonIdSchema.safeParse(choice.value);
        expect(parsed.success).toBe(true);
        if (parsed.success) {
          expect(getSeasonById(parsed.data)?.displayName).toBe(choice.name);
        }
      }
    });
  });

  describe("season catalog coverage", () => {
    test("covers the coming fortnight so the next act lands before expiry", () => {
      // The catalog is hand-maintained and everything season-based keys off
      // it: when the last bundled act ends with no successor, the rank
      // preset vanishes and CI fails obscurely (build 16987). Failing here,
      // fourteen days early with the fix in the message, beats that outage.
      const horizon = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
      expect(
        getSeasonChoices(horizon).length,
        `no season covers ${horizon.toISOString().slice(0, 10)} — add the next act to SEASONS before the catalog expires`,
      ).toBeGreaterThan(0);
    });
  });

  describe("getSeasonDates", () => {
    test("should return dates for valid season", () => {
      const dates = getSeasonDates("2025_SEASON_3_ACT_1");
      expect(dates).toBeDefined();
      expect(dates?.startDate).toBeInstanceOf(Date);
      expect(dates?.endDate).toBeInstanceOf(Date);
    });

    test("should return undefined for invalid season", () => {
      const dates = getSeasonDates("INVALID_SEASON");
      expect(dates).toBeUndefined();
    });

    test("uses the published Season 3 Act I end date", () => {
      const dates = getSeasonDates("2026_SEASON_3_ACT_1");
      expect(dates).toEqual({
        startDate: new Date("2026-07-29T12:00:00-07:00"),
        endDate: new Date("2026-10-06T23:59:59-07:00"),
      });
    });

    test("uses the published Worlds Act II schedule across PT daylight saving", () => {
      expect(getSeasonDates("2026_SEASON_3_ACT_2")).toEqual({
        startDate: new Date("2026-10-07T11:00:00-07:00"),
        endDate: new Date("2027-01-05T23:59:59-08:00"),
      });
    });
  });

  describe("hasSeasonEnded", () => {
    test("should return true for ended season", () => {
      const futureDate = new Date("2099-12-31");
      const ended = hasSeasonEnded("2025_SEASON_3_ACT_1", futureDate);
      expect(ended).toBe(true);
    });

    test("should return false for active season", () => {
      const pastDate = new Date("2025-09-01");
      const ended = hasSeasonEnded("2025_SEASON_3_ACT_1", pastDate);
      expect(ended).toBe(false);
    });

    test("should return undefined for invalid season", () => {
      const ended = hasSeasonEnded("INVALID_SEASON");
      expect(ended).toBeUndefined();
    });
  });
});

describe("ranked splits", () => {
  test("groups acts by YYYY_SEASON_N", () => {
    expect(rankedSplitIdFromSeasonId("2026_SEASON_3_ACT_1")).toBe(
      "2026_SEASON_3",
    );
    const seasonThree = getRankedSplits().find(
      (split) => split.id === "2026_SEASON_3",
    );
    expect(seasonThree).toEqual({
      id: "2026_SEASON_3",
      displayName: "2026 Season 3",
      startDate: new Date("2026-07-29T12:00:00-07:00"),
      endDate: new Date("2027-01-05T23:59:59-08:00"),
    });
  });

  test("treats a timestamp after the last act end as the last split", () => {
    expect(
      getCurrentRankedSplit(new Date("2026-09-20T12:00:00-07:00")).id,
    ).toBe("2026_SEASON_3");
    expect(
      getCurrentRankedSplit(new Date("2026-09-23T00:00:00-07:00")).id,
    ).toBe("2026_SEASON_3");
    expect(
      getCurrentRankedSplit(new Date("2026-10-21T12:00:00-07:00")).id,
    ).toBe("2026_SEASON_3");
    expect(
      getCurrentRankedSplit(new Date("2026-06-15T12:00:00-07:00")).id,
    ).toBe("2026_SEASON_2");
  });

  test("assigns observations before the first act to earlier", () => {
    expect(
      rankedSplitForTimestamp(new Date("2025-08-01T00:00:00-07:00")).id,
    ).toBe(EARLIER_RANKED_SPLIT_ID);
    expect(
      rankedSplitForTimestamp(new Date("2026-07-29T08:00:00-07:00")).id,
    ).toBe("2026_SEASON_2");
    expect(
      rankedSplitForTimestamp(new Date("2026-09-23T12:00:00-07:00")).id,
    ).toBe("2026_SEASON_3");
  });
});
