import { describe, expect, it } from "vitest";
import { requestExpansionOptions } from "./request-expansion.ts";

const now = new Date("2026-12-24T18:30:00.000Z");
const input = {
  mediaId: "00000000-0000-4000-8000-000000000001",
  subtitleLanguages: [],
  includeSpecials: false,
};
const onlyNew = { ...input, onlyNewEpisodes: true };

describe("only new episodes", () => {
  it("starts from the day of the request, so an episode airing that day counts", () => {
    expect(requestExpansionOptions(onlyNew, "series", null, now)).toMatchObject(
      {
        includeFutureEpisodes: true,
        newEpisodesFrom: new Date("2026-12-24T00:00:00.000Z"),
      },
    );
  });

  it("keeps the first day when the same request is made again", () => {
    const first = new Date("2026-11-01T00:00:00.000Z");
    const again = (active: boolean) =>
      requestExpansionOptions(
        onlyNew,
        "series",
        { active, newEpisodesFrom: first },
        now,
      ).newEpisodesFrom;
    expect(again(true)).toEqual(first);
    expect(again(false)).toEqual(new Date("2026-12-24T00:00:00.000Z"));
  });

  it("covers everything again once the whole series is requested", () => {
    const previous = { active: true, newEpisodesFrom: now };
    expect(
      requestExpansionOptions(input, "series", previous, now).newEpisodesFrom,
    ).toBeNull();
  });

  it("needs a series that follows its future episodes", () => {
    const message = "Only new episodes requires a series";
    expect(() => requestExpansionOptions(onlyNew, "season", null, now)).toThrow(
      message,
    );
    expect(() =>
      requestExpansionOptions(
        { ...onlyNew, includeFutureEpisodes: false },
        "series",
        null,
        now,
      ),
    ).toThrow(message);
  });
});
