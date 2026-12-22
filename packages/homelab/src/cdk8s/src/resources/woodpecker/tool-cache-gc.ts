import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import nodePath from "node:path";

const { join } = nodePath;

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * Known subdirectories written by CI steps under `/woodpecker/tool-cache`
 * (`packages/woodpecker-config-extension/src/pipeline/cache.ts`).
 */
const TOOL_CACHE_SUBDIRS = ["xdg", "nuget", "bun"] as const;

export type ToolCachePruneSummary = {
  removedFiles: number;
  removedDirs: number;
  reclaimedBytes: number;
};

function isErrorCode(error: unknown, codes: readonly string[]): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return typeof error.code === "string" && codes.includes(error.code);
}

/**
 * Returns true if the file was removed (or already absent), false if retained.
 */
async function pruneFileEntry(
  entryPath: string,
  cutoffMs: number,
  summary: ToolCachePruneSummary,
): Promise<boolean> {
  let info;
  try {
    info = await lstat(entryPath);
  } catch (error) {
    if (isErrorCode(error, ["ENOENT"])) return true;
    throw error;
  }
  if (!info.isFile()) return false;
  // Tar/unzip extraction can preserve old upstream mtimes; requiring both
  // mtime and ctime to predate the cutoff keeps recently unpacked archives
  // intact while still pruning entries untouched on disk for > 30 days.
  if (Math.max(info.mtimeMs, info.ctimeMs) > cutoffMs) return false;
  try {
    await unlink(entryPath);
    summary.removedFiles++;
    summary.reclaimedBytes += info.size;
  } catch (error) {
    if (!isErrorCode(error, ["ENOENT"])) throw error;
  }
  return true;
}

async function pruneEntry(
  directory: string,
  entry: {
    name: string;
    isSymbolicLink: () => boolean;
    isDirectory: () => boolean;
    isFile: () => boolean;
  },
  cutoffMs: number,
  summary: ToolCachePruneSummary,
): Promise<boolean> {
  // Never follow symlinks outside the cache claim.
  if (entry.isSymbolicLink()) return false;
  const entryPath = join(directory, entry.name);
  if (entry.isDirectory()) {
    return pruneDirectory(entryPath, cutoffMs, true, summary);
  }
  if (!entry.isFile()) return false;
  return pruneFileEntry(entryPath, cutoffMs, summary);
}

async function pruneDirectory(
  directory: string,
  cutoffMs: number,
  removableSelf: boolean,
  summary: ToolCachePruneSummary,
): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isErrorCode(error, ["ENOENT", "ENOTDIR"])) return false;
    throw error;
  }

  let hasRemainingEntries = false;
  for (const entry of entries) {
    const removed = await pruneEntry(directory, entry, cutoffMs, summary);
    if (!removed) hasRemainingEntries = true;
  }

  if (!removableSelf || hasRemainingEntries) return false;
  try {
    await rmdir(directory);
    summary.removedDirs++;
    return true;
  } catch (error) {
    if (isErrorCode(error, ["ENOENT", "ENOTEMPTY", "EEXIST"])) return false;
    throw error;
  }
}

export async function pruneToolCache(
  root: string,
  now = Date.now(),
  retentionMs = RETENTION_MS,
): Promise<ToolCachePruneSummary> {
  const summary: ToolCachePruneSummary = {
    removedFiles: 0,
    removedDirs: 0,
    reclaimedBytes: 0,
  };
  const cutoffMs = now - retentionMs;
  for (const subdir of TOOL_CACHE_SUBDIRS) {
    await pruneDirectory(join(root, subdir), cutoffMs, false, summary);
  }
  return summary;
}

if (import.meta.main) {
  const root = "/woodpecker/tool-cache";
  console.log(JSON.stringify({ root, ...(await pruneToolCache(root)) }));
}
