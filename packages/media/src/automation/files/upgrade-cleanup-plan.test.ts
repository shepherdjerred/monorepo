import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SubtitleAsset } from "#generated/prisma/client.ts";
import { FileOperations } from "#filesystem/operations.ts";
import { createTempMediaRoots } from "#filesystem/fixtures/temp-roots.ts";
import { deriveUpgradeCleanupPlan } from "./upgrade-cleanup-plan.ts";
import { FileGuardError } from "./types.ts";

const hashOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

const OLD_VIDEO_SHA = hashOf("The.Paper.Lantern.2024.1080p.WEB-DL.HEVC.ENG");
const NEW_VIDEO_SHA = hashOf(
  "The.Paper.Lantern.2024.1080p.WEB-DL.HEVC.ENG.PROPER",
);
const SUB_SHA = hashOf("1\n00:00:01,000 --> 00:00:02,000\nLantern\n");
const CONTROL_ROOT = "/srv/movies/control";

function makeSubtitle(overrides: Partial<SubtitleAsset> = {}): SubtitleAsset {
  return {
    id: "sub-1",
    assetId: "asset-old",
    language: "en",
    providerId: "opensubtitles",
    provenance: {},
    matchingEvidence: {},
    content: null,
    path: `${CONTROL_ROOT}/quarantine/sub-quarantine-1`,
    state: "superseded",
    qualityStatus: "verified",
    storageKind: "sidecar",
    checksum: SUB_SHA,
    videoChecksum: OLD_VIDEO_SHA,
    videoVersion: 2,
    forced: false,
    hearingImpaired: false,
    streamIndex: null,
    codec: null,
    version: 1,
    createdAt: new Date(0),
    ...overrides,
  };
}

type PlanInput = Parameters<typeof deriveUpgradeCleanupPlan>[0];

function makeBaseInput(): PlanInput {
  return {
    controlRoot: CONTROL_ROOT,
    asset: {
      owned: true,
      state: "superseded",
      checksum: OLD_VIDEO_SHA,
      version: 2,
      path: `${CONTROL_ROOT}/rollback/import-old-1`,
      coverage: [{ mediaId: "media-b", media: { kind: "movie" } }],
      subtitles: [makeSubtitle()],
    },
    successor: {
      owned: true,
      state: "published",
      checksum: NEW_VIDEO_SHA,
    },
  };
}

describe("deriveUpgradeCleanupPlan destructive decision guards", () => {
  it("derives movie and episode cleanup plans with sorted mediaIds and ignores embedded subtitles", () => {
    const base = makeBaseInput();
    const embedded = makeSubtitle({
      id: "sub-emb",
      storageKind: "embedded",
      path: null,
      checksum: null,
      streamIndex: 2,
      codec: "subrip",
    });
    const moviePlan = deriveUpgradeCleanupPlan({
      ...base,
      asset: {
        ...base.asset,
        coverage: [
          { mediaId: "media-z", media: { kind: "movie" } },
          { mediaId: "media-a", media: { kind: "movie" } },
        ],
        subtitles: [makeSubtitle(), embedded],
      },
    });
    expect(moviePlan).toEqual({
      libraryKind: "movies",
      assetVersion: 2,
      successorChecksum: NEW_VIDEO_SHA,
      mediaIds: ["media-a", "media-z"],
      files: [
        {
          location: "rollback",
          id: "import-old-1",
          path: `${CONTROL_ROOT}/rollback/import-old-1`,
          checksum: OLD_VIDEO_SHA,
          subtitleId: null,
        },
        {
          location: "quarantine",
          id: "sub-quarantine-1",
          path: `${CONTROL_ROOT}/quarantine/sub-quarantine-1`,
          checksum: SUB_SHA,
          subtitleId: "sub-1",
        },
      ],
    });

    const episodePlan = deriveUpgradeCleanupPlan({
      ...base,
      asset: {
        ...base.asset,
        coverage: [{ mediaId: "ep-1", media: { kind: "episode" } }],
        subtitles: [],
      },
      successor: { ...base.successor, state: "superseded" },
    });
    expect(episodePlan.libraryKind).toBe("tv");
    expect(episodePlan.files).toHaveLength(1);
  });

  it("rejects unowned, non-superseded, or unverified assets and successors", () => {
    const cases: (() => PlanInput)[] = [
      () => {
        const input = makeBaseInput();
        input.asset.owned = false;
        return input;
      },
      () => {
        const input = makeBaseInput();
        input.asset.state = "published";
        return input;
      },
      () => {
        const input = makeBaseInput();
        input.asset.checksum = null;
        return input;
      },
      () => {
        const input = makeBaseInput();
        input.successor.owned = false;
        return input;
      },
      () => {
        const input = makeBaseInput();
        input.successor.state = "quarantined";
        return input;
      },
      () => {
        const input = makeBaseInput();
        input.successor.checksum = null;
        return input;
      },
    ];
    for (const makeCase of cases) {
      expect(() => deriveUpgradeCleanupPlan(makeCase())).toThrow(
        FileGuardError,
      );
      expect(() => deriveUpgradeCleanupPlan(makeCase())).toThrow(
        "cleanup_ownership_changed",
      );
    }
  });

  it("rejects unknown or empty media coverage kinds", () => {
    const emptyCoverage = makeBaseInput();
    emptyCoverage.asset.coverage = [];
    expect(() => deriveUpgradeCleanupPlan(emptyCoverage)).toThrow(
      "cleanup_coverage_unknown",
    );

    const seriesCoverage = makeBaseInput();
    seriesCoverage.asset.coverage = [
      { mediaId: "show-1", media: { kind: "series" } },
    ];
    expect(() => deriveUpgradeCleanupPlan(seriesCoverage)).toThrow(
      "cleanup_coverage_unknown",
    );
  });

  it("rejects rollback or quarantine paths that escape control directories", () => {
    const traversal = makeBaseInput();
    traversal.asset.path = `${CONTROL_ROOT}/rollback/../library/Paper.mkv`;
    expect(() => deriveUpgradeCleanupPlan(traversal)).toThrow(
      "cleanup_path_unowned",
    );

    const nested = makeBaseInput();
    nested.asset.path = `${CONTROL_ROOT}/rollback/nested/import-old-1`;
    expect(() => deriveUpgradeCleanupPlan(nested)).toThrow(
      "cleanup_path_unowned",
    );

    const badSidecarPath = makeBaseInput();
    badSidecarPath.asset.subtitles = [
      makeSubtitle({ path: "/srv/movies/library/Paper.en.srt" }),
    ];
    expect(() => deriveUpgradeCleanupPlan(badSidecarPath)).toThrow(
      "cleanup_path_unowned",
    );
  });

  it("rejects referenced, unowned, or checksum-unproven subtitle sidecars", () => {
    const installedSub = makeBaseInput();
    installedSub.asset.subtitles = [makeSubtitle({ state: "installed" })];
    expect(() => deriveUpgradeCleanupPlan(installedSub)).toThrow(
      "cleanup_sidecar_referenced",
    );

    const badChecksumSub = makeBaseInput();
    badChecksumSub.asset.subtitles = [makeSubtitle({ checksum: "not-a-sha" })];
    expect(() => deriveUpgradeCleanupPlan(badChecksumSub)).toThrow(
      "cleanup_sidecar_unproven",
    );

    const mismatchedVideoSub = makeBaseInput();
    mismatchedVideoSub.asset.subtitles = [
      makeSubtitle({ videoChecksum: NEW_VIDEO_SHA }),
    ];
    expect(() => deriveUpgradeCleanupPlan(mismatchedVideoSub)).toThrow(
      "subtitle_ownership_unconfirmed",
    );
  });
});

describe("deriveUpgradeCleanupPlan temp-roots rollback purge", () => {
  it("purges only the planned superseded rollback and quarantine files on temp roots", async () => {
    const dirs: string[] = [];
    const { directory, roots } = await createTempMediaRoots(
      "media-upgrade-cleanup-",
      dirs,
    );
    try {
      const oldBytes = "old-1080p-webdl-bytes";
      const newBytes = "new-1080p-proper-bytes";
      const subBytes = "old-sub-bytes";
      const unrelatedRollbackBytes = "unrelated-rollback-bytes";

      const oldVideoPath = path.join(roots.control, "rollback/import-old-1");
      const oldSubPath = path.join(roots.control, "quarantine/sub-old-1");
      const unrelatedRollbackPath = path.join(
        roots.control,
        "rollback/import-other-2",
      );
      const publishedSuccessorPath = path.join(
        roots.library,
        "The Paper Lantern (2024)/The Paper Lantern (2024).mkv",
      );

      await mkdir(path.dirname(oldVideoPath), { recursive: true });
      await mkdir(path.dirname(oldSubPath), { recursive: true });
      await mkdir(path.dirname(publishedSuccessorPath), { recursive: true });
      await writeFile(oldVideoPath, oldBytes);
      await writeFile(oldSubPath, subBytes);
      await writeFile(unrelatedRollbackPath, unrelatedRollbackBytes);
      await writeFile(publishedSuccessorPath, newBytes);

      const oldSha = hashOf(oldBytes);
      const newSha = hashOf(newBytes);
      const subSha = hashOf(subBytes);

      const plan = deriveUpgradeCleanupPlan({
        controlRoot: roots.control,
        asset: {
          owned: true,
          state: "superseded",
          checksum: oldSha,
          version: 2,
          path: oldVideoPath,
          coverage: [{ mediaId: "lantern", media: { kind: "movie" } }],
          subtitles: [
            makeSubtitle({
              id: "sub-old-1",
              path: oldSubPath,
              checksum: subSha,
              videoChecksum: oldSha,
              videoVersion: 2,
            }),
          ],
        },
        successor: {
          owned: true,
          state: "published",
          checksum: newSha,
        },
      });

      const ops = new FileOperations(roots, {
        authorize: () => Promise.resolve(),
        minimumFreeBytes: 0,
      });
      for (const file of plan.files) {
        await ops.purge({
          operationId: `upgrade-purge-1-${file.id}`,
          quarantineId: file.id,
          sha256: file.checksum,
          location: file.location,
        });
      }

      await expect(access(oldVideoPath)).rejects.toThrow();
      await expect(access(oldSubPath)).rejects.toThrow();
      expect(await readFile(publishedSuccessorPath, "utf8")).toBe(newBytes);
      expect(await readFile(unrelatedRollbackPath, "utf8")).toBe(
        unrelatedRollbackBytes,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
