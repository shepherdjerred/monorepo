import { ChampionIdSchema } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import { lockedSummary } from "#src/lib/competitions/locked-summary.ts";

const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const BASE = {
  seasonId: null,
  startDate: "2027-01-01T12:00:00.000Z",
  endDate: "2027-01-31T12:00:00.000Z",
  analysisTimezone: "UTC",
  criteria: {
    type: "HIGHEST_RANK" as const,
    queues: ["solo" as const, "flex" as const],
    aggregation: "MAX" as const,
  },
  gameVariant: "MODERN" as const,
  visibility: "OPEN" as const,
};

describe("lockedSummary", () => {
  test("says dates, rule, queues and who may join", () => {
    expect(lockedSummary(BASE, NOW)).toBe(
      "January 1 to January 31 · Highest rank · Ranked Solo/Duo and Ranked Flex · Open to everyone",
    );
  });

  test("names the champion", () => {
    const criteria = {
      type: "MOST_WINS_CHAMPION" as const,
      championId: ChampionIdSchema.parse(103),
      queues: ["solo" as const],
    };
    expect(lockedSummary({ ...BASE, criteria }, NOW)).toContain(
      "Most wins on Ahri",
    );
  });
});
