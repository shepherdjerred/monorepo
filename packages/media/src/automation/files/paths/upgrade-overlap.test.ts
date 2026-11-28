import { expect, test } from "vitest";
import { upgradeAliasLibraryPath } from "./upgrade-overlap.ts";

test("a temporary alias keeps a named cut's Plex identity and folder", () => {
  const original =
    "Film (2020) {edition-Extended}/Film (2020) {edition-Extended}.mkv";
  expect(
    upgradeAliasLibraryPath(
      original,
      "73808977-6134-4bc1-b069-80a45f559d16",
      "download.mkv",
    ),
  ).toBe(
    "Film (2020) {edition-Extended}/Film (2020) {edition-Extended} [media-738089776134].mkv",
  );
  expect(
    upgradeAliasLibraryPath(
      original,
      "63eefc1a-3257-410b-ad13-9dafe9f72e84",
      "download.MP4",
    ),
  ).toBe(
    "Film (2020) {edition-Extended}/Film (2020) {edition-Extended} [media-63eefc1a3257].mp4",
  );
});

test("an invalid alternate filename protects the predecessor", () => {
  expect(() =>
    upgradeAliasLibraryPath(
      `Series/Season 01/${"é".repeat(125)}.mkv`,
      "89edaf7b-070c-4d6f-a447-b76c2b2e2b21",
      "episode.mkv",
    ),
  ).toThrow("upgrade_destination_unavailable");
});
