import type { Availability } from "#shared/contract.ts";
import {
  CalendarEventSchema,
  type CalendarEvent,
} from "#shared/household/calendar.ts";
import { DAY, HOUR, NOW, ago } from "#testing/fixture-api/support.ts";
import { storedArtwork } from "./artwork.ts";
import {
  AIRING_EPISODES,
  episodeId,
  episodeItem,
  titleNamed,
} from "./titles.ts";

type MovieReleaseKind = "theatrical" | "digital" | "physical";

/** The day of the current month with more releases than a square lists. */
export const BUSY_DAY = 20;
/** The day of the current month with a full 8-episode season binge drop. */
export const BINGE_DROP_DAY = 15;

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

function dayOfMonth(day: number, monthsFromNow = 0): string {
  const today = new Date(NOW);
  const month = today.getFullYear() * 12 + today.getMonth() + monthsFromNow;
  return `${String(Math.floor(month / 12))}-${twoDigits((month % 12) + 1)}-${twoDigits(day)}`;
}

function daysAhead(days: number): string {
  const today = new Date(NOW);
  const date = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() + days,
  );
  return `${String(date.getFullYear())}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

const BINGE_DROP_TITLES = [
  "Opening Night",
  "Prep List",
  "Sous",
  "Mise en Place",
  "Expo",
  "Second Seating",
  "Close",
  "Morning Shift",
] as const;

type MovieReleaseSeed = readonly [
  title: string,
  kind: MovieReleaseKind,
  day: number | null,
  availability: Availability,
  monthsFromNow?: number,
];

const MOVIE_RELEASES: readonly MovieReleaseSeed[] = [
  ["Anora", "digital", 10, "searching"],
  ["Anora", "physical", 24, "searching"],
  ["Oppenheimer", "physical", 17, "wanted"],
  ["Arrival", "digital", 19, "downloading"],
  ["The Social Network", "theatrical", BUSY_DAY, "wanted"],
  ["Anora", "theatrical", BUSY_DAY, "searching"],
  ["Arrival", "physical", BUSY_DAY, "downloading"],
  ["Oppenheimer", "digital", BUSY_DAY, "wanted"],
  // Owned items (hidden by default unless includeOwned=true).
  ["Dune: Part Two", "physical", 3, "available"],
  ["Past Lives", "digital", 26, "available"],
  ["Poor Things", "theatrical", 8, "available"],
  ["Parasite", "physical", BUSY_DAY, "available"],
  ["Spirited Away", "digital", BUSY_DAY, "available"],
  // Neighbouring months.
  ["Poor Things", "digital", 22, "available", -1],
  ["Arrival", "theatrical", 22, "searching", -1],
  ["Oppenheimer", "digital", 5, "wanted", 1],
  ["The Social Network", "physical", 14, "wanted", 1],
  // Genuinely unreleased upcoming TBA items.
  ["The Holdovers", "theatrical", null, "wanted"],
  ["Anatomy of a Fall", "digital", null, "searching"],
];

type WeekAheadSeed =
  | readonly [number, string, number, number, string]
  | readonly [number, string, MovieReleaseKind];

const WEEK_AHEAD: readonly WeekAheadSeed[] = [
  [0, "The Last of Us", 2, 6, "The Price"],
  [0, "Ted Lasso", 3, 10, "International Break"],
  [1, "Andor", 2, 11, "Who Else Knows?"],
  [1, "Anora", "digital"],
  [2, "Frieren: Beyond Journey's End", 2, 9, "The Height of Magic"],
  [4, "Dark", 3, 7, "Between the Time"],
  [6, "Frieren: Beyond Journey's End", 2, 10, "A Powerful Mage"],
  [6, "Arrival", "physical"],
];

function episodeEvents(): CalendarEvent[] {
  return AIRING_EPISODES.map((airing) => {
    const id = episodeId(airing.title, airing.season, airing.episode);
    return CalendarEventSchema.parse({
      id: `air:${id}`,
      mediaId: id,
      rootMediaId: airing.title.id,
      artwork: storedArtwork(airing.title),
      title: airing.name,
      seriesTitle: airing.title.title,
      seasonNumber: airing.season,
      episodeNumber: airing.episode,
      kind: "episode",
      region: null,
      date: dayOfMonth(airing.day),
      precision: "day",
      availability: airing.availability,
      observedAt: ago(5 * HOUR),
    });
  });
}

function bingeDropEpisodeEvents(): CalendarEvent[] {
  const series = titleNamed("The Bear");
  const date = dayOfMonth(BINGE_DROP_DAY);
  return BINGE_DROP_TITLES.map((title, index) => {
    const episodeNumber = index + 1;
    const id = episodeId(series, 5, episodeNumber);
    return CalendarEventSchema.parse({
      id: `binge-ep:${id}`,
      mediaId: id,
      rootMediaId: series.id,
      artwork: storedArtwork(series),
      title,
      seriesTitle: series.title,
      seasonNumber: 5,
      episodeNumber,
      kind: "episode",
      region: null,
      date,
      precision: "day",
      availability: index < 2 ? "downloading" : "wanted",
      observedAt: ago(2 * HOUR),
    });
  });
}

function movieEvents(): CalendarEvent[] {
  return MOVIE_RELEASES.map(
    ([name, kind, day, availability, monthsFromNow]) => {
      const title = titleNamed(name);
      return CalendarEventSchema.parse({
        id: `release:${title.id}:${kind}:${String(monthsFromNow ?? 0)}:${String(day ?? "tba")}`,
        mediaId: title.id,
        rootMediaId: title.id,
        artwork: storedArtwork(title),
        title: title.title,
        seriesTitle: null,
        seasonNumber: null,
        episodeNumber: null,
        kind,
        region: "US",
        date: day === null ? null : dayOfMonth(day, monthsFromNow),
        precision: day === null ? "unknown" : "day",
        availability,
        observedAt: day === null ? null : ago(DAY),
      });
    },
  );
}

function weekAheadEvents(): CalendarEvent[] {
  const busy = dayOfMonth(BUSY_DAY);
  const binge = dayOfMonth(BINGE_DROP_DAY);
  return WEEK_AHEAD.flatMap((seed): CalendarEvent[] => {
    const [days, name] = seed;
    const date = daysAhead(days);
    if (date === busy || date === binge) return [];
    const title = titleNamed(name);
    const common = {
      rootMediaId: title.id,
      artwork: storedArtwork(title),
      date,
      precision: "day",
      observedAt: ago(5 * HOUR),
    } as const;
    if (seed.length === 3) {
      return [
        CalendarEventSchema.parse({
          ...common,
          id: `release:${title.id}:${seed[2]}:week`,
          mediaId: title.id,
          title: title.title,
          seriesTitle: null,
          seasonNumber: null,
          episodeNumber: null,
          kind: seed[2],
          region: "US",
          availability: title.availability,
        }),
      ];
    }
    const episode = episodeItem(title, seed[2], seed[3]);
    return [
      CalendarEventSchema.parse({
        ...common,
        id: `air:${episode.id}`,
        mediaId: episode.id,
        title: seed[4],
        seriesTitle: title.title,
        seasonNumber: seed[2],
        episodeNumber: seed[3],
        kind: "episode",
        region: null,
        availability: episode.availability,
      }),
    ];
  });
}

export const RAW_CALENDAR_EVENTS: readonly CalendarEvent[] = [
  ...episodeEvents(),
  ...bingeDropEpisodeEvents(),
  ...movieEvents(),
  ...weekAheadEvents(),
];
