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
  currency: "vigil_embers",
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
        discordImages: [],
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

  it("accepts optional shopGraceDays, commandAlias, and Discord images", () => {
    const images = [
      "https://ts-mc.net/media/winter-vigil/snowy-spawn.webp",
      "https://ts-mc.net/media/winter-vigil/vigil-lantern.webp",
    ];
    const enriched = StormSeasonalCalendar.parse({
      ...content,
      events: [
        {
          ...winterVigil,
          shopGraceDays: 2,
          commandAlias: "vigil",
          copy: {
            ...winterVigil.copy,
            discord: {
              ...winterVigil.copy.discord,
              images,
            },
          },
        },
      ],
    });
    expect(dueAnnouncements(enriched, "2026-12-24")).toEqual([
      expect.objectContaining({
        eventId: "winter_vigil",
        kind: "start",
        discordImages: images,
      }),
    ]);
    expect(
      StormSeasonalCalendar.parse({
        ...content,
        events: [{ ...winterVigil, shopGraceDays: 0, commandAlias: "" }],
      }).events[0]?.commandAlias,
    ).toBe("");
  });

  it("extracts BBCode [IMG] URLs from forum body for start Discord embeds when discord.images is omitted", () => {
    const withForumImages = StormSeasonalCalendar.parse({
      ...content,
      events: [
        {
          ...winterVigil,
          copy: {
            ...winterVigil.copy,
            forum: {
              title: "Winter Vigil",
              body: "Hello [IMG]https://docs.ts-mc.net/media/winter-vigil/a.png[/IMG] and [IMG]https://docs.ts-mc.net/media/winter-vigil/b.png[/IMG]",
            },
          },
        },
      ],
    });
    expect(dueAnnouncements(withForumImages, "2026-12-24")).toEqual([
      expect.objectContaining({
        kind: "start",
        discordImages: [
          "https://docs.ts-mc.net/media/winter-vigil/a.png",
          "https://docs.ts-mc.net/media/winter-vigil/b.png",
        ],
      }),
    ]);
    expect(dueAnnouncements(withForumImages, "2027-01-01")).toEqual([
      expect.objectContaining({
        kind: "lastDay",
        discordImages: [],
      }),
    ]);
  });

  it("rejects more than four Discord images or invalid command aliases", () => {
    expect(() =>
      StormSeasonalCalendar.parse({
        ...content,
        events: [
          {
            ...winterVigil,
            copy: {
              ...winterVigil.copy,
              discord: {
                ...winterVigil.copy.discord,
                images: [
                  "https://ts-mc.net/1.png",
                  "https://ts-mc.net/2.png",
                  "https://ts-mc.net/3.png",
                  "https://ts-mc.net/4.png",
                  "https://ts-mc.net/5.png",
                ],
              },
            },
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      StormSeasonalCalendar.parse({
        ...content,
        events: [{ ...winterVigil, commandAlias: "Winter-Vigil" }],
      }),
    ).toThrow();
  });
});
