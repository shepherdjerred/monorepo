import { afterEach, expect, test, vi } from "vitest";
import { formatCalendarDayLabel, shiftIsoDay, todayIsoDay } from "./time.ts";

afterEach(() => {
  vi.useRealTimers();
});

test("days are UTC days, whatever the reader's time zone", () => {
  vi.useFakeTimers({ now: new Date("2026-03-01T23:30:00-08:00") });
  expect(todayIsoDay()).toBe("2026-03-02");
  expect(formatCalendarDayLabel("2026-03-02")).toBe(
    "Today — Monday, Mar 2, 2026",
  );
  expect(formatCalendarDayLabel("2026-03-01")).toBe(
    "Yesterday — Sunday, Mar 1, 2026",
  );
  expect(formatCalendarDayLabel("2026-02-28")).toBe("Saturday, Feb 28, 2026");
});

test("shifting a day crosses months and leap days", () => {
  expect(shiftIsoDay("2028-03-01", -1)).toBe("2028-02-29");
  expect(shiftIsoDay("2026-12-31", 1)).toBe("2027-01-01");
});
