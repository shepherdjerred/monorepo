import { describe, expect, it } from "vitest";
import { dayOf } from "#src/lib/competitions/when.ts";

const NOW = Date.parse("2027-01-02T12:00:00Z");

describe("dayOf", () => {
  it("leaves the year off a date this year or near in another one", () => {
    expect(dayOf("2027-11-05T12:00:00Z", "UTC", NOW)).toBe("November 5");
    expect(dayOf("2026-12-20T12:00:00Z", "UTC", NOW)).toBe("December 20");
  });

  it("says the year of a far date in another one", () => {
    expect(dayOf("2026-03-01T12:00:00Z", "UTC", NOW)).toBe("March 1, 2026");
  });

  it("reads the day and year in the given time zone", () => {
    expect(dayOf("2026-01-01T02:00:00Z", "America/Los_Angeles", NOW)).toBe(
      "December 31, 2025",
    );
  });
});
