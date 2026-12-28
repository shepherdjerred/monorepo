import { describe, expect, test, vi } from "vitest";
import type { ReleaseCandidate } from "#generated/prisma/client.ts";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";
import type { UpgradeLockReader } from "#automation/variants/acquisition-filter.ts";
import { evaluateCandidateUpgradeAllowed } from "./quality.ts";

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

function releaseRow(
  id: string,
  quality: "WEB-720p" | "WEB-1080p" | "Bluray-1080p",
): ReleaseCandidate {
  return {
    id,
    providerId: "knaben",
    providerReleaseId: `rel-${id}`,
    title: `Example.2020.${quality}`,
    mediaIds: ["media-1"],
    searchedForMediaIds: ["media-1"],
    attributes: {
      sizeBytes: 2_000_000_000,
      quality,
      codec: "h264",
      audioLanguages: ["en"],
      scoreTags: [],
      identityConfidence: "exact",
      mediaIds: ["media-1"],
    },
    evaluation: {},
    encryptedSource: null,
    sourceEvidence: null,
    availability: null,
    createdAt: new Date("2026-12-22T00:00:00.000Z"),
  };
}

function currentAttributes(
  id: string,
  quality: "WEB-1080p" | "Bluray-1080p",
): ReleaseAttributes {
  return {
    id,
    providerId: "knaben",
    title: `Example.2020.${quality}`,
    mediaIds: ["media-1"],
    identityConfidence: "exact",
    quality,
    codec: "h264",
    audioLanguages: ["en"],
    sizeBytes: 2_000_000_000,
    scoreTags: [],
  };
}

const downloaded = { releaseId: "rel-current" };

function lockReader(
  upgradeLocked: boolean,
  properties: unknown = downloaded,
): UpgradeLockReader {
  return {
    mediaIntent: {
      findUnique: vi.fn(() => Promise.resolve({ upgradeLocked })),
    },
    assetCoverage: {
      findFirst: vi.fn(() =>
        Promise.resolve({ asset: { upgradeLocked, properties } }),
      ),
    },
  };
}

describe("candidateUpgradeAllowed manual grab overrides", () => {
  test("blocks automatic upgrade when upgradeLocked, but allows explicitly selected manual replacement", async () => {
    const current = currentAttributes("rel-current", "WEB-1080p");
    const upgrade = releaseRow("rel-upgrade", "Bluray-1080p");
    const deps = {
      db: lockReader(true),
      readCurrent: () => Promise.resolve(current),
    };

    await expect(
      evaluateCandidateUpgradeAllowed(deps, {
        release: upgrade,
        identity: null,
        profile,
        mediaIds: ["media-1"],
      }),
    ).resolves.toBe(false);

    await expect(
      evaluateCandidateUpgradeAllowed(deps, {
        release: upgrade,
        identity: null,
        profile,
        mediaIds: ["media-1"],
        selectedReleaseId: upgrade.id,
      }),
    ).resolves.toBe(true);
  });

  test("never upgrades a file Media did not download, but allows a manual replacement", async () => {
    const upgrade = releaseRow("rel-upgrade", "Bluray-1080p");
    const input = {
      release: upgrade,
      identity: null,
      profile,
      mediaIds: ["media-1"],
    };
    const deps = {
      db: lockReader(false, { relativePath: "Adopted/Adopted.mkv" }),
      readCurrent: () =>
        Promise.resolve(currentAttributes("rel-current", "WEB-1080p")),
    };

    await expect(evaluateCandidateUpgradeAllowed(deps, input)).resolves.toBe(
      false,
    );
    await expect(
      evaluateCandidateUpgradeAllowed(deps, {
        ...input,
        selectedReleaseId: upgrade.id,
      }),
    ).resolves.toBe(true);
  });

  test("rejects quality-disallowed release unless force=true is passed on manual grab", async () => {
    const current = currentAttributes("rel-current", "Bluray-1080p");
    const rejected = releaseRow("rel-720p", "WEB-720p");
    const deps = {
      db: lockReader(true),
      readCurrent: () => Promise.resolve(current),
    };

    await expect(
      evaluateCandidateUpgradeAllowed(deps, {
        release: rejected,
        identity: null,
        profile,
        mediaIds: ["media-1"],
        selectedReleaseId: rejected.id,
        force: false,
      }),
    ).resolves.toBe(false);

    await expect(
      evaluateCandidateUpgradeAllowed(deps, {
        release: rejected,
        identity: null,
        profile,
        mediaIds: ["media-1"],
        selectedReleaseId: rejected.id,
        force: true,
      }),
    ).resolves.toBe(true);
  });

  test("manual replacement skips missing provenance on adopted assets while enforcing profile rules", async () => {
    const adoptedProps = { relativePath: "Adopted/Adopted.mkv" };
    const readCurrent = vi.fn(
      (_mediaId: string, options?: { allowMissingProvenance?: boolean }) => {
        if (options?.allowMissingProvenance === true)
          return Promise.resolve(null);
        return Promise.reject(
          new Error("Current asset lacks release provenance"),
        );
      },
    );
    const deps = {
      db: lockReader(false, adoptedProps),
      readCurrent,
    };
    const acceptable = releaseRow("rel-web", "WEB-1080p");
    const disallowed = releaseRow("rel-720p", "WEB-720p");

    await expect(
      evaluateCandidateUpgradeAllowed(deps, {
        release: acceptable,
        identity: null,
        profile,
        mediaIds: ["media-1"],
      }),
    ).resolves.toBe(false);
    expect(readCurrent).not.toHaveBeenCalled();

    await expect(
      evaluateCandidateUpgradeAllowed(deps, {
        release: acceptable,
        identity: null,
        profile,
        mediaIds: ["media-1"],
        selectedReleaseId: acceptable.id,
      }),
    ).resolves.toBe(true);
    expect(readCurrent).toHaveBeenCalledWith("media-1", {
      allowMissingProvenance: true,
    });

    await expect(
      evaluateCandidateUpgradeAllowed(deps, {
        release: disallowed,
        identity: null,
        profile,
        mediaIds: ["media-1"],
        selectedReleaseId: disallowed.id,
        force: false,
      }),
    ).resolves.toBe(false);
  });
});
