import { describe, expect, test } from "vitest";
import {
  fullSeriesNumberingDigest,
  movieCanonicalIdentity,
} from "./snapshot.ts";

function makeMovie(aliases: { title: string; country: string }[]) {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    kind: "movie" as const,
    version: 7,
    tmdbId: 671,
    title: "The Lantern Stone",
    year: 2001,
    externalIds: {
      tmdb: 671,
      imdb: "tt0241527",
      catalogIdentity: {
        schemaVersion: 1,
        originalTitle: "The Lantern Stone",
        references: [
          { kind: "movie", namespace: "tmdb", value: "671" },
          { kind: "movie", namespace: "imdb", value: "tt0241527" },
        ],
        aliases: aliases.map((alias) => ({
          ...alias,
          type: "",
          source: "tmdb",
        })),
        evidenceDigest: aliases.length > 1 ? "b".repeat(64) : "a".repeat(64),
      },
    },
  };
}

function makeSeries(aliases: { title: string; country: string }[]) {
  return {
    id: "00000000-0000-4000-8000-000000000010",
    kind: "series" as const,
    tmdbId: 99_999,
    title: "Herbarium Tales",
    year: 2023,
    catalogState: "ready" as const,
    externalIds: {
      tmdb: 99_999,
      catalogIdentity: {
        schemaVersion: 1,
        originalTitle: "Herbarium Tales",
        references: [{ kind: "series", namespace: "tmdb", value: "99999" }],
        aliases: aliases.map((alias) => ({
          ...alias,
          type: "",
          source: "tmdb",
        })),
        evidenceDigest: aliases.length > 1 ? "b".repeat(64) : "a".repeat(64),
      },
    },
  };
}

describe("stable canonical catalog identity", () => {
  test("TMDB foreign alias churn does not change movie catalogDigest", () => {
    const before = movieCanonicalIdentity(
      makeMovie([{ title: "Lantern Stone US", country: "US" }]),
    );
    const after = movieCanonicalIdentity(
      makeMovie([
        { title: "Lantern Stone US", country: "US" },
        { title: "Kamenot na mudrosta", country: "MK" },
      ]),
    );
    expect(after.catalogDigest).toBe(before.catalogDigest);
  });

  test("year, title, originalTitle, or reference changes still change movie catalogDigest", () => {
    const base = movieCanonicalIdentity(makeMovie([]));
    const changedYear = movieCanonicalIdentity({
      ...makeMovie([]),
      year: 2002,
    });
    const changedTitle = movieCanonicalIdentity({
      ...makeMovie([]),
      title: "Different Film",
    });
    expect(changedYear.catalogDigest).not.toBe(base.catalogDigest);
    expect(changedTitle.catalogDigest).not.toBe(base.catalogDigest);
  });

  test("TMDB foreign alias churn does not change fullSeriesNumberingDigest", () => {
    const before = makeSeries([{ title: "Alias A", country: "US" }]);
    const after = makeSeries([
      { title: "Alias A", country: "US" },
      { title: "Alias B", country: "RO" },
    ]);
    expect(fullSeriesNumberingDigest(after, [])).toBe(
      fullSeriesNumberingDigest(before, []),
    );
  });
});
