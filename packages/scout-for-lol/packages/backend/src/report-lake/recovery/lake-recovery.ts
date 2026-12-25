import { readdir } from "node:fs/promises";
import path from "node:path";
import { createLogger } from "#src/logger.ts";
import { reportLakePublished } from "#src/metrics/reports/report-lake.ts";
import { registerDatabaseMetricSweep } from "#src/metrics/sweep-registry.ts";
import { isFinishedBuild } from "#src/report-lake/build-manifest.ts";
import {
  BUILDS_DIR,
  CURRENT_POINTER,
  readCurrentBuildDir,
  resolveLakeDir,
} from "#src/report-lake/paths.ts";

/**
 * What the lake's one publisher does when its volume holds no lake at all.
 *
 * A rebuild from S3 takes longer than the startup probe allows, so doing it at
 * boot restarts the pod forever. Instead the process starts without a lake and
 * the scheduled fold, which already rebuilds when nothing is published, builds
 * one. Until then a read must fail with a clear message: with no files to scan
 * it would otherwise succeed and find nothing.
 */

const logger = createLogger("report-lake-recovery");

const REBUILDING_MESSAGE =
  "Scout's report data is being rebuilt. This can take an hour or more. Please try again later.";

/** A lake read made while the first build is still being made. User-safe. */
export class ReportLakeRebuildingError extends Error {
  override readonly name = "ReportLakeRebuildingError";
  constructor() {
    super(REBUILDING_MESSAGE);
  }
}

let rebuildingLakeDir: string | undefined;

/** Refuse reads of this lake until it has a published build. */
export function markReportLakeRebuilding(lakeDir: string): void {
  rebuildingLakeDir = lakeDir;
}

export function resetReportLakeRebuildingForTests(): void {
  rebuildingLakeDir = undefined;
}

export function assertReportLakeNotRebuilding(
  lakeDir: string,
  currentBuildDir: string | undefined,
): void {
  if (currentBuildDir === undefined && rebuildingLakeDir === lakeDir) {
    throw new ReportLakeRebuildingError();
  }
}

/** The error itself, or the one a caller wrapped. */
export function findReportLakeRebuildingError(
  error: unknown,
): ReportLakeRebuildingError | undefined {
  let current = error;
  for (let depth = 0; depth < 6 && current instanceof Error; depth += 1) {
    if (current instanceof ReportLakeRebuildingError) return current;
    current = current.cause;
  }
  return undefined;
}

/** A missing directory has no entries; one that cannot be read throws. */
async function entriesIfPresent(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

/**
 * Whether no build was ever finished here.
 *
 * An unfinished build ({@link isFinishedBuild}) is an interrupted one, so it
 * does not count: a restart during the first rebuild must land here again. A
 * lake holding only unfinished builds is therefore rebuilt like an empty one;
 * none of them is safe to publish, and S3 still has the raw objects.
 * Staged rows don't count either, since the rebuild reads them from S3.
 *
 * Throws for a finished build without a `CURRENT` pointer: a lost pointer, or
 * a process killed between writing the manifest and the pointer. Rebuilding
 * that lake at boot would restart the pod forever, and replacing it without
 * asking could discard a good lake.
 */
export async function reportLakeIsEmpty(lakeDir: string): Promise<boolean> {
  const root = await entriesIfPresent(lakeDir);
  if (root.includes(CURRENT_POINTER)) return false;
  const buildsRoot = path.join(lakeDir, BUILDS_DIR);
  const finished: string[] = [];
  for (const build of await entriesIfPresent(buildsRoot)) {
    if (await isFinishedBuild(path.join(buildsRoot, build))) {
      finished.push(build);
    }
  }
  // Build ids start with their creation time in milliseconds.
  const newest = finished.toSorted().at(-1);
  if (newest === undefined) return true;
  throw new Error(
    `The report lake at ${lakeDir} has no CURRENT file, but build ${newest} is finished (${finished.length.toString()} finished in total). Restarting will not fix this. Follow "Report lake without a CURRENT file" in packages/scout-for-lol/packages/backend/README.md.`,
  );
}

export async function collectReportLakePublished(
  lakeDir: string,
): Promise<void> {
  try {
    const current = await readCurrentBuildDir(lakeDir);
    reportLakePublished.set(current === undefined ? 0 : 1);
  } catch (error) {
    reportLakePublished.set(0);
    logger.error("The published report lake build cannot be read", { error });
  }
}

/** Registered by the composition root on the role that owns the sweeps. */
export function registerReportLakePublishedSweep(): void {
  registerDatabaseMetricSweep("report-lake-published", async () => {
    await collectReportLakePublished(resolveLakeDir());
  });
}
