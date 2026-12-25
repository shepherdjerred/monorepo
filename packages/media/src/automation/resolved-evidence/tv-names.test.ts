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
    ["an added language", "Fallout.S02E01.iTALiAN.1080p.WEB.H264-NTROPiC", 3],
    ["a cut", "The.Office.S02E04.Extended.Cut.1080p.WEB-DL.H264-FLUX", 3],
    ["a word of its own", "Silo.S01.Finale.1080p.WEB.H264-ABC", 3],
    ["no source", "The.Pitt.S01E13.1080p.HEVC.x265-MeGusta", 9],
  ])("reads the quality in a name with %s", (_reason, title, qualityId) => {
    expect(parseResolvedScene(profile, title)).toMatchObject({
      qualityId,
      reasons: [],
    });
  });

  it("does not take what a cut-off name ends with for its group", () => {
    expect(
      parseResolvedScene(profile, "Shogun S01E06 Ladies 1080p DSNP WEB-DL"),
    ).toMatchObject({ qualityId: 3, releaseGroup: "" });
  });

  it.each([
    "1080p TS",
    "1080p.TS.x264-GRP",
    "720p HQ PreDVD x264",
    "1080p.HDCAM.X264-FreeWEB",
  ])("never takes a cinema recording for a broadcast: %s", (label) => {
    expect(parseResolvedScene(profile, `Silo S01E01 ${label}`).reasons).toEqual(
      ["source_parse_unsupported"],
    );
  });

  it("refuses a full disc, which holds no episode files", () => {
    expect(
      parseResolvedScene(
        profile,
        "Game of Thrones S08 1080p Blu-ray AVC Atmos-CHDBits",
      ).reasons,
    ).toEqual(["full_disc_unsupported"]);
  });

  it("keeps an index site's tag where the custom formats can see it", () => {
    const title = "The.Bear.S03.COMPLETE.2160p.HULU.WEB.H265-GROUP[TGx]";
    expect(parseResolvedScene(profile, title)).toMatchObject({
      releaseTitle: title,
      releaseGroup: "GROUP",
    });
  });
});
