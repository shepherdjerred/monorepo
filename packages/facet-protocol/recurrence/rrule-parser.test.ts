import { describe, expect, test } from "vitest";
import { parseCompactDate, parseRRule } from "./rrule-parser.ts";
import { localClock, resolveClock } from "./wall-clock.ts";

describe("parseCompactDate", () => {
  test("parses compact UTC date-time with or without Z suffix", () => {
    expect(parseCompactDate("20260519T153045Z", false)?.toISOString()).toBe(
      "2026-05-19T15:30:45.000Z",
    );
    expect(parseCompactDate("20260519t080509", true)?.toISOString()).toBe(
      "2026-05-19T08:05:09.000Z",
    );
  });

  test("parses date-only values at start or end of UTC day", () => {
    expect(parseCompactDate("2026-05-19", false)?.toISOString()).toBe(
      "2026-05-19T00:00:00.000Z",
    );
    expect(parseCompactDate("20260519", true)?.toISOString()).toBe(
      "2026-05-19T23:59:59.999Z",
    );
  });

  test("falls back to Date parsing for ISO strings and returns undefined for invalid input", () => {
    expect(
      parseCompactDate("2026-05-19T10:00:00+02:00", false)?.toISOString(),
    ).toBe("2026-05-19T08:00:00.000Z");
    expect(parseCompactDate("not-a-date", false)).toBeUndefined();
    expect(parseCompactDate("x20260519", false)).toBeUndefined();
    expect(parseCompactDate("x20260519T153000Z", false)).toBeUndefined();
  });
});

describe("parseRRule", () => {
  test("parses frequencies, intervals, counts, until, and ignores unknown keys", () => {
    expect(parseRRule("FREQ=daily;INTERVAL=3;COUNT=5;WKST=MO")).toEqual({
      freq: "DAILY",
      interval: 3,
      byDay: [],
      byMonthDay: [],
      until: undefined,
      count: 5,
      dtstart: undefined,
    });
    expect(parseRRule("FREQ=WEEKLY;INTERVAL=0;COUNT=abc")).toEqual({
      freq: "WEEKLY",
      interval: 1,
      byDay: [],
      byMonthDay: [],
      until: undefined,
      count: undefined,
      dtstart: undefined,
    });
    expect(parseRRule("FREQ=YEARLY;INTERVAL=-2")).toEqual({
      freq: "YEARLY",
      interval: 1,
      byDay: [],
      byMonthDay: [],
      until: undefined,
      count: undefined,
      dtstart: undefined,
    });
    expect(parseRRule("FREQ=HOURLY")).toBeNull();
    expect(parseRRule("INTERVAL=2")).toBeNull();
  });

  test("parses BYDAY with ordinals, trims whitespace, and ignores invalid entries", () => {
    const parsed = parseRRule(
      "FREQ=MONTHLY;BYDAY= mo , +2TU , -1FR , 0SU , XX , abcMO , 3WE ",
    );
    expect(parsed?.byDay).toEqual([
      { weekday: 1 },
      { weekday: 2, ordinal: 2 },
      { weekday: 5, ordinal: -1 },
      { weekday: 0 },
      { weekday: 3, ordinal: 3 },
    ]);
  });

  test("parses BYMONTHDAY enforcing [-31, 31] excluding 0", () => {
    const parsed = parseRRule(
      "FREQ=MONTHLY;BYMONTHDAY= -32 , -31 , -1 , 0 , 1 , 31 , 32 , nope ",
    );
    expect(parsed?.byMonthDay).toEqual([-31, -1, 1, 31]);
  });

  test("parses RRULE prefix, DTSTART, VALUE=DATE, UNTIL, and multiline separators", () => {
    const withDtstart = parseRRule(
      "DTSTART:20260519T090000Z\r\n; ;RRULE:FREQ=DAILY;UNTIL=20260531",
    );
    expect(withDtstart?.dtstart?.toISOString()).toBe(
      "2026-05-19T09:00:00.000Z",
    );
    expect(withDtstart?.until?.toISOString()).toBe("2026-05-31T23:59:59.999Z");

    const withValueDate = parseRRule(
      "VALUE=DATE:20260519\nRRULE:FREQ=WEEKLY;BYDAY=SA",
    );
    expect(withValueDate?.dtstart?.toISOString()).toBe(
      "2026-05-19T00:00:00.000Z",
    );
    expect(withValueDate?.byDay).toEqual([{ weekday: 6 }]);

    const nonDateParam = parseRRule("X-PARAM=FOO:BAR;FREQ=DAILY");
    expect(nonDateParam?.dtstart).toBeUndefined();
    expect(nonDateParam?.freq).toBe("DAILY");
  });
});

describe("wall-clock", () => {
  test("converts instants to local wall clock and resolves back with formatter caching", () => {
    const instant = new Date("2026-07-01T16:30:00.000Z");
    const first = localClock(instant, "America/New_York");
    const second = localClock(instant, "America/New_York");
    expect(first.toISOString()).toBe("2026-07-01T12:30:00.000Z");
    expect(second.toISOString()).toBe("2026-07-01T12:30:00.000Z");
    expect(resolveClock(first, "America/New_York").toISOString()).toBe(
      instant.toISOString(),
    );
  });
});
