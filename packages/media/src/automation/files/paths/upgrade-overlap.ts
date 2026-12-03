import path from "node:path";
import { z } from "zod";
import { FileGuardError, type FilePlanEntry } from "#automation/files/types.ts";

const versionSuffix = / \[media-[0-9a-f]{12}\]$/u;

/** Keep the registered title/edition and folder while giving Plex a temporary distinct Part. */
export function upgradeAliasLibraryPath(
  libraryPath: string,
  assetId: string,
  sourceName: string,
): string {
  const target = path.posix.parse(libraryPath);
  const token = z.uuid().parse(assetId).replaceAll("-", "").slice(0, 12);
  const extension = path.posix.extname(sourceName).toLowerCase();
  const filename =
    target.name.replace(versionSuffix, "") + ` [media-${token}]${extension}`;
  const aliasLibraryPath = path.posix.join(target.dir, filename);
  if (
    aliasLibraryPath === libraryPath ||
    extension.length === 0 ||
    Buffer.byteLength(filename) > 255
  )
    throw new FileGuardError("upgrade_destination_unavailable");
  return aliasLibraryPath;
}

export function plannedUpgradeAlias(entry: FilePlanEntry): string {
  const alias = upgradeAliasLibraryPath(
    entry.libraryPath,
    entry.assetId,
    entry.downloadPath,
  );
  if (
    entry.upgradeOverlap !== undefined &&
    entry.upgradeOverlap.aliasLibraryPath !== alias
  )
    throw new FileGuardError("upgrade_destination_changed");
  return alias;
}

export function upgradeOverlapForStaging(input: {
  libraryPath: string;
  assetId: string;
  sourceName: string;
  hasPredecessor: boolean;
  progressive: boolean | undefined;
  requested: boolean | undefined;
}): Pick<FilePlanEntry, "upgradeOverlap"> {
  if (
    input.requested !== true ||
    input.progressive !== true ||
    !input.hasPredecessor
  )
    return {};
  return {
    upgradeOverlap: {
      schemaVersion: 1,
      aliasLibraryPath: upgradeAliasLibraryPath(
        input.libraryPath,
        input.assetId,
        input.sourceName,
      ),
    },
  };
}

export function hasUpgradeOverlap(plan: readonly FilePlanEntry[]) {
  return plan.some((entry) => entry.upgradeOverlap !== undefined);
}

export function stagedFilePlanResult(plan: readonly FilePlanEntry[]) {
  return {
    status: "staged" as const,
    ...(hasUpgradeOverlap(plan) ? { upgradeOverlap: true as const } : {}),
  };
}
