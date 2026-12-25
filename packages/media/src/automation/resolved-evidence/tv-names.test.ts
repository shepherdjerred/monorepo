import { describe, expect, it, test } from "vitest";
import profiles from "#automation/resolved-evidence/fixtures/resolved-profiles.json";
import { importResolvedProfiles } from "#automation/resolved-evidence/profile-import.ts";
import names from "#automation/resolved-evidence/fixtures/sonarr-tv-names.json";
import { parseResolvedScene } from "#domain/resolved-parser.ts";

function sonarrProfile() {
  const profile = importResolvedProfiles(profiles).find(
    (report) => report.source === "sonarr",
  )?.profiles[0];
  if (profile === undefined) throw new Error("The fixture has no TV profile");
  return profile;
}
const profile = sonarrProfile();

describe("ordinary TV release names", () => {
  test.each(names.cases)("reads $title as Sonarr does", (expected) => {
    expect(parseResolvedScene(profile, expected.title)).toMatchObject({
      qualityId: expected.qualityId,
      revision: expected.revision,
      releaseGroup: expected.releaseGroup,
      reasons: [],
    });
  });

  it.each([
    ["an added language", "Fallout.S02E01.iTALiAN.1080p.WEB.H264-NTROPiC"],
    ["another cut", "The.Office.S02E04.Extended.Cut.1080p.WEB-DL.H264-FLUX"],
    ["a language after the source", "Silo.S03E07.1080p.WEB-DL.ITA.H265-TBK"],
    ["a second season", "Better.Call.Saul.S04.S05.1080p.WEB-DL.x265-HETeam"],
    ["a word a season pack cannot carry", "Silo.S01.Finale.1080p.WEB.H264-ABC"],
    ["no source", "The.Pitt.S01E13.1080p.HEVC.x265-MeGusta"],
    ["a name cut off after WEB-DL", "Shogun S01E06 Ladies 1080p DSNP WEB-DL"],
  ])("does not guess at %s", (_reason, title) => {
    expect(parseResolvedScene(profile, title).reasons).toEqual([
      "source_parse_unsupported",
    ]);
  });

  it("keeps an index site's tag where the custom formats can see it", () => {
    const title = "The.Bear.S03.COMPLETE.2160p.HULU.WEB.H265-GROUP[TGx]";
    expect(parseResolvedScene(profile, title)).toMatchObject({
      releaseTitle: title,
      releaseGroup: "GROUP",
    });
  });
});
