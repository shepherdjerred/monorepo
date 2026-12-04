import { LANE_RESULT_LAKE_COLUMNS } from "#src/report-lake/lane-results/lane-result-columns.ts";
import {
  buildUnionSource,
  type LakeFiles,
  type SqlFragment,
} from "#src/reports/duckdb/lake.ts";

/**
 * The derived `lane_results` table, one row per laner per tracked match,
 * keeping the newest derivation of each laner. `undefined` when the published
 * build holds no lane result files, like every other source.
 */
export function buildLaneResultsSource(
  files: LakeFiles,
  predicate: SqlFragment,
): SqlFragment | undefined {
  return buildUnionSource({
    parquetFiles: files.laneResultsParquet,
    stagingFiles: [],
    columns: LANE_RESULT_LAKE_COLUMNS,
    dedupe: "lane-results",
    predicate,
  });
}
