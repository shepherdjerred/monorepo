import { describe, expect, test, vi } from "vitest";
import type { ReleaseAttributes } from "#shared/contract.ts";
import { FileGuardError } from "#automation/files/types.ts";
import { assertMeasuredUpgrade } from "./guard.ts";

const profileRules = {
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

function measuredRelease(
  id: string,
  quality: "WEB-720p" | "WEB-1080p" | "Bluray-1080p",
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

function guardDb(input: {
  assetProperties: unknown;
  reservation?: {
    releaseId: string;
    operationId: string;
    coordinatorOperationId?: string | null;
  } | null;
  operations?: { kind: string; payload: unknown }[];
}): Parameters<typeof assertMeasuredUpgrade>[0] {
  return {
    applicationEvent: {
      findUnique: vi.fn(() => Promise.resolve(null)),
    },
    mediaIntent: {
      findUniqueOrThrow: vi.fn(() =>
        Promise.resolve({
          profile: {
            id: "profile-1080p",
            version: 3,
            rules: profileRules,
          },
        }),
      ),
    },
    assetCoverage: {
      findMany: vi.fn(() =>
        Promise.resolve([
          {
            assetId: "asset-existing",
            asset: {
              id: "asset-existing",
              version: 0,
              checksum: null,
              properties: input.assetProperties,
              coverage: [],
            },
          },
        ]),
      ),
    },
    acquisitionReservation: {
      findUnique: vi.fn(() =>
        Promise.resolve(
          input.reservation == null
            ? null
            : {
                attempt: {
                  releaseId: input.reservation.releaseId,
                  operationId: input.reservation.operationId,
                  coordinatorOperationId:
                    input.reservation.coordinatorOperationId ?? null,
                },
              },
        ),
      ),
    },
    operation: {
      findMany: vi.fn(() => Promise.resolve(input.operations ?? [])),
    },
  };
}

describe("assertMeasuredUpgrade manual replacement of adopted assets", () => {
  test("allows explicit acquire_release or manualGrab replacement of an adopted asset without release provenance", async () => {
    const candidate = measuredRelease("rel-new", "WEB-1080p");

    const selectReleaseDb = guardDb({
      assetProperties: { relativePath: "Movies/Adopted (2020)/Adopted.mkv" },
      reservation: { releaseId: candidate.id, operationId: "op-select" },
      operations: [
        { kind: "acquire_release", payload: { releaseId: candidate.id } },
      ],
    });
    await expect(
      assertMeasuredUpgrade(selectReleaseDb, candidate, ["media-1"]),
    ).resolves.toEqual({
      profileVersions: { "media-1": 3 },
      qualityFallbackReasons: [],
    });

    const manualGrabDb = guardDb({
      assetProperties: null,
      reservation: { releaseId: candidate.id, operationId: "op-grab" },
      operations: [
        {
          kind: "reconcile_media",
          payload: { releaseId: candidate.id, manualGrab: true },
        },
      ],
    });
    await expect(
      assertMeasuredUpgrade(manualGrabDb, candidate, ["media-1"]),
    ).resolves.toEqual({
      profileVersions: { "media-1": 3 },
      qualityFallbackReasons: [],
    });

    const disallowed = measuredRelease("rel-720p", "WEB-720p");
    const disallowedDb = guardDb({
      assetProperties: { relativePath: "Movies/Adopted (2020)/Adopted.mkv" },
      reservation: { releaseId: disallowed.id, operationId: "op-select" },
      operations: [
        { kind: "acquire_release", payload: { releaseId: disallowed.id } },
      ],
    });
    await expect(
      assertMeasuredUpgrade(disallowedDb, disallowed, ["media-1"]),
    ).rejects.toThrow(FileGuardError);
  });

  test("keeps automatic upgrades and corrupt Media-downloaded provenance strictly protected", async () => {
    const candidate = measuredRelease("rel-new", "Bluray-1080p");

    const automaticDb = guardDb({
      assetProperties: { relativePath: "Movies/Adopted (2020)/Adopted.mkv" },
      reservation: { releaseId: candidate.id, operationId: "op-auto" },
      operations: [
        { kind: "reconcile_media", payload: { releaseId: candidate.id } },
      ],
    });
    await expect(
      assertMeasuredUpgrade(automaticDb, candidate, ["media-1"]),
    ).rejects.toThrow();

    const corruptDownloadedDb = guardDb({
      assetProperties: { releaseId: "rel-old" },
      reservation: { releaseId: candidate.id, operationId: "op-select" },
      operations: [
        { kind: "acquire_release", payload: { releaseId: candidate.id } },
      ],
    });
    await expect(
      assertMeasuredUpgrade(corruptDownloadedDb, candidate, ["media-1"]),
    ).rejects.toThrow();

    const downgrade = measuredRelease("rel-web", "WEB-1080p");
    const downloadedDb = guardDb({
      assetProperties: {
        ...measuredRelease("rel-prev", "Bluray-1080p"),
        releaseId: "rel-prev",
      },
      reservation: { releaseId: downgrade.id, operationId: "op-select" },
      operations: [
        { kind: "acquire_release", payload: { releaseId: downgrade.id } },
      ],
    });
    await expect(
      assertMeasuredUpgrade(downloadedDb, downgrade, ["media-1"]),
    ).rejects.toThrow(FileGuardError);
  });
});
