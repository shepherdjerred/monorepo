import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, test } from "vitest";
import {
  DATA_DRAGON_ASSET_MANIFEST_PATH,
  buildImageOnlySkipEmailContent,
  dataDragonDisallowedChangePaths,
  isAssetManifestSha256OnlyDiff,
  parseGitStatusLine,
  shouldCreateDataDragonPr,
  type GitStatusEntry,
} from "./data-dragon-diff.ts";
import { isAssetManifestSha256OnlyInRepo } from "./data-dragon.ts";
import { runCommand } from "./data-dragon-shell.ts";
import type { DataDragonUpdateInput } from "#shared/data-dragon-types.ts";

function parseStatusLines(lines: string[]): GitStatusEntry[] {
  return lines.map((line) => {
    const parsed = parseGitStatusLine(line);
    if (parsed === undefined) {
      throw new Error(`Expected parsed git status entry for ${line}`);
    }
    return parsed;
  });
}

function parseStatusOutput(output: string): GitStatusEntry[] {
  const entries: GitStatusEntry[] = [];
  for (const line of output.split("\n")) {
    const parsed = parseGitStatusLine(line);
    if (parsed !== undefined) {
      entries.push(parsed);
    }
  }
  return entries;
}

const IMAGE_PATH =
  "packages/scout-for-lol/packages/data/src/data-dragon/assets/img/augment/acceleratingsorcery_large.png";
const JPG_IMAGE_PATH =
  "packages/scout-for-lol/packages/data/src/data-dragon/assets/img/champion-loading/Fiddlesticks_46.jpg";
const ARENA_SVG_SNAPSHOT =
  "packages/scout-for-lol/packages/report/src/html/arena/__snapshots__/1.svg";
const ARENA_HASH_SNAPSHOT =
  "packages/scout-for-lol/packages/report/src/html/arena/__snapshots__/realdata.integration.test.ts.snap";
const RANKED_BANNER_SVG_SNAPSHOT =
  "packages/scout-for-lol/packages/report/src/html/ranked-banner/__snapshots__/banner_solo_victory.svg";
const RANKED_SQUARE_HASH_SNAPSHOT =
  "packages/scout-for-lol/packages/report/src/html/ranked-square/__snapshots__/square.integration.test.ts.snap";
const REPORT_SOURCE_PATH =
  "packages/scout-for-lol/packages/report/src/html/ranked-square/index.tsx";
const DATA_JSON_PATH =
  "packages/scout-for-lol/packages/data/src/data-dragon/assets/champion/Fiddlesticks.json";
const GENERATED_TS_PATH =
  "packages/scout-for-lol/packages/data/src/data-dragon/champion-name-overrides.generated.ts";
describe("parseGitStatusLine", () => {
  test("preserves paths for unstaged modifications", () => {
    expect(parseGitStatusLine(` M ${IMAGE_PATH}`)).toEqual({
      statusCode: " M",
      path: IMAGE_PATH,
      previousPath: undefined,
      kind: "modified",
    });
  });

  test("parses renamed paths", () => {
    expect(
      parseGitStatusLine(
        `R  ${IMAGE_PATH} -> packages/scout-for-lol/packages/data/src/data-dragon/assets/img/augment/new_large.png`,
      ),
    ).toEqual({
      statusCode: "R ",
      path: "packages/scout-for-lol/packages/data/src/data-dragon/assets/img/augment/new_large.png",
      previousPath: IMAGE_PATH,
      kind: "renamed",
    });
  });

  test("rejects trimmed porcelain lines", () => {
    expect(() => parseGitStatusLine(`M ${IMAGE_PATH}`)).toThrow(
      "Unexpected git status line",
    );
  });
});

describe("runCommand", () => {
  test("preserves leading status whitespace when requested", async () => {
    const statusOutput = ` M ${IMAGE_PATH}\n`;

    await expect(
      runCommand(["printf", "%s", statusOutput], {
        cwd: ".",
        trimStdout: false,
      }),
    ).resolves.toBe(statusOutput);
  });
});

describe("shouldCreateDataDragonPr", () => {
  test("skips modified existing images when first porcelain line starts with status-space", () => {
    const changes = parseStatusOutput(
      [` M ${IMAGE_PATH}`, ` M ${ARENA_SVG_SNAPSHOT}`, ""].join("\n"),
    );

    expect(changes).toEqual([
      {
        statusCode: " M",
        path: IMAGE_PATH,
        previousPath: undefined,
        kind: "modified",
      },
      {
        statusCode: " M",
        path: ARENA_SVG_SNAPSHOT,
        previousPath: undefined,
        kind: "modified",
      },
    ]);
    expect(shouldCreateDataDragonPr(changes)).toBe(false);
  });

  test("skips modified existing raster images", () => {
    const changes = parseStatusLines([
      ` M ${IMAGE_PATH}`,
      ` M ${JPG_IMAGE_PATH}`,
    ]);

    expect(shouldCreateDataDragonPr(changes)).toBe(false);
  });

  test("skips modified existing images plus generated arena visual snapshots", () => {
    const changes = parseStatusLines([
      ` M ${IMAGE_PATH}`,
      ` M ${ARENA_SVG_SNAPSHOT}`,
      ` M ${ARENA_HASH_SNAPSHOT}`,
    ]);

    expect(shouldCreateDataDragonPr(changes)).toBe(false);
  });

  test("skips modified existing images plus generated ranked visual snapshots", () => {
    const changes = parseStatusLines([
      ` M ${IMAGE_PATH}`,
      ` M ${RANKED_BANNER_SVG_SNAPSHOT}`,
      ` M ${RANKED_SQUARE_HASH_SNAPSHOT}`,
    ]);

    expect(shouldCreateDataDragonPr(changes)).toBe(false);
  });

  test("creates a PR for an added ranked visual snapshot", () => {
    const changes = parseStatusLines([`A  ${RANKED_BANNER_SVG_SNAPSHOT}`]);

    expect(shouldCreateDataDragonPr(changes)).toBe(true);
  });

  test("creates a PR for added images", () => {
    const changes = parseStatusLines([`A  ${IMAGE_PATH}`]);

    expect(shouldCreateDataDragonPr(changes)).toBe(true);
  });

  test("creates a PR for deleted images", () => {
    const changes = parseStatusLines([` D ${IMAGE_PATH}`]);

    expect(shouldCreateDataDragonPr(changes)).toBe(true);
  });

  test("creates a PR for renamed images", () => {
    const changes = parseStatusLines([
      `R  ${IMAGE_PATH} -> packages/scout-for-lol/packages/data/src/data-dragon/assets/img/augment/new_large.png`,
    ]);

    expect(shouldCreateDataDragonPr(changes)).toBe(true);
  });

  test("creates a PR for untracked images", () => {
    const changes = parseStatusLines([`?? ${IMAGE_PATH}`]);

    expect(shouldCreateDataDragonPr(changes)).toBe(true);
  });

  test("creates a PR for JSON data changes", () => {
    const changes = parseStatusLines([` M ${DATA_JSON_PATH}`]);

    expect(shouldCreateDataDragonPr(changes)).toBe(true);
  });

  test("creates a PR for TypeScript generated data changes", () => {
    const changes = parseStatusLines([` M ${GENERATED_TS_PATH}`]);

    expect(shouldCreateDataDragonPr(changes)).toBe(true);
  });

  test("creates a PR for mixed image and JSON changes", () => {
    const changes = parseStatusLines([
      ` M ${IMAGE_PATH}`,
      ` M ${DATA_JSON_PATH}`,
    ]);

    expect(shouldCreateDataDragonPr(changes)).toBe(true);
  });

  test("skips modified images plus sha256-only asset manifest and visual snapshots", () => {
    const changes = parseStatusLines([
      ` M ${IMAGE_PATH}`,
      ` M ${JPG_IMAGE_PATH}`,
      ` M ${DATA_DRAGON_ASSET_MANIFEST_PATH}`,
      ` M ${ARENA_SVG_SNAPSHOT}`,
    ]);

    expect(
      shouldCreateDataDragonPr(changes, { assetManifestSha256Only: true }),
    ).toBe(false);
  });

  test("creates a PR for modified asset manifest when sha256-only is false or omitted", () => {
    const changes = parseStatusLines([
      ` M ${IMAGE_PATH}`,
      ` M ${DATA_DRAGON_ASSET_MANIFEST_PATH}`,
    ]);

    expect(shouldCreateDataDragonPr(changes)).toBe(true);
    expect(
      shouldCreateDataDragonPr(changes, { assetManifestSha256Only: false }),
    ).toBe(true);
  });

  test("creates a PR for mixed image, sha256-only manifest, and JSON data changes", () => {
    const changes = parseStatusLines([
      ` M ${IMAGE_PATH}`,
      ` M ${DATA_DRAGON_ASSET_MANIFEST_PATH}`,
      ` M ${DATA_JSON_PATH}`,
    ]);

    expect(
      shouldCreateDataDragonPr(changes, { assetManifestSha256Only: true }),
    ).toBe(true);
  });
});

function manifestJson(
  overrides: {
    version?: number;
    sourceVersion?: string;
    augmentSha?: string;
    augmentWidth?: number;
    augmentHeight?: number;
    augmentExtra?: string;
    loadingSha?: string;
    includeLoading?: boolean;
  } = {},
): string {
  const augmentEntry: Record<string, unknown> = {
    kind: "augment",
    canonicalId: "acceleratingsorcery_large",
    mimeType: "image/png",
    width: overrides.augmentWidth ?? 64,
    height: overrides.augmentHeight ?? 64,
    relativePath: "img/augment/acceleratingsorcery_large.png",
    sha256:
      overrides.augmentSha ??
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  };
  if (overrides.augmentExtra !== undefined) {
    augmentEntry["extra"] = overrides.augmentExtra;
  }
  const assets: Record<string, unknown>[] = [augmentEntry];
  if (overrides.includeLoading ?? true) {
    assets.push({
      kind: "champion-loading",
      canonicalId: "Fiddlesticks_46",
      mimeType: "image/jpeg",
      width: 308,
      height: 560,
      relativePath: "img/champion-loading/Fiddlesticks_46.jpg",
      sha256:
        overrides.loadingSha ??
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
  }
  return JSON.stringify(
    {
      version: overrides.version ?? 1,
      sourceVersion: overrides.sourceVersion ?? "16.23.1",
      assets,
    },
    undefined,
    2,
  );
}

describe("isAssetManifestSha256OnlyDiff", () => {
  const newAugmentSha =
    "1111111111111111111111111111111111111111111111111111111111111111";
  const newLoadingSha =
    "2222222222222222222222222222222222222222222222222222222222222222";

  test("returns true when only sha256 changes for modified raster images", () => {
    expect(
      isAssetManifestSha256OnlyDiff({
        beforeText: manifestJson(),
        afterText: manifestJson({ augmentSha: newAugmentSha }),
        modifiedRasterImagePaths: new Set([IMAGE_PATH]),
      }),
    ).toBe(true);
  });

  test("returns false when a sha256 changes for an unmodified image", () => {
    expect(
      isAssetManifestSha256OnlyDiff({
        beforeText: manifestJson(),
        afterText: manifestJson({
          augmentSha: newAugmentSha,
          loadingSha: newLoadingSha,
        }),
        modifiedRasterImagePaths: new Set([IMAGE_PATH]),
      }),
    ).toBe(false);
  });

  test("returns false when dimensions, sourceVersion, asset count, or schema change", () => {
    const beforeText = manifestJson();
    const modifiedImages = new Set([IMAGE_PATH]);

    expect(
      isAssetManifestSha256OnlyDiff({
        beforeText,
        afterText: manifestJson({ sourceVersion: "16.24.1" }),
        modifiedRasterImagePaths: modifiedImages,
      }),
    ).toBe(false);

    expect(
      isAssetManifestSha256OnlyDiff({
        beforeText,
        afterText: manifestJson({
          augmentSha: newAugmentSha,
          augmentWidth: 128,
          augmentHeight: 128,
        }),
        modifiedRasterImagePaths: modifiedImages,
      }),
    ).toBe(false);

    expect(
      isAssetManifestSha256OnlyDiff({
        beforeText,
        afterText: manifestJson({
          augmentSha: newAugmentSha,
          augmentExtra: "new-field",
        }),
        modifiedRasterImagePaths: modifiedImages,
      }),
    ).toBe(false);

    expect(
      isAssetManifestSha256OnlyDiff({
        beforeText,
        afterText: manifestJson({
          augmentSha: newAugmentSha,
          includeLoading: false,
        }),
        modifiedRasterImagePaths: modifiedImages,
      }),
    ).toBe(false);

    expect(
      isAssetManifestSha256OnlyDiff({
        beforeText,
        afterText: "{not json",
        modifiedRasterImagePaths: modifiedImages,
      }),
    ).toBe(false);

    expect(
      isAssetManifestSha256OnlyDiff({
        beforeText,
        afterText: beforeText,
        modifiedRasterImagePaths: new Set(),
      }),
    ).toBe(false);
  });
});

describe("isAssetManifestSha256OnlyInRepo", () => {
  test("detects sha256-only manifest updates against HEAD in a git worktree", async () => {
    const repoDir = await mkdtemp(`${tmpdir()}/data-dragon-manifest-`);
    try {
      await runCommand(["git", "init"], { cwd: repoDir });
      await runCommand(["git", "config", "user.email", "test@sjer.red"], {
        cwd: repoDir,
      });
      await runCommand(["git", "config", "user.name", "Test"], {
        cwd: repoDir,
      });

      const imageDir = `${repoDir}/packages/scout-for-lol/packages/data/src/data-dragon/assets/img/augment`;
      await mkdir(imageDir, { recursive: true });
      await Bun.write(`${repoDir}/${IMAGE_PATH}`, "png-v1");
      await Bun.write(
        `${repoDir}/${DATA_DRAGON_ASSET_MANIFEST_PATH}`,
        manifestJson(),
      );
      await runCommand(["git", "add", "."], { cwd: repoDir });
      await runCommand(["git", "commit", "-m", "initial"], { cwd: repoDir });

      // Simulate CDN image-byte churn + manifest sha256 update
      await Bun.write(`${repoDir}/${IMAGE_PATH}`, "png-v2");
      await Bun.write(
        `${repoDir}/${DATA_DRAGON_ASSET_MANIFEST_PATH}`,
        manifestJson({
          augmentSha:
            "1111111111111111111111111111111111111111111111111111111111111111",
        }),
      );

      const changes = parseStatusLines([
        ` M ${IMAGE_PATH}`,
        ` M ${DATA_DRAGON_ASSET_MANIFEST_PATH}`,
      ]);
      const sha256Only = await isAssetManifestSha256OnlyInRepo(
        repoDir,
        changes,
      );
      expect(sha256Only).toBe(true);
      expect(
        shouldCreateDataDragonPr(changes, {
          assetManifestSha256Only: sha256Only,
        }),
      ).toBe(false);

      // Now also bump sourceVersion: must fail closed and open a PR
      await Bun.write(
        `${repoDir}/${DATA_DRAGON_ASSET_MANIFEST_PATH}`,
        manifestJson({ sourceVersion: "16.24.1" }),
      );
      const afterVersionBump = await isAssetManifestSha256OnlyInRepo(
        repoDir,
        changes,
      );
      expect(afterVersionBump).toBe(false);
      expect(
        shouldCreateDataDragonPr(changes, {
          assetManifestSha256Only: afterVersionBump,
        }),
      ).toBe(true);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});

describe("dataDragonDisallowedChangePaths", () => {
  test("allows generated data and every report HTML snapshot directory", () => {
    const changes = parseStatusLines([
      ` M ${DATA_JSON_PATH}`,
      ` M ${ARENA_SVG_SNAPSHOT}`,
      ` M ${RANKED_BANNER_SVG_SNAPSHOT}`,
      ` M ${RANKED_SQUARE_HASH_SNAPSHOT}`,
    ]);

    expect(dataDragonDisallowedChangePaths(changes)).toEqual([]);
  });

  test("rejects report source changes even though the staging root is broad", () => {
    const changes = parseStatusLines([` M ${REPORT_SOURCE_PATH}`]);

    expect(dataDragonDisallowedChangePaths(changes)).toEqual([
      REPORT_SOURCE_PATH,
    ]);
  });

  test("rejects both current and previous disallowed rename paths", () => {
    const previousPath = "packages/temporal/src/old.ts";
    const currentPath = "packages/temporal/src/new.ts";
    const changes = parseStatusLines([`R  ${previousPath} -> ${currentPath}`]);

    expect(dataDragonDisallowedChangePaths(changes)).toEqual([
      currentPath,
      previousPath,
    ]);
  });
});

describe("buildImageOnlySkipEmailContent", () => {
  test("builds the expected outbound mail message content", () => {
    const input: DataDragonUpdateInput = {
      mode: "weekly-refresh",
      currentVersion: "16.10.1",
      latestVersion: "16.10.1",
      updateRequired: false,
    };

    const content = buildImageOnlySkipEmailContent(input, 214);

    expect(content.subject).toBe(
      "Scout Data Dragon refresh skipped: image-only changes",
    );
    expect(content.tag).toBe("scout-data-dragon");
    expect(content.htmlBody).toContain("Mode: weekly-refresh");
    expect(content.htmlBody).toContain("Current version: 16.10.1");
    expect(content.htmlBody).toContain("Latest version: 16.10.1");
    expect(content.htmlBody).toContain("Changed files: 214");
    expect(content.htmlBody).toContain("did not create a PR");
  });
});
