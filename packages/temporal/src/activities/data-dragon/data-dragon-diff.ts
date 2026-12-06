import { z } from "zod/v4";
import type { DataDragonUpdateInput } from "#shared/data-dragon-types.ts";

const SCOUT_ROOT = "packages/scout-for-lol";
const DATA_PACKAGE_ROOT = `${SCOUT_ROOT}/packages/data`;
const DATA_DRAGON_GENERATED_ROOT = `${DATA_PACKAGE_ROOT}/src/data-dragon`;
const DATA_DRAGON_ASSETS_ROOT = `${DATA_DRAGON_GENERATED_ROOT}/assets`;
export const DATA_DRAGON_ASSET_MANIFEST_PATH = `${DATA_DRAGON_ASSETS_ROOT}/manifest.json`;
const PATCH_NOTES_ARCHIVE_ROOT = `${DATA_PACKAGE_ROOT}/patch-notes-archive`;
const BACKEND_SNAPSHOT_ROOT = `${SCOUT_ROOT}/packages/backend/src/league/model/__tests__/__snapshots__`;
const REPORT_DATA_DRAGON_SNAPSHOT_ROOT = `${SCOUT_ROOT}/packages/report/src/dataDragon/__snapshots__`;
const REPORT_HTML_ROOT = `${SCOUT_ROOT}/packages/report/src/html`;
const CHANGELOG_PATH = `${SCOUT_ROOT}/packages/frontend/src/data/changelog.tsx`;
const DATA_DRAGON_IMAGE_ASSETS_ROOT = `${DATA_DRAGON_ASSETS_ROOT}/img/`;
const RASTER_IMAGE_EXTENSIONS = new Set([
  ".gif",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
]);
const ARENA_VISUAL_SNAPSHOT_EXTENSIONS = new Set([".snap", ".svg"]);
const IMAGE_ONLY_SKIP_EMAIL_SUBJECT =
  "Scout Data Dragon refresh skipped: image-only changes";
const DATA_DRAGON_EMAIL_TAG = "scout-data-dragon";

export const DATA_DRAGON_GENERATED_PATHS = [
  DATA_DRAGON_GENERATED_ROOT,
  PATCH_NOTES_ARCHIVE_ROOT,
  BACKEND_SNAPSHOT_ROOT,
  REPORT_DATA_DRAGON_SNAPSHOT_ROOT,
  // Stage the report HTML root only after dataDragonDisallowedChangePaths has
  // verified that every change beneath it is inside a __snapshots__ directory.
  // This covers future report designs without permitting source edits.
  REPORT_HTML_ROOT,
  CHANGELOG_PATH,
];

export type GitChangeKind =
  | "added"
  | "copied"
  | "deleted"
  | "modified"
  | "renamed"
  | "untracked"
  | "other";

export type GitStatusEntry = {
  statusCode: string;
  path: string;
  previousPath: string | undefined;
  kind: GitChangeKind;
};

export type DataDragonSkipEmailContent = {
  subject: string;
  htmlBody: string;
  tag: string;
};

function gitChangeKind(statusCode: string): GitChangeKind {
  if (statusCode === "??") {
    return "untracked";
  }
  if (statusCode.includes("R")) {
    return "renamed";
  }
  if (statusCode.includes("C")) {
    return "copied";
  }
  if (statusCode.includes("A")) {
    return "added";
  }
  if (statusCode.includes("D")) {
    return "deleted";
  }
  return statusCode.includes("M") ? "modified" : "other";
}

export function parseGitStatusLine(line: string): GitStatusEntry | undefined {
  if (line === "") {
    return undefined;
  }
  if (line.length < 4 || line[2] !== " ") {
    throw new Error(`Unexpected git status line: ${JSON.stringify(line)}`);
  }

  const statusCode = line.slice(0, 2);
  const rawPath = line.slice(3);
  const kind = gitChangeKind(statusCode);
  if (kind !== "renamed" && kind !== "copied") {
    return {
      statusCode,
      path: rawPath,
      previousPath: undefined,
      kind,
    };
  }

  const renameSeparator = " -> ";
  const separatorIndex = rawPath.lastIndexOf(renameSeparator);
  if (separatorIndex === -1) {
    return {
      statusCode,
      path: rawPath,
      previousPath: undefined,
      kind,
    };
  }

  return {
    statusCode,
    path: rawPath.slice(separatorIndex + renameSeparator.length),
    previousPath: rawPath.slice(0, separatorIndex),
    kind,
  };
}

function fileExtension(path: string): string {
  const dotIndex = path.lastIndexOf(".");
  return dotIndex === -1 ? "" : path.slice(dotIndex).toLowerCase();
}

function isWithinDirectory(path: string, directory: string): boolean {
  return path === directory || path.startsWith(`${directory}/`);
}

function isReportHtmlSnapshotPath(path: string): boolean {
  return (
    isWithinDirectory(path, REPORT_HTML_ROOT) &&
    path.includes("/__snapshots__/")
  );
}

function isAllowedDataDragonGeneratedPath(path: string): boolean {
  return (
    isWithinDirectory(path, DATA_DRAGON_GENERATED_ROOT) ||
    isWithinDirectory(path, PATCH_NOTES_ARCHIVE_ROOT) ||
    isWithinDirectory(path, BACKEND_SNAPSHOT_ROOT) ||
    isWithinDirectory(path, REPORT_DATA_DRAGON_SNAPSHOT_ROOT) ||
    isReportHtmlSnapshotPath(path) ||
    path === CHANGELOG_PATH
  );
}

export function dataDragonDisallowedChangePaths(
  changes: readonly GitStatusEntry[],
): string[] {
  const disallowedPaths = new Set<string>();
  for (const change of changes) {
    if (!isAllowedDataDragonGeneratedPath(change.path)) {
      disallowedPaths.add(change.path);
    }
    if (
      change.previousPath !== undefined &&
      !isAllowedDataDragonGeneratedPath(change.previousPath)
    ) {
      disallowedPaths.add(change.previousPath);
    }
  }
  return [...disallowedPaths].toSorted();
}

const AssetManifestEntrySchema = z.strictObject({
  kind: z.string().min(1),
  canonicalId: z.string().min(1),
  mimeType: z.string().min(1),
  width: z.number().int(),
  height: z.number().int(),
  relativePath: z.string().min(1),
  sha256: z.string().min(1),
});

const AssetManifestSchema = z.strictObject({
  version: z.number().int(),
  sourceVersion: z.string().min(1),
  assets: z.array(AssetManifestEntrySchema),
});

export type DataDragonPrDiffOptions = {
  assetManifestSha256Only?: boolean;
};

export function isModifiedRasterImageAsset(change: GitStatusEntry): boolean {
  return (
    change.kind === "modified" &&
    change.path.startsWith(DATA_DRAGON_IMAGE_ASSETS_ROOT) &&
    RASTER_IMAGE_EXTENSIONS.has(fileExtension(change.path))
  );
}

/**
 * True when `assets/manifest.json` only changed `sha256` digests for raster
 * images that were themselves modified in the same refresh. Fails closed on
 * schema mismatch, version/dimension/metadata changes, added/removed entries,
 * or digest updates for images that were not modified (manifest drift repair).
 */
export function isAssetManifestSha256OnlyDiff(input: {
  beforeText: string;
  afterText: string;
  modifiedRasterImagePaths: ReadonlySet<string>;
}): boolean {
  if (input.modifiedRasterImagePaths.size === 0) {
    return false;
  }

  let beforeRaw: unknown;
  let afterRaw: unknown;
  try {
    beforeRaw = JSON.parse(input.beforeText);
    afterRaw = JSON.parse(input.afterText);
  } catch {
    return false;
  }

  const beforeParsed = AssetManifestSchema.safeParse(beforeRaw);
  const afterParsed = AssetManifestSchema.safeParse(afterRaw);
  if (!beforeParsed.success || !afterParsed.success) {
    return false;
  }

  const before = beforeParsed.data;
  const after = afterParsed.data;
  if (
    before.version !== after.version ||
    before.sourceVersion !== after.sourceVersion ||
    before.assets.length !== after.assets.length
  ) {
    return false;
  }

  for (const [index, beforeAsset] of before.assets.entries()) {
    const afterAsset = after.assets[index];
    if (afterAsset === undefined) {
      return false;
    }
    if (
      beforeAsset.kind !== afterAsset.kind ||
      beforeAsset.canonicalId !== afterAsset.canonicalId ||
      beforeAsset.mimeType !== afterAsset.mimeType ||
      beforeAsset.width !== afterAsset.width ||
      beforeAsset.height !== afterAsset.height ||
      beforeAsset.relativePath !== afterAsset.relativePath
    ) {
      return false;
    }
    if (beforeAsset.sha256 !== afterAsset.sha256) {
      const repoAssetPath = `${DATA_DRAGON_ASSETS_ROOT}/${afterAsset.relativePath}`;
      if (!input.modifiedRasterImagePaths.has(repoAssetPath)) {
        return false;
      }
    }
  }

  return true;
}

function isModifiedReportVisualSnapshot(change: GitStatusEntry): boolean {
  return (
    change.kind === "modified" &&
    isReportHtmlSnapshotPath(change.path) &&
    ARENA_VISUAL_SNAPSHOT_EXTENSIONS.has(fileExtension(change.path))
  );
}

export function isSuppressibleDataDragonPrChange(
  change: GitStatusEntry,
  options?: DataDragonPrDiffOptions,
): boolean {
  return (
    isModifiedRasterImageAsset(change) ||
    isModifiedReportVisualSnapshot(change) ||
    (options?.assetManifestSha256Only === true &&
      change.kind === "modified" &&
      change.path === DATA_DRAGON_ASSET_MANIFEST_PATH)
  );
}

export function nonSuppressibleDataDragonPrChanges(
  changes: GitStatusEntry[],
  options?: DataDragonPrDiffOptions,
): GitStatusEntry[] {
  return changes.filter(
    (change) => !isSuppressibleDataDragonPrChange(change, options),
  );
}

export function shouldCreateDataDragonPr(
  changes: GitStatusEntry[],
  options?: DataDragonPrDiffOptions,
): boolean {
  return nonSuppressibleDataDragonPrChanges(changes, options).length > 0;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function buildImageOnlySkipEmailContent(
  input: DataDragonUpdateInput,
  changedFileCount: number,
): DataDragonSkipEmailContent {
  const mode = escapeHtml(input.mode);
  const currentVersion = escapeHtml(input.currentVersion);
  const latestVersion = escapeHtml(input.latestVersion);
  const count = String(changedFileCount);

  return {
    subject: IMAGE_ONLY_SKIP_EMAIL_SUBJECT,
    tag: DATA_DRAGON_EMAIL_TAG,
    htmlBody: [
      "<p>Scout Data Dragon refresh was skipped because the updater only changed existing image bytes.</p>",
      "<p>Riot's CDN can return inconsistent image files, so Temporal did not create a PR when no data changed and no images were added or removed.</p>",
      "<ul>",
      `<li>Mode: ${mode}</li>`,
      `<li>Current version: ${currentVersion}</li>`,
      `<li>Latest version: ${latestVersion}</li>`,
      `<li>Changed files: ${count}</li>`,
      "</ul>",
    ].join("\n"),
  };
}
