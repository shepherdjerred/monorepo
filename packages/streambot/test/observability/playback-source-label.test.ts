import { describe, expect, it } from "vitest";
import { playbackSourceLabel } from "@shepherdjerred/streambot/observability/playback-source-label.ts";
import type { Source } from "@shepherdjerred/streambot/sources/source.ts";

const STREAMEAST: Source = {
  kind: "url",
  url: "https://v2.streameast.ga/nba/lakers-vs-celtics/",
};
const LISTED_EVENT: Source = {
  kind: "url",
  url: "https://lolesports.com/live/lck",
  sportsEvent: {
    id: "lck-1",
    provider: "lolesports",
    title: "T1 vs Gen.G",
    status: "live",
    startsAt: null,
    pageUrl: "https://lolesports.com/live/lck",
  },
};
const FILE: Source = {
  kind: "file",
  path: "/media/movies/arrival.mkv",
  title: "Arrival",
};
const TRACK: Source = {
  kind: "file",
  path: "/media/music/song.flac",
  title: "Song",
  music: {
    provider: "musicbrainz",
    id: "track-1",
    title: "Song",
    artists: ["Artist"],
    canonicalUrl: "https://musicbrainz.org/recording/track-1",
  },
};
const LINK: Source = { kind: "url", url: "https://youtu.be/abc" };
const SEARCH: Source = { kind: "search", query: "lofi" };

describe("time-to-playback source label", () => {
  it.each([
    ["a StreamEast watch page", STREAMEAST, "sports"],
    ["a listed sports event", LISTED_EVENT, "sports"],
    ["a library file", FILE, "library"],
    ["a music track", TRACK, "music"],
    ["a pasted link", LINK, "url"],
    ["a search", SEARCH, "search"],
    ["a play with no source", undefined, "unknown"],
  ] as const)("labels %s as %s", (_name, source, label) => {
    expect(playbackSourceLabel(source)).toBe(label);
  });
});
