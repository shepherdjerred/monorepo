import { describe, expect, test } from "vitest";
import {
  isHistoricalMovieRelease,
  isMovieReReleaseDate,
  normalizeMovieReleases,
  projectCanonicalMovieReleases,
} from "./release-dates.ts";

describe("movie release date normalization and projection", () => {
  test("historical movies (1989–2019) never fabricate date: null TBA rows", () => {
    for (const year of [1989, 1995, 2006, 2014, 2019]) {
      expect(
        normalizeMovieReleases([], {
          originalYear: year,
          today: "2026-12-22",
        }),
      ).toEqual([]);

      expect(
        normalizeMovieReleases(
          [
            {
              iso_3166_1: "US",
              release_dates: [
                {
                  type: 3,
                  release_date: `${String(year)}-07-15T00:00:00.000Z`,
                },
                { type: 4, release_date: "" },
                { type: 5, release_date: "" },
              ],
            },
          ],
          { originalYear: year, today: "2026-12-22" },
        ),
      ).toEqual([
        {
          kind: "theatrical",
          region: "US",
          date: `${String(year)}-07-15`,
          precision: "day",
        },
      ]);
    }
  });

  test("The Prestige (2006) takes earliest canonical date and drops a 2027 IMAX re-release", () => {
    const normalized = normalizeMovieReleases(
      [
        {
          iso_3166_1: "US",
          release_dates: [
            { type: 3, release_date: "2027-05-01T00:00:00.000Z" },
            { type: 3, release_date: "2006-10-20T00:00:00.000Z" },
            { type: 2, release_date: "2006-10-17T00:00:00.000Z" },
            { type: 4, release_date: "2007-02-20T00:00:00.000Z" },
            { type: 4, release_date: "2026-10-20T00:00:00.000Z" },
          ],
        },
      ],
      { originalYear: 2006, today: "2026-12-22" },
    );

    expect(normalized).toEqual([
      {
        kind: "theatrical",
        region: "US",
        date: "2006-10-17",
        precision: "day",
      },
      {
        kind: "digital",
        region: "US",
        date: "2007-02-20",
        precision: "day",
      },
    ]);
    expect(normalized.some((row) => row.date?.startsWith("2027"))).toBe(false);
    expect(normalized.some((row) => row.date === null)).toBe(false);
  });

  test("re-release-only TMDB rows > 2 years after originalYear are dropped completely", () => {
    expect(isMovieReReleaseDate("2027-05-01", 2006)).toBe(true);
    expect(isMovieReReleaseDate("2008-12-31", 2006)).toBe(false);
    expect(
      normalizeMovieReleases(
        [
          {
            iso_3166_1: "US",
            release_dates: [
              { type: 3, release_date: "2027-05-01T00:00:00.000Z" },
            ],
          },
        ],
        { originalYear: 2006, today: "2026-12-22" },
      ),
    ).toEqual([]);
  });

  test("genuinely unreleased upcoming movies emit a single honest TBA row", () => {
    expect(
      normalizeMovieReleases([], {
        originalYear: 2027,
        today: "2026-12-22",
      }),
    ).toEqual([
      { kind: "theatrical", region: "US", date: null, precision: "unknown" },
    ]);
    expect(
      normalizeMovieReleases([], {
        originalYear: null,
        today: "2026-12-22",
      }),
    ).toEqual([
      { kind: "theatrical", region: "US", date: null, precision: "unknown" },
    ]);
  });

  test("projectCanonicalMovieReleases filters legacy DB re-releases and historical TBA rows", () => {
    const projected = projectCanonicalMovieReleases(
      [
        {
          id: "prestige-2027",
          mediaId: "prestige",
          kind: "theatrical",
          date: "2027-05-01",
          originalYear: 2006,
          owned: true,
        },
        {
          id: "prestige-2006",
          mediaId: "prestige",
          kind: "theatrical",
          date: "2006-10-20",
          originalYear: 2006,
          owned: true,
        },
        {
          id: "prestige-tba",
          mediaId: "prestige",
          kind: "physical",
          date: null,
          originalYear: 2006,
          owned: true,
        },
        {
          id: "legacy-1995-tba",
          mediaId: "movie-1995",
          kind: "digital",
          date: null,
          originalYear: 1995,
          owned: false,
        },
        {
          id: "upcoming-tba-1",
          mediaId: "upcoming-2028",
          kind: "theatrical",
          date: null,
          originalYear: 2028,
          owned: false,
        },
        {
          id: "upcoming-tba-2",
          mediaId: "upcoming-2028",
          kind: "digital",
          date: null,
          originalYear: 2028,
          owned: false,
        },
      ],
      "2026-12-22",
    );

    expect(projected.map((row) => row.id)).toEqual([
      "prestige-2006",
      "upcoming-tba-1",
    ]);
  });

  test("isHistoricalMovieRelease flags owned, past-year, and past-date movies", () => {
    expect(
      isHistoricalMovieRelease({
        originalYear: 2027,
        knownDates: [],
        today: "2026-12-22",
        owned: true,
      }),
    ).toBe(true);
    expect(
      isHistoricalMovieRelease({
        originalYear: 2026,
        knownDates: ["2026-06-01"],
        today: "2026-12-22",
      }),
    ).toBe(true);
    expect(
      isHistoricalMovieRelease({
        originalYear: 2027,
        knownDates: ["2027-06-01"],
        today: "2026-12-22",
      }),
    ).toBe(false);
  });
});
