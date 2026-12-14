import path from "node:path";
import type { FileContext } from "#automation/files/types.ts";
import { configureTestExclusion } from "#testing/exclusion.ts";
import { requireStorageAuthority } from "#infrastructure/handoff/storage.ts";
import { storedFilePath } from "#automation/files/paths/locations.ts";
import { perEpisodePaths } from "./import-wire.ts";

export function perEpisodeCanonicalStorageOptionsV1(enabled: true | undefined) {
  return enabled === true ? { canonicalStorage: true } : {};
}

export async function configurePerEpisodeCanonicalStorageV1(
  files: FileContext,
  ownerId: string,
  enabled: true | undefined,
) {
  if (enabled === true) {
    files.pathMapping = perEpisodePaths(files);
    await perEpisodeCanonicalExclusionV1(files, ownerId);
  }
}

export function perEpisodeStoredPartV1(
  files: FileContext,
  filename: string,
  enabled: true | undefined,
) {
  return enabled === true
    ? storedFilePath(files, "tv", "library", path.basename(filename))
    : filename;
}

/** Platform/scanner attestations are synthetic; the actual owner approvals
 * install storage authority themselves. This runs BEFORE their captures. */
export async function perEpisodeCanonicalExclusionV1(
  files: FileContext,
  ownerId: string,
) {
  await configureTestExclusion(files, ownerId, "fixture-server");
}

/** Only enabled AFTER both genuine initial approvals installed their grants. */
export function perEpisodeCanonicalStorageGuardV1(
  files: FileContext,
  enabled: true | undefined,
) {
  if (enabled !== true) return;
  files.verifyStorageAuthority = (roots) => {
    const kind =
      roots.library === files.roots.movies.library
        ? "movies"
        : roots.library === files.roots.tv.library
          ? "tv"
          : null;
    if (kind === null)
      throw new Error("Native fixture storage guard targets another namespace");
    return requireStorageAuthority(files.db, `/data/${kind}`, "files-pod-uid");
  };
}
