import { describe, expect, test } from "vitest";
import {
  CalendarEventSchema,
  type CalendarEvent,
} from "#shared/household/calendar.ts";
import {
  bingeDropId,
  formatEpisodeRange,
  groupBingeDrops,
} from "./binge-group.ts";

function makeEpisode(
  overrides: Partial<CalendarEvent> & {
    id: string;
    episodeNumber: number;
    date?: string | null;
  },
): CalendarEvent {
  return CalendarEventSchema.parse({
    mediaId: `ep-${overrides.id}`,
    rootMediaId: "series-bear",
    artwork: { posterPath: "/bear.jpg", backdropPath: null },
    title: `Episode Title ${String(overrides.episodeNumber)}`,
    seriesTitle: "The Bear",
    seasonNumber: 3,
    kind: "episode",
    region: null,
    date: "2026-12-28",
    precision: "day",
    availability: "wanted",
    observedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  });
}

describe("binge drop grouping", () => {
  test("collapses 8 episodes of the same series and season on one date into one binge_drop", () => {
    const episodes = Array.from({ length: 8 }, (_, index) =>
      makeEpisode({
        id: `bear-s3-e${String(index + 1)}`,
        episodeNumber: 8 - index,
        availability: index === 7 ? "downloading" : "wanted",
      }),
    );

    const grouped = groupBingeDrops(episodes);
    expect(grouped).toHaveLength(1);
    const drop = grouped[0];
    expect(drop).toMatchObject({
      id: bingeDropId("series-bear", 3, "2026-12-28"),
      rootMediaId: "series-bear",
      seriesTitle: "The Bear",
      seasonNumber: 3,
      episodeNumber: null,
      kind: "binge_drop",
      date: "2026-12-28",
      availability: "downloading",
      episodeCount: 8,
      episodeRange: "E01–E08",
    });
    expect(drop?.groupedEpisodes?.map((ep) => ep.episodeNumber)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });

  test("keeps single episodes, different seasons, different dates, and TBA episodes separate", () => {
    const events: CalendarEvent[] = [
      makeEpisode({ id: "single", episodeNumber: 1, date: "2026-12-28" }),
      makeEpisode({
        id: "other-season",
        seasonNumber: 4,
        episodeNumber: 1,
        date: "2026-12-28",
      }),
      makeEpisode({ id: "next-day", episodeNumber: 2, date: "2026-12-29" }),
      makeEpisode({
        id: "tba-1",
        episodeNumber: 9,
        date: null,
        precision: "unknown",
      }),
      makeEpisode({
        id: "tba-2",
        episodeNumber: 10,
        date: null,
        precision: "unknown",
      }),
    ];

    const grouped = groupBingeDrops(events);
    expect(grouped).toHaveLength(5);
    expect(grouped.every((event) => event.kind === "episode")).toBe(true);
  });

  test("formats episode ranges accurately", () => {
    expect(
      formatEpisodeRange([
        { episodeNumber: 1 },
        { episodeNumber: 2 },
        { episodeNumber: 10 },
      ]),
    ).toBe("E01–E10");
    expect(formatEpisodeRange([{ episodeNumber: 4 }])).toBe("E04");
  });
});
