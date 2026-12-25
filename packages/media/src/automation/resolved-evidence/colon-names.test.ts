import { expect, test } from "vitest";
import profiles from "#automation/resolved-evidence/fixtures/resolved-profiles.json";
import { importResolvedProfiles } from "#automation/resolved-evidence/profile-import.ts";
import { parseResolvedScene } from "#domain/resolved-parser.ts";

function profileOf(source: "radarr" | "sonarr") {
  const profile = importResolvedProfiles(profiles).find(
    (report) => report.source === source,
  )?.profiles[0];
  if (profile === undefined) throw new Error(`No ${source} profile`);
  return profile;
}

// Radarr 6.4 and Sonarr answered these on 25 December 2026.
test.each([
  {
    source: "radarr",
    title:
      "Avengers: Endgame 2019 2160p UHD BluRay Hybrid REMUX DV HDR HEVC TrueHD 7.1 Atmos-FraMeSToR",
    qualityId: 31,
    releaseGroup: "FraMeSToR",
  },
  {
    source: "radarr",
    title: "Dune: Part Two 2024 1080p BluRay DD+ 7.1 x264-GROUP",
    qualityId: 7,
    releaseGroup: "GROUP",
  },
  {
    source: "radarr",
    title: "Mission: Impossible 1996 2160p WEB-DL DV HDR HEVC DDP5.1-GROUP",
    qualityId: 18,
    releaseGroup: "GROUP",
  },
  {
    source: "sonarr",
    title: "Star Trek: Strange New Worlds S03E01 1080p WEB-DL DDP5.1 H 264-NTb",
    qualityId: 3,
    releaseGroup: "NTb",
  },
] as const)("reads $title", ({ source, title, qualityId, releaseGroup }) => {
  const expected = {
    qualityId,
    releaseGroup,
    revision: { version: 1, real: 0 },
    reasons: [],
  };
  const profile = profileOf(source);
  expect(parseResolvedScene(profile, title)).toMatchObject(expected);
  expect(parseResolvedScene(profile, title.replace(":", ""))).toMatchObject(
    expected,
  );
});

test("a colon after the title does not hide the quality either", () => {
  expect(
    parseResolvedScene(
      profileOf("radarr"),
      "Endgame 2019: The Cut 2160p: UHD BluRay REMUX HEVC-FraMeSToR",
    ),
  ).toMatchObject({ qualityId: 31, releaseGroup: "FraMeSToR", reasons: [] });
});

test.each([
  ["", 22],
  [".mkv", 7],
])("one video file is not a full disc: %j", (ending, qualityId) => {
  const name =
    "Kiki's.Delivery.Service.1989.RM4K.BluRay.1080p.DUAL.FLAC.2.0.AVC-izzybell";
  expect(
    parseResolvedScene(profileOf("radarr"), `${name}${ending}`),
  ).toMatchObject({ qualityId });
});

test("a full disc stays one with DD+ sound", () => {
  expect(
    parseResolvedScene(
      profileOf("radarr"),
      "Suicide Squad 2016 Theatrical Cut 1080p FRA BluRay AVC DD+ 5.1-BDA",
    ),
  ).toMatchObject({ qualityId: 22 });
});
