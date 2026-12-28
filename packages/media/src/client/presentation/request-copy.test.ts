import { describe, expect, test } from "vitest";
import { ASKED_FOR_COPY } from "./request.ts";
import { wantedCopy } from "./progress.ts";

describe("request and airing copy", () => {
  test("movies omit redundant 'The film' subtitle", () => {
    expect(ASKED_FOR_COPY.movie()).toBeNull();
  });

  test("ended and cancelled series omit 'new episodes as they air'", () => {
    const ended = ASKED_FOR_COPY.series(
      {
        kind: "series",
        title: "30 Rock",
        seasonNumber: null,
        episodeNumber: null,
        seriesStatus: "ended",
      },
      { future: true, onlyNew: false, specials: false },
    );
    const cancelled = ASKED_FOR_COPY.series(
      {
        kind: "series",
        title: "Firefly",
        seasonNumber: null,
        episodeNumber: null,
        seriesStatus: "cancelled",
      },
      { future: true, onlyNew: false, specials: false },
    );
    const continuing = ASKED_FOR_COPY.series(
      {
        kind: "series",
        title: "Severance",
        seasonNumber: null,
        episodeNumber: null,
        seriesStatus: "continuing",
      },
      { future: true, onlyNew: false, specials: false },
    );
    expect(ended).toBe("The whole series");
    expect(cancelled).toBe("The whole series");
    expect(continuing).toBe("The whole series, new episodes as they air");
  });

  test("wantedCopy distinguishes monitoring and upcoming items from Not found yet", () => {
    expect(wantedCopy(undefined).label).toBe("Not found yet");
    expect(wantedCopy({ state: "monitoring", nextAirDate: null }).label).toBe(
      "Waiting for new episodes",
    );
    expect(
      wantedCopy({ state: "monitoring", nextAirDate: "2027-06-15" }).label,
    ).toContain("Next episode");
    expect(wantedCopy({ state: "upcoming", nextAirDate: null }).label).toBe(
      "Upcoming",
    );
    expect(
      wantedCopy({ state: "upcoming", nextAirDate: "2027-12-18" }).label,
    ).toContain("Releases");
  });
});
