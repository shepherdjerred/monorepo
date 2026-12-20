import { describe, expect, it } from "vitest";
import { buildRetentionQuery } from "./prisma-analytics.ts";

describe("buildRetentionQuery SQL parameter binding", () => {
  it.each([false, true])(
    "binds the exact placeholder count when excludeIncompleteFollowingPeriod=%s",
    (excludeIncompleteFollowingPeriod) => {
      const { sql, values } = buildRetentionQuery(
        {
          days: 30,
          stage: "prod",
          cohortEvent: "$pageview",
          returnEvent: null,
          period: "day",
          periods: 8,
          timezone: "UTC",
          firstSeenOnly: false,
          excludeIncompleteFollowingPeriod,
          filters: [],
        },
        new Date("2026-12-20T07:42:47.000Z"),
      );
      const placeholders = new Set(
        [...sql.matchAll(/\$(\d+)/gu)].map((match) => Number(match[1])),
      );
      expect(placeholders.size).toBe(values.length);
      for (let index = 1; index <= values.length; index += 1) {
        expect(placeholders.has(index)).toBe(true);
      }
    },
  );
});
