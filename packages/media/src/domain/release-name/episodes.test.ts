import { expect, test } from "vitest";
import { parseReleaseName } from "#domain/release-parser.ts";

const read = (name: string) => {
  const { title, season, episodes, absoluteEpisodes, seasonPack } =
    parseReleaseName(name);
  return { title, season, episodes, absoluteEpisodes, seasonPack };
};

test.each([
  [
    "[SubsPlease] Fairy Tail - 100 Years Quest - 15 (1080p) [18141CAD].mkv",
    "fairy tail 100 years quest",
    [15],
  ],
  ["[HorribleSubs] Steins Gate 0 - 12 [1080p].mkv", "steins gate 0", [12]],
  ["[SubsPlease] Mob Psycho 100 - 10 (1080p).mkv", "mob psycho 100", [10]],
  ["[X] Digimon Adventure 02 - 05 [1080p].mkv", "digimon adventure 02", [5]],
])("%s belongs to the sequel", (name, title, absoluteEpisodes) => {
  expect(read(name)).toMatchObject({ title, absoluteEpisodes, season: null });
});

test.each([
  ["[Rev91] One Piece 319 - 321", "one piece", [319, 320, 321]],
  ["[X] Steins Gate 0 - 01 ~ 03 [1080p]", "steins gate 0", [1, 2, 3]],
  ["Naruto Shippuden Ep.08-10[Dual-Audio]", "naruto shippuden", [8, 9, 10]],
  ["Dororo to Hyakkimaru ep 1-3 [480p]", "dororo to hyakkimaru", [1, 2, 3]],
])("%s holds the range", (name, title, absoluteEpisodes) => {
  expect(read(name)).toMatchObject({ title, absoluteEpisodes });
});

test("a range after the season stays in that season", () => {
  expect(
    read("[Erai-raws] Vinland Saga Season 2 - 01 ~ 03 [1080p][BATCH]"),
  ).toMatchObject({ season: 2, episodes: [1, 2, 3], seasonPack: false });
});

test.each([
  "SPY.x.FAMILY.S01.P1.1080p.BluRay.x265-GROUP",
  "Wednesday S02 Season 2 P01 Part 1 2025 1080p NF WEBRip",
  "[X] Record of Ragnarok - Season 2 (2023) | Part 1 (EP: 01-10) [1080p]",
  "[X] One Piece - Season 9, Part 4 [1080p]",
  "BEASTARS S03 1080p NF WEB-DL H 264-VARYG (BEASTARS FINAL SEASON Part 2)",
  "The.Orville.2017.S01.02.03.1080p.WEB-DL.H.264",
  "Hayate no Gotoku 2nd Season 24 (Blu-Ray 1080p) [Chihiro]",
  "Parks_and_Recreation-s03-x01.mkv",
  "[X] Captain Tsubasa Season 2 - Junior Youth Hen - 22 [1080p]",
  "[ANi] Dorohedoro S02 /  異獸魔都 第二季 - 15 [1080P][WEB-DL].mp4",
])("%s is not a whole season", (name) => {
  expect(read(name).seasonPack).toBe(false);
});

test.each([
  "Breaking.Bad.S01.1080p.BluRay.x264-GROUP",
  "[Judas] Vinland Saga (Season 1) [1080p][HEVC x265 10bit] (Batch)",
  "Hannibal.2013.S02.1080p.BluRay.REMUX-GROUP",
])("%s is a whole season", (name) => {
  expect(read(name).seasonPack).toBe(true);
});

test.each([
  ["[X] Piano no Mori (TV) 2nd Season - 01 [720p].mkv", 2, [1]],
  ["Mind Field S2 (Ep 6) (1440p H264-AAC).mp4", 2, [6]],
  ["The Wheel of Time (2021) Season 01 EP(01-03) [720p HDRip]", 1, [1, 2, 3]],
])("%s states its season and episodes", (name, season, episodes) => {
  expect(read(name)).toMatchObject({ season, episodes, seasonPack: false });
});

test.each([
  "Show.Name.S01E02.S01E03.HDTV.XViD-Group",
  "Show.Name.1x02.1x03.HDTV.XViD-Group",
  "Astro.S01E01+02.FRENCH.DVDRiP.X264-BOOLZ.mkv",
  "[X] Naruto - 116 - 360 Degrees of Vision.mkv",
])("%s is refused, not half read", (name) => {
  expect(read(name)).toMatchObject({
    episodes: [],
    absoluteEpisodes: [],
    seasonPack: false,
  });
});
