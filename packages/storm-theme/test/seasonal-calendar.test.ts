import { describe, expect, it } from "vitest";
import {
  calendarDays,
  calendarMonthEvents,
  calendarMonthKey,
  formatSeasonalDates,
  pacificCalendarDay,
  readCalendarMonth,
  shiftCalendarMonth,
  type SeasonalEvent,
} from "#src/seasonal-calendar.ts";

const winter: SeasonalEvent = {
  id: "winter_vigil",
  title: "Winter Vigil",
  theme: "winter",
  firstDay: "12-24",
  lastDay: "01-01",
  tagline: "Help light the Vigil.",
  activities: ["Advent doors"],
};

describe("seasonal month calendar", () => {
  it("uses the Pacific calendar day at midnight in winter and summer", () => {
    expect(pacificCalendarDay(new Date("2026-12-24T07:59:59Z"))).toBe(
      "2026-12-23",
    );
    expect(pacificCalendarDay(new Date("2026-12-24T08:00:00Z"))).toBe(
      "2026-12-24",
    );
    expect(pacificCalendarDay(new Date("2026-07-01T06:59:59Z"))).toBe(
      "2026-06-30",
    );
    expect(pacificCalendarDay(new Date("2026-07-01T07:00:00Z"))).toBe(
      "2026-07-01",
    );
  });

  it("validates shareable months and navigates across New Year", () => {
    expect(readCalendarMonth("2026-13")).toBeUndefined();
    expect(readCalendarMonth("2026-1")).toBeUndefined();
    expect(readCalendarMonth(null)).toBeUndefined();
    const december = { year: 2026, month: 12 };
    const january = shiftCalendarMonth(december, 1);
    expect(calendarMonthKey(january)).toBe("2027-01");
    expect(shiftCalendarMonth(january, -1)).toEqual(december);
  });

  it("renders whole Sunday-first weeks and the leap day", () => {
    const days = calendarDays({ year: 2028, month: 2 }, []);
    expect(days).toHaveLength(35);
    expect(days.at(0)).toMatchObject({ date: "2028-01-30", inMonth: false });
    expect(days.filter((day) => day.inMonth)).toHaveLength(29);
    expect(days.find((day) => day.date === "2028-02-29")).toMatchObject({
      inMonth: true,
    });
  });

  it("includes both endpoints of an event that spans two months and years", () => {
    const december = { year: 2026, month: 12 };
    const january = { year: 2027, month: 1 };
    const eventDates = (month: typeof december) =>
      calendarDays(month, [winter])
        .filter((day) => day.event !== undefined)
        .map((day) => day.date);
    expect(eventDates(december)).toEqual(
      Array.from({ length: 8 }, (_, index) => `2026-12-${String(index + 24)}`),
    );
    expect(eventDates(january)).toEqual(["2027-01-01"]);
    expect(calendarMonthEvents(january, [winter])).toEqual([winter]);
    expect(calendarMonthEvents({ year: 2027, month: 2 }, [winter])).toEqual([]);
    expect(formatSeasonalDates(winter)).toBe("December 24–January 1");
  });
});
