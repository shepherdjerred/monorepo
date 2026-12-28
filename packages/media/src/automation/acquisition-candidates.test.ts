import { describe, expect, test, vi } from "vitest";
import type { UpgradeLockReader } from "./variants/acquisition-filter.ts";
import { assessFeedCandidateWithGuard } from "./acquisition-candidates.ts";
import { currentRelease } from "./acquisition-management/current-quality.ts";

function lockReader(input: {
  intentLocked?: boolean;
  asset: { upgradeLocked: boolean; properties: unknown } | null;
}): UpgradeLockReader {
  return {
    mediaIntent: {
      findUnique: vi.fn(() =>
        Promise.resolve({ upgradeLocked: input.intentLocked ?? false }),
      ),
    },
    assetCoverage: {
      findFirst: vi.fn(() =>
        Promise.resolve(input.asset === null ? null : { asset: input.asset }),
      ),
    },
  };
}

function currentReleaseDb(input: {
  properties: unknown;
  release?: {
    id: string;
    providerId: string;
    title: string;
    attributes: unknown;
  };
}): Parameters<typeof currentRelease>[0]["db"] {
  return {
    applicationEvent: {
      findUnique: vi.fn(() => Promise.resolve(null)),
    },
    assetCoverage: {
      findFirst: vi.fn(() =>
        Promise.resolve({
          asset: {
            id: "asset-1",
            version: 0,
            checksum: null,
            properties: input.properties,
            coverage: [],
          },
        }),
      ),
    },
    releaseCandidate: {
      findUniqueOrThrow: vi.fn(() => {
        if (input.release === undefined)
          return Promise.reject(new Error("Release not found"));
        return Promise.resolve(input.release);
      }),
    },
  };
}

describe("feed candidate guard and currentRelease provenance", () => {
  test("feed matching skips adopted assets without releaseId or with null properties without throwing", async () => {
    const assess = vi.fn(() =>
      Promise.reject(new Error("should not assess upgrade-locked media")),
    );

    await expect(
      assessFeedCandidateWithGuard(
        {
          db: lockReader({
            asset: {
              upgradeLocked: false,
              properties: { relativePath: "Movies/Adopted (2020)/Adopted.mkv" },
            },
          }),
          assess,
        },
        "media-adopted",
      ),
    ).resolves.toBeNull();

    await expect(
      assessFeedCandidateWithGuard(
        {
          db: lockReader({
            asset: { upgradeLocked: false, properties: null },
          }),
          assess,
        },
        "media-null-props",
      ),
    ).resolves.toBeNull();

    await expect(
      assessFeedCandidateWithGuard(
        {
          db: lockReader({
            intentLocked: true,
            asset: {
              upgradeLocked: false,
              properties: { releaseId: "rel-1" },
            },
          }),
          assess,
        },
        "media-locked",
      ),
    ).resolves.toBeNull();

    expect(assess).not.toHaveBeenCalled();

    const okAssess = vi.fn(() => Promise.resolve({ id: "cand-1" }));
    await expect(
      assessFeedCandidateWithGuard(
        {
          db: lockReader({
            asset: {
              upgradeLocked: false,
              properties: { releaseId: "rel-1" },
            },
          }),
          assess: okAssess,
        },
        "media-downloaded",
      ),
    ).resolves.toEqual({ id: "cand-1" });
    expect(okAssess).toHaveBeenCalledTimes(1);
  });

  test("currentRelease throws on missing provenance by default, but returns null when explicitly allowed", async () => {
    const adoptedDb = currentReleaseDb({
      properties: { relativePath: "Movies/Adopted (2020)/Adopted.mkv" },
    });
    const nullPropsDb = currentReleaseDb({ properties: null });

    await expect(currentRelease({ db: adoptedDb }, "media-1")).rejects.toThrow(
      "Current asset lacks release provenance",
    );
    await expect(
      currentRelease({ db: nullPropsDb }, "media-1"),
    ).rejects.toThrow("Current asset lacks release provenance");

    await expect(
      currentRelease({ db: adoptedDb }, "media-1", {
        allowMissingProvenance: true,
      }),
    ).resolves.toBeNull();
    await expect(
      currentRelease({ db: nullPropsDb }, "media-1", {
        allowMissingProvenance: true,
      }),
    ).resolves.toBeNull();

    const downloadedDb = currentReleaseDb({
      properties: { releaseId: "rel-current" },
      release: {
        id: "rel-current",
        providerId: "knaben",
        title: "Example.2020.1080p.WEB-DL",
        attributes: {
          sizeBytes: 2_000_000_000,
          quality: "WEB-1080p",
          codec: "h264",
          audioLanguages: ["en"],
          scoreTags: [],
          identityConfidence: "exact",
          mediaIds: ["media-1"],
        },
      },
    });
    await expect(
      currentRelease({ db: downloadedDb }, "media-1", {
        allowMissingProvenance: true,
      }),
    ).resolves.toMatchObject({ id: "rel-current", quality: "WEB-1080p" });
  });
});
