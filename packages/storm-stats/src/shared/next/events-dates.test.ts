import { describe, expect, test } from "vitest";
import {
  addDays,
  currentOrNextOccurrence,
  daysBetween,
  inTime,
  runDates,
  startsIn,
} from "./events-dates.ts";

const vigil = { firstDay: "12-24", lastDay: "01-01" };
const gale = { firstDay: "03-14", lastDay: "03-20" };

describe("event dates", () => {
  test.each([
    ["2026-12-23", 2026],
    ["2026-12-24", 2026],
    ["2026-12-31", 2026],
    ["2027-01-01", 2026],
    ["2027-01-02", 2027],
  ])("on %s the New Year event is the %d run", (today, year) => {
    expect(currentOrNextOccurrence(vigil, today)).toEqual({
      year,
      firstDate: `${String(year)}-12-24`,
      lastDate: `${String(year + 1)}-01-01`,
    });
  });

  test.each([
    ["2027-03-13", 2027],
    ["2027-03-14", 2027],
    ["2027-03-20", 2027],
    ["2027-03-21", 2028],
  ])("on %s an event inside one year is the %d run", (today, year) => {
    expect(currentOrNextOccurrence(gale, today).year).toBe(year);
  });

  test("counts the leap day", () => {
    expect(daysBetween("2027-02-28", "2027-03-14")).toBe(14);
    expect(daysBetween("2028-02-28", "2028-03-14")).toBe(15);
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  test.each([
    ["2026-12-24", "2027-01-01", "December 24, 2026 to January 1, 2027"],
    ["2027-01-15", "2027-01-21", "January 15 to 21, 2027"],
    ["2027-03-28", "2027-04-03", "March 28 to April 3, 2027"],
    ["2028-02-29", "2028-02-29", "February 29, 2028"],
  ])("writes the run from %s to %s", (first, last, text) => {
    expect(runDates(first, last)).toBe(text);
  });

  test("says one day in the singular", () => {
    expect(startsIn(1)).toBe("starts in 1 day");
    expect(startsIn(16)).toBe("starts in 16 days");
    expect(inTime(1)).toBe("in 1 day");
    expect(inTime(42)).toBe("in 6 weeks");
    expect(inTime(74)).toBe("in 2 months");
  });
});
