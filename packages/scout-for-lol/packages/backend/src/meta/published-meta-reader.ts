import { createLakeMetaReader } from "#src/meta/meta-reader.ts";
import { readCurrentBuildDir, resolveLakeDir } from "#src/report-lake/paths.ts";
import { assertReportLakeNotRebuilding } from "#src/report-lake/recovery/lake-recovery.ts";

/**
 * The champion meta of the published lake build: the serving JSON under
 * `CURRENT`, resolved on every read so a publish is picked up without a
 * restart. The meta API and the Explore meta tools share this one reader.
 *
 * While a lost lake is rebuilt it throws rather than read as never published:
 * the weekly snapshot job would replace every champion page with nothing.
 */
export const publishedMetaReader = createLakeMetaReader(async () => {
  const lakeDir = resolveLakeDir();
  const buildDir = await readCurrentBuildDir(lakeDir);
  assertReportLakeNotRebuilding(lakeDir, buildDir);
  return buildDir;
});
