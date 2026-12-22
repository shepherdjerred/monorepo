import { expect, test } from "vitest";
import fixture from "#domain/quality-guide/guide-fixture.json";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import { prepareResolvedEvidence } from "#automation/resolved-evidence/runtime-evidence.ts";
import { measureQuality } from "./resolved-measurement.ts";

const compiled = compileQualityGuide("movie", {
  revision: fixture.revision,
  committedAt: fixture.committedAt,
  ...fixture.sources.movie,
});
if (compiled.rules.resolved === undefined)
  throw new Error("Missing resolved movie guide");
const profile = compiled.rules.resolved;

function evidence(title: string) {
  return prepareResolvedEvidence(profile, {
    id: "cam-fixture",
    title,
    filename: `${title}.mkv`,
    identityConfirmed: true,
    sizeBytes: 1_500_000_000,
    runtimeMinutes: 120,
    audioLanguages: ["en"],
    originalLanguage: "en",
    specialEpisode: false,
  });
}

test("measureQuality retains camera quality for bare and upscaled camera labels, and rejects unknown labels", () => {
  const bareCam = evidence("Example.2025.CAM.H264-GROUP");
  measureQuality(profile, bareCam, "CAM");
  expect(bareCam.protectedReasons).toEqual([]);
  expect(bareCam.release.qualityId).toBe(25);

  const upscaledCam = evidence("Example.2025.1080p.HDCAM.H264-GROUP");
  measureQuality(profile, upscaledCam, "CAM-1080p");
  expect(upscaledCam.protectedReasons).toEqual([]);
  expect(upscaledCam.release.qualityId).toBe(25);

  const bareTs = evidence("Example.2025.HDTS.H264-GROUP");
  measureQuality(profile, bareTs, "TELESYNC");
  expect(bareTs.protectedReasons).toEqual([]);
  expect(bareTs.release.qualityId).toBe(26);

  const unknown = evidence("Example.2025.CAM.H264-GROUP");
  measureQuality(profile, unknown, "unknown");
  expect(unknown.protectedReasons).toContain("measured_quality_unknown");
});
