import {
  CalendarDateSchema,
  MovieReleaseDateSchema,
  type MovieReleaseDate,
} from "#shared/household/calendar.ts";

/**
 * Re-releases more than two years after a movie's original release year
 * (anniversary IMAX runs, theatrical revivals) are never projected onto the
 * upcoming calendar as new releases.
 */
export const MAX_MOVIE_RERELEASE_YEAR_OFFSET = 2;

export type TmdbCountryReleaseDates = {
  iso_3166_1: string;
  release_dates: readonly { type: number; release_date: string }[];
};

export type NormalizeMovieReleasesOptions = {
  /** Original release year of the movie (e.g. 2006 for The Prestige). */
  originalYear?: number | null;
  /** Civil date (YYYY-MM-DD) used to determine whether a movie is historical. */
  today?: string;
};

type MovieReleaseKind = MovieReleaseDate["kind"];

function movieReleaseKind(type: number): MovieReleaseKind | null {
  switch (type) {
    case 2:
    case 3:
      return "theatrical";
    case 4:
      return "digital";
    case 5:
      return "physical";
    default:
      return null;
  }
}

function defaultTodayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** True when a dated release falls more than 2 years after the film's original year. */
export function isMovieReReleaseDate(
  date: string,
  originalYear: number | null,
): boolean {
  if (originalYear === null) return false;
  const releaseYear = Number(date.slice(0, 4));
  return releaseYear > originalYear + MAX_MOVIE_RERELEASE_YEAR_OFFSET;
}

/**
 * True when a movie is already historically released: its release year is
 * before the current year, it already has a past release date, or it is owned
 * on disk. Historical movies must never emit fabricated `date: null` TBA rows.
 */
export function isHistoricalMovieRelease(input: {
  originalYear: number | null;
  knownDates: readonly string[];
  today: string;
  owned?: boolean;
}): boolean {
  if (input.owned === true) return true;
  const currentYear = Number(input.today.slice(0, 4));
  if (input.originalYear !== null && input.originalYear < currentYear) {
    return true;
  }
  return input.knownDates.some((date) => date < input.today);
}

/**
 * Normalize TMDB US movie release dates:
 * - Select the earliest canonical date per `(kind)` (`theatrical`, `digital`, `physical`).
 * - Drop anniversary/revival re-releases more than 2 years after `originalYear`.
 * - Never fabricate `date: null` TBA rows for historical movies.
 * - Emit a single honest TBA row only for genuinely unreleased upcoming movies
 *   that have zero known US release dates.
 */
export function normalizeMovieReleases(
  rows: readonly TmdbCountryReleaseDates[],
  options: NormalizeMovieReleasesOptions = {},
): MovieReleaseDate[] {
  const today = options.today ?? defaultTodayUtc();
  const originalYear = options.originalYear ?? null;
  const earliestByKind = collectEarliestUsDates(rows, originalYear);
  const dated: MovieReleaseDate[] = [...earliestByKind.entries()].map(
    ([kind, date]) =>
      MovieReleaseDateSchema.parse({
        kind,
        region: "US",
        date,
        precision: "day",
      }),
  );

  if (dated.length > 0) {
    return sortMovieReleases(dated);
  }

  if (
    isHistoricalMovieRelease({
      originalYear,
      knownDates: [],
      today,
    })
  ) {
    return [];
  }

  return [
    MovieReleaseDateSchema.parse({
      kind: "theatrical",
      region: "US",
      date: null,
      precision: "unknown",
    }),
  ];
}

function collectEarliestUsDates(
  rows: readonly TmdbCountryReleaseDates[],
  originalYear: number | null,
): Map<MovieReleaseKind, string> {
  const earliest = new Map<MovieReleaseKind, string>();
  for (const country of rows) {
    if (country.iso_3166_1 !== "US") continue;
    for (const release of country.release_dates) {
      const kind = movieReleaseKind(release.type);
      if (kind === null || release.release_date === "") continue;
      const date = CalendarDateSchema.parse(release.release_date.slice(0, 10));
      if (isMovieReReleaseDate(date, originalYear)) continue;
      const previous = earliest.get(kind);
      if (previous === undefined || date < previous) {
        earliest.set(kind, date);
      }
    }
  }
  return earliest;
}

function sortMovieReleases(
  releases: readonly MovieReleaseDate[],
): MovieReleaseDate[] {
  return [...releases].sort((left, right) =>
    `${left.date ?? "9999"}:${left.kind}`.localeCompare(
      `${right.date ?? "9999"}:${right.kind}`,
    ),
  );
}

export type StoredMovieReleaseRow = {
  id: string;
  mediaId: string;
  kind: MovieReleaseKind;
  date: string | null;
  originalYear: number | null;
  owned: boolean;
};

/**
 * Pure calendar projection over stored movie `MediaReleaseDate` rows.
 * Deduplicates legacy TMDB sync rows to the earliest canonical non-re-release
 * date per `(mediaId, kind)` and eliminates historical/owned TBA rows.
 */
export function projectCanonicalMovieReleases<T extends StoredMovieReleaseRow>(
  rows: readonly T[],
  today: string = defaultTodayUtc(),
): T[] {
  const byMedia = new Map<string, T[]>();
  for (const row of rows) {
    const bucket = byMedia.get(row.mediaId);
    if (bucket === undefined) byMedia.set(row.mediaId, [row]);
    else bucket.push(row);
  }
  const projected: T[] = [];
  for (const mediaRows of byMedia.values()) {
    projected.push(...projectSingleMovie(mediaRows, today));
  }
  return projected;
}

function projectSingleMovie<T extends StoredMovieReleaseRow>(
  rows: readonly T[],
  today: string,
): T[] {
  const sample = rows[0];
  if (sample === undefined) return [];
  const earliestByKind = new Map<MovieReleaseKind, T>();
  const allPastDates: string[] = [];

  for (const row of rows) {
    if (row.date === null) continue;
    if (row.date < today) allPastDates.push(row.date);
    if (isMovieReReleaseDate(row.date, row.originalYear)) continue;
    const current = earliestByKind.get(row.kind);
    if (
      current === undefined ||
      (current.date !== null && row.date < current.date) ||
      (row.date === current.date && row.id < current.id)
    ) {
      earliestByKind.set(row.kind, row);
    }
  }

  if (earliestByKind.size > 0) {
    return [...earliestByKind.values()];
  }

  if (
    isHistoricalMovieRelease({
      originalYear: sample.originalYear,
      knownDates: allPastDates,
      today,
      owned: sample.owned,
    })
  ) {
    return [];
  }

  const tba = rows
    .filter((row) => row.date === null)
    .sort((left, right) => left.id.localeCompare(right.id))[0];
  return tba === undefined ? [] : [tba];
}
