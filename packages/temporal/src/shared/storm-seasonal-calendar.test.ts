import { describe, expect, it } from "vitest";
import {
  StormSeasonalCalendar,
  dueAnnouncements,
  stormSeasonalDate,
} from "./storm-seasonal-calendar.ts";

const winterVigil = {
  id: "winter_vigil",
  title: "Winter Vigil",
  theme: "winter",
  firstDay: "12-24",
  lastDay: "01-01",
  completionHunt: "",
  completionGoal: "",
  completionContribution: 0,
  copy: {
    tagline: "Open an advent door each day.",
    motd: "The Winter Vigil is here!",
    tab: "Winter Vigil",
    joinBanner: "Light the Vigil with us.",
    broadcast: {
      reminder: "<aqua>The Winter Vigil begins in three days.</aqua>",
      start: "<aqua>The Winter Vigil has begun!</aqua>",
      lastDay: "<aqua>Last day of the Winter Vigil!</aqua>",
    },
    discord: {
      reminder: "The Winter Vigil begins in three days.",
      start: "The Winter Vigil has begun!",
      lastDay: "Last day of the Winter Vigil!",
    },
    forum: { title: "Winter Vigil", body: "Light the Vigil with us." },
  },
  activities: [{ type: "doors", id: "advent", name: "Advent Doors" }],
};
const content = {
  mainWorld: "world",
  timeZone: "America/Los_Angeles",
  events: [winterVigil],
};
const calendar = StormSeasonalCalendar.parse(content);

describe("annual seasonal announcements", () => {
  it.each([
    ["2026-12-21", "reminder", 2026],
    ["2026-12-24", "start", 2026],
    ["2027-01-01", "lastDay", 2026],
  ])("plans %s as %s for occurrence %d", (date, kind, year) => {
    expect(dueAnnouncements(calendar, date)).toEqual([
      expect.objectContaining({
        eventId: winterVigil.id,
        kind,
        year,
        forum: kind === "start" ? winterVigil.copy.forum : null,
      }),
    ]);
  });

  it("uses the next occurrence year for a December reminder for January", () => {
    const january = StormSeasonalCalendar.parse({
      ...content,
      events: [
        {
          ...winterVigil,
          id: "deep_freeze",
          firstDay: "01-02",
          lastDay: "01-07",
        },
      ],
    });
    expect(dueAnnouncements(january, "2026-12-30")).toEqual([
      expect.objectContaining({
        eventId: "deep_freeze",
        year: 2027,
        kind: "reminder",
      }),
    ]);
  });

  it.each(["2026-12-20", "2026-12-23", "2026-12-31", "2027-01-02"])(
    "has no publication due on %s",
    (day) => {
      expect(dueAnnouncements(calendar, day)).toEqual([]);
    },
  );

  it("plans both notices when an event starts and ends on the same day", () => {
    const singleDay = StormSeasonalCalendar.parse({
      ...content,
      events: [{ ...winterVigil, lastDay: winterVigil.firstDay }],
    });
    expect(
      dueAnnouncements(singleDay, "2026-12-24").map(({ kind }) => kind),
    ).toEqual(["start", "lastDay"]);
  });

  it("calculates the date in Pacific time before midnight UTC rollover", () => {
    expect(stormSeasonalDate(new Date("2026-12-24T07:59:59.000Z"))).toBe(
      "2026-12-23",
    );
    expect(stormSeasonalDate(new Date("2026-12-24T08:00:00.000Z"))).toBe(
      "2026-12-24",
    );
  });

  it("rejects inclusive overlaps across New Year", () => {
    expect(() =>
      StormSeasonalCalendar.parse({
        ...content,
        events: [
          winterVigil,
          {
            ...winterVigil,
            id: "deep_freeze",
            firstDay: "01-01",
            lastDay: "01-07",
          },
        ],
      }),
    ).toThrow("deep_freeze duplicates or overlaps winter_vigil");
  });

  it.each(["2-04", "02-29", "04-31"])(
    "rejects unusable annual date %s",
    (firstDay) => {
      expect(() =>
        StormSeasonalCalendar.parse({
          ...content,
          events: [{ ...winterVigil, firstDay }],
        }),
      ).toThrow();
    },
  );
});
