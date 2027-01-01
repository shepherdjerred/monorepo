import {
  LANE_RESULT_READ_COLUMNS_SQL,
  LaneResultReadRowSchema,
  type LaneResultReadRow,
} from "#src/report-lake/lane-results/lane-result-columns.ts";
import type { LakePage } from "#src/reports/duckdb/consumer/pages/lake-page.ts";
import { runSource } from "#src/reports/duckdb/lake/statement.ts";
import type { SqlFragment } from "#src/reports/duckdb/lake.ts";
import { buildLaneResultsSource } from "#src/reports/duckdb/lake/lane-results-source.ts";

/**
 * Lane results for a page, or `unavailable` while the published lake holds no
 * `lane_results` rows at all (no build yet, or no tracked lane games). A page
 * shows "not yet available" for that state; it is never the same as a player
 * with no lane games.
 */
export type LaneResultsRead =
  | { status: "unavailable" }
  | { status: "available"; rows: LaneResultReadRow[] };

/**
 * The `lane_results` rows matching `predicate`, newest game first, read on the
 * page's own slot.
 *
 * A page states that lane data is not available yet and never recomputes lane
 * results from timelines. An available table with no matching rows is a real
 * answer, an empty list.
 *
 * Every list in `predicate` must be one the rows have to match (`IN`). DuckDB
 * cannot bind an empty list, and nothing is in one, so an empty list answers
 * without querying.
 */
export async function readLaneResultsOnPage(
  page: LakePage,
  predicate: SqlFragment,
): Promise<LaneResultsRead> {
  const source = buildLaneResultsSource(page.files, predicate);
  if (source === undefined) return { status: "unavailable" };
  const matchesNothing = predicate.params.some(
    (param) => param.kind === "list" && param.values.length === 0,
  );
  if (matchesNothing) return { status: "available", rows: [] };
  return {
    status: "available",
    rows: await runSource({
      session: page.session,
      source,
      sql: `SELECT ${LANE_RESULT_READ_COLUMNS_SQL} FROM (${source.sql}) ORDER BY game_created_ms DESC, match_id DESC, participant_id`,
      schema: LaneResultReadRowSchema,
    }),
  };
}
