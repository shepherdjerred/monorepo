import { describe, expect, test, vi } from "vitest";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";
import { currentRelease } from "./acquisition-management/current-quality.ts";
import { evaluateSelectionBlocker } from "./acquisition.ts";

const profile: QualityProfile = {
  id: "profile-1080p",
  version: 1,
  qualities: ["WEB-1080p", "Bluray-1080p"],
  rejectedCodecs: [],
  requiredAudioLanguages: [],
  minimumBytes: 100,
  maximumBytes: 100_000_000_000,
  tagScores: {},
  cutoffQuality: "Bluray-1080p",
  cutoffScore: 100,
  minimumScore: 0,
};

const baseCandidate: Omit<ReleaseAttributes, "id" | "quality"> = {
  providerId: "knaben",
  title: "Adopted.Replacement.2020.1080p",
  mediaIds: ["media-1"],
  identityConfidence: "exact",
  codec: "h264",
  audioLanguages: ["en"],
  sizeBytes: 3_000_000_000,
  scoreTags: [],
};

function adoptedDb(): Parameters<typeof currentRelease>[0]["db"] {
  return {
    applicationEvent: {
      findUnique: vi.fn(() => Promise.resolve(null)),
    },
    assetCoverage: {
      findFirst: vi.fn(() =>
        Promise.resolve({
          asset: {
            id: "asset-adopted",
            version: 0,
            checksum: null,
            properties: { relativePath: "Movies/Adopted (2020)/Adopted.mkv" },
            coverage: [],
          },
        }),
      ),
    },
    releaseCandidate: {
      findUniqueOrThrow: vi.fn(() =>
        Promise.reject(new Error("Should not look up missing releaseId")),
      ),
    },
  };
}

describe("selectionBlocker manual replacement of adopted assets", () => {
  test("allows manual selection replacing an adopted asset when profile rules pass, and enforces profile rules", async () => {
    const db = adoptedDb();
    const readCurrent: Parameters<
      typeof evaluateSelectionBlocker
    >[0]["readCurrent"] = (mediaId, options) =>
      currentRelease({ db }, mediaId, options);

    await expect(
      evaluateSelectionBlocker(
        { readCurrent },
        {
          candidate: { ...baseCandidate, id: "rel-ok", quality: "WEB-1080p" },
          profile,
          mediaId: "media-1",
          reviewed: false,
          manualSelection: true,
        },
      ),
    ).resolves.toBeNull();

    await expect(
      evaluateSelectionBlocker(
        { readCurrent },
        {
          candidate: { ...baseCandidate, id: "rel-bad", quality: "WEB-720p" },
          profile,
          mediaId: "media-1",
          reviewed: false,
          manualSelection: true,
        },
      ),
    ).resolves.toBe("candidate_rejected");

    await expect(
      evaluateSelectionBlocker(
        { readCurrent },
        {
          candidate: {
            ...baseCandidate,
            id: "rel-ok",
            quality: "Bluray-1080p",
          },
          profile,
          mediaId: "media-1",
          reviewed: false,
          manualSelection: false,
        },
      ),
    ).rejects.toThrow("Current asset lacks release provenance");
  });
});
