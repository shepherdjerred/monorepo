import { createLogger } from "#src/logger.ts";
import {
  markReportLakeRebuilding,
  reportLakeIsEmpty,
} from "#src/report-lake/recovery/lake-recovery.ts";
import { readCurrentBuildDir, resolveLakeDir } from "#src/report-lake/paths.ts";

const logger = createLogger("report-lake-gate");

/**
 * What an unpublished lake means for this process.
 *
 * `refuse` is production and every non-dev path. `warn` exists only for
 * `SCOUT_DEV_SKIP_REPORT_LAKE_FOLD`, which `configuration.ts` refuses outside
 * `environment=dev` — see {@link assertPublishedReportLake}.
 */
export type UnpublishedLakePolicy = "refuse" | "warn";

function unpublishedLakeMessage(lakeDir: string): string {
  return `The report lake at ${lakeDir} has no published build. A role that reads the lake but does not publish it would answer every query with an empty result and record it as success. Mount the lake volume, or run a role that folds it.`;
}

/**
 * Refuse to continue when the lake this process reads has no published build.
 *
 * A corrupt lake — an empty `CURRENT` pointer, or one naming a build directory
 * that is gone — is a different condition and is never softened: that throw
 * comes out of {@link readCurrentBuildDir} and propagates under either policy.
 * Only *absence* is negotiable, and only in dev.
 */
export async function assertPublishedReportLake(
  options: {
    readonly onUnpublished?: UnpublishedLakePolicy;
    readonly lakeDir?: string;
  } = {},
): Promise<void> {
  const lakeDir = options.lakeDir ?? resolveLakeDir();
  const current = await readCurrentBuildDir(lakeDir);
  if (current === undefined) {
    if (options.onUnpublished === "warn") {
      logger.warn(`⚠️  ${unpublishedLakeMessage(lakeDir)}`, { lakeDir });
      return;
    }
    throw new Error(unpublishedLakeMessage(lakeDir));
  }
  logger.info("🗂️  Report lake build verified", { lakeDir, build: current });
}

/**
 * Let the publishing role start on an empty volume, and say so loudly.
 *
 * An empty lake is what a new volume looks like, but also a wrong mount or a
 * deleted directory. The error here and the `ScoutReportLakeNotPublished`
 * alert are what tell an operator; nothing about the process itself fails.
 * Returns false when `CURRENT` exists, so the fold can check the lake it names.
 * Throws when only the pointer is missing.
 */
export async function startWithoutReportLake(
  lakeDir: string = resolveLakeDir(),
): Promise<boolean> {
  if (!(await reportLakeIsEmpty(lakeDir))) return false;
  markReportLakeRebuilding(lakeDir);
  logger.error(
    `The report lake at ${lakeDir} is empty. Starting without it: the report-lake-fold Schedule will rebuild it from S3. If this volume should hold a lake, check its mount or restore its backup.`,
    { lakeDir },
  );
  return true;
}
