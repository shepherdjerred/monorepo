import path from "node:path";
import type { FilePlanEntry } from "#automation/files/types.ts";
import { plannedUpgradeAlias } from "#automation/files/paths/upgrade-overlap.ts";
import type { UpgradeExposureV1 } from "./contract.ts";

/** Accept the Files mount projection only when it matches the sealed relative paths. */
export function upgradeExposureRoot(
  entry: FilePlanEntry,
  exposed: UpgradeExposureV1["entries"][number],
): string | null {
  const { candidatePath, predecessorPath } = exposed;
  const alias = plannedUpgradeAlias(entry);
  const tail = `/${alias}`;
  if (
    entry.assetId !== exposed.assetId ||
    entry.operationId !== exposed.entryOperationId ||
    !safeRelativePath(entry.libraryPath) ||
    !safeRelativePath(alias) ||
    alias === entry.libraryPath ||
    !candidatePath.endsWith(tail) ||
    path.posix.normalize(candidatePath) !== candidatePath ||
    (entry.previousAssetId === null) !== (entry.upgradeOverlap === undefined)
  )
    return null;
  const root = candidatePath.slice(0, -tail.length);
  if (
    !root.startsWith("/") ||
    (entry.previousAssetId === null
      ? predecessorPath !== null
      : predecessorPath !== `${root}/${entry.libraryPath}`)
  )
    return null;
  return root;
}

function safeRelativePath(relative: string) {
  return (
    relative !== "" &&
    relative !== "." &&
    relative !== ".." &&
    !relative.startsWith("../") &&
    !path.posix.isAbsolute(relative) &&
    path.posix.normalize(relative) === relative
  );
}
