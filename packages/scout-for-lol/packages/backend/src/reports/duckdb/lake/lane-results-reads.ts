import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import {
  LANE_RESULT_READ_COLUMNS_SQL,
  LaneResultReadRowSchema,
  type LaneResultReadRow,
} from "#src/report-lake/lane-results/lane-result-columns.ts";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import { listParam, withLakeQueryRetry } from "#src/reports/duckdb/lake.ts";
import { buildLaneResultsSource } from "#src/reports/duckdb/lake/lane-results-source.ts";
import { runSource } from "#src/reports/duckdb/lake/statement.ts";

/** Every laner's row in the given matches, ordered by match and slot. */
export async function fetchLaneResultsForMatches(options: {
  matchIds: readonly RiotMatchId[];
  lakeDir?: string;
}): Promise<LaneResultReadRow[]> {
  return await withLakeQueryRetry(
    options.lakeDir ?? resolveLakeDir(),
    async (files): Promise<LaneResultReadRow[]> => {
      const source = buildLaneResultsSource(files, {
        sql: "match_id IN (SELECT unnest(?))",
        params: [listParam([...options.matchIds])],
      });
      if (source === undefined || options.matchIds.length === 0) return [];
      return await runSource({
        source,
        sql: `SELECT ${LANE_RESULT_READ_COLUMNS_SQL} FROM (${source.sql}) ORDER BY match_id, participant_id`,
        schema: LaneResultReadRowSchema,
      });
    },
  );
}
