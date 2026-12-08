import { expect, test } from "vitest";
import {
  libraryTrackChoices,
  resolveLibraryTrack,
} from "@shepherdjerred/streambot/discord/commands/music-library-tracks.ts";
import type { LibraryEntry } from "@shepherdjerred/streambot/sources/library.ts";

const entry = (
  title: string,
  file: string,
  library = "music",
): LibraryEntry => ({
  title,
  path: "/data/" + library + "/" + file,
  relativePath: file,
  library,
});
const LIBRARY = [
  entry("Cover - Local Anthem", "Cover - Local Anthem.flac"),
  entry("Cover - Second Song", "Cover - Second Song.opus"),
  entry("Arrival", "arrival.mkv", "movies"),
];

test("autocomplete offers only audio files and ranks them by the typed text", () => {
  expect(
    libraryTrackChoices(LIBRARY, "").map((choice) => choice.value),
  ).toEqual([
    "music/Cover - Local Anthem.flac",
    "music/Cover - Second Song.opus",
  ]);
  expect(libraryTrackChoices(LIBRARY, "second")).toEqual([
    {
      name: "Cover - Second Song - music",
      value: "music/Cover - Second Song.opus",
    },
  ]);
  expect(libraryTrackChoices(LIBRARY, "arrival")).toEqual([]);
});

test("a picked path or typed title resolves to a music file source", () => {
  expect(
    resolveLibraryTrack(LIBRARY, "music/Cover - Local Anthem.flac"),
  ).toEqual({
    kind: "file",
    path: "/data/music/Cover - Local Anthem.flac",
    title: "Cover - Local Anthem",
    mode: "music",
  });
  expect(resolveLibraryTrack(LIBRARY, "second song").title).toBe(
    "Cover - Second Song",
  );
  expect(() => resolveLibraryTrack(LIBRARY, "arrival")).toThrow(
    "No local music file matches",
  );
});
