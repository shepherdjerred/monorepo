import { expect, test } from "vitest";
import { isSampleOrExtraFile, selectMovieFeature } from "./inspection.ts";

const MB = 1024 * 1024;
const GB = 1024 * MB;

test("excludes all Plex/Sonarr dedicated extras subfolders", () => {
  const extrasSubfolders = [
    "Release/Extras/Deleted Scene.mkv",
    "Release/Extra/Behind The Scenes.mkv",
    "Release/Behind the Scenes/Clip 01.mkv",
    "Release/Behind.The.Scenes/Clip 01.mkv",
    "Release/Deleted Scenes/Scene 01.mkv",
    "Release/Featurettes/Making Of.mkv",
    "Release/Featurette/Making Of.mkv",
    "Release/Interviews/Cast Interview.mkv",
    "Release/Sample/Movie.mkv",
    "Release/Samples/Movie.mkv",
    "Release/Scenes/Alternate Ending.mkv",
    "Release/Shorts/Bonus Short.mkv",
    "Release/Trailers/Teaser.mkv",
    "Release/Trailer/Official.mkv",
    "Release/Other/Bonus.mkv",
    "Release/SPs/NCOP.mkv",
    "Release/NCOP/Opening.mkv",
    "Release/NCED/Ending.mkv",
  ];
  for (const path of extrasSubfolders) {
    expect(isSampleOrExtraFile(path), path).toBe(true);
  }
});

test("keeps a main feature inside a combined Movie and Sample directory while excluding the sample file", () => {
  expect(
    isSampleOrExtraFile(
      "Example.Movie.2002.2160p/Movie and Sample/Example Movie.mkv",
    ),
  ).toBe(false);
  expect(
    isSampleOrExtraFile(
      "Example.Movie.2002.2160p/Movie and Sample/Example Movie sample.mkv",
    ),
  ).toBe(true);
  expect(isSampleOrExtraFile("Sample/Example.Movie.sample.mkv")).toBe(true);
});

test("excludes Plex inline extra suffixes and OS/NAS metadata files", () => {
  const excluded = [
    "Series/Deleted Scenes-deleted.mkv",
    "Series/Making Of-behindthescenes.mkv",
    "Series/Bonus-featurette.mkv",
    "Series/Cast Talk-interview.mkv",
    "Series/Alternate-scene.mkv",
    "Series/Mini-short.mkv",
    "Series/Teaser-trailer.mkv",
    "Series/The World of Example-other.mkv",
    "Release/Example.Movie.extras.mkv",
    "Series/._Example S01E01.mp4",
    "Series/.AppleDouble/Example S01E01.mkv",
    "Series/@eaDir/Example S01E01.mkv",
    "Series/.Trash/Example S01E01.mkv",
  ];
  for (const path of excluded) {
    expect(isSampleOrExtraFile(path), path).toBe(true);
  }
});

test("preserves series and movies whose own title is Extras or starts with .hack", () => {
  const kept = [
    "Extras/Season 01/Extras.S01E01.1080p.mkv",
    "Extras.S01.1080p.BluRay/Extras.S01E02.mkv",
    ".hack.SIGN/Season 01/01.mkv",
    "Example.Show.2024/Season 01/Example.Show.S01E01.mkv",
  ];
  for (const path of kept) {
    expect(isSampleOrExtraFile(path), path).toBe(false);
  }
});

test("selects a size-dominant main feature when a movie torrent contains unlabeled bonus clips", () => {
  const main = {
    index: 0,
    name: "Release/Example.Film.2002.mkv",
    size: 28 * GB,
    progress: 1,
  };
  const bonus = {
    index: 1,
    name: "Release/Bonus.Clip.mkv",
    size: 180 * MB,
    progress: 1,
  };
  expect(selectMovieFeature([bonus, main])).toEqual([main]);

  const feature = {
    index: 0,
    name: "Release/Feature.mkv",
    size: 12 * GB,
    progress: 1,
  };
  const makingOf = {
    index: 1,
    name: "Release/Making.Of.mkv",
    size: 800 * MB,
    progress: 1,
  };
  expect(selectMovieFeature([feature, makingOf])).toEqual([feature]);
});

test("preserves ambiguity when two full-length video files appear in one movie torrent", () => {
  const disc1 = {
    index: 0,
    name: "Release/Film.CD1.mkv",
    size: 25 * GB,
    progress: 1,
  };
  const disc2 = {
    index: 1,
    name: "Release/Film.CD2.mkv",
    size: 24 * GB,
    progress: 1,
  };
  expect(selectMovieFeature([disc1, disc2])).toHaveLength(2);
});
