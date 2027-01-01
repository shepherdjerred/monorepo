import type { Lane, LeaguePuuid } from "@scout-for-lol/data";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import {
  LANE_RESULT_READ_COLUMNS_SQL,
  LaneResultReadRowSchema,
  type LaneResultReadRow,
} from "#src/report-lake/lane-results/lane-result-columns.ts";
import type { LakePage } from "#src/reports/duckdb/consumer/pages/lake-page.ts";
import { runSource } from "#src/reports/duckdb/lake/statement.ts";
import {
  listParam,
  scalarParam,
  type BoundParam,
  type SqlFragment,
} from "#src/reports/duckdb/lake.ts";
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
 * Which rows a read wants. It is data, not SQL: every condition narrows, so an
 * empty list can only mean no rows.
 */
export type LaneResultsFilter = {
  /** Each named column must hold one of its values. */
  anyOf: {
    puuid: readonly LeaguePuuid[];
    match_id?: readonly RiotMatchId[];
  };
  /** Each named column must equal its value. */
  equals?: {
    champion_id?: number;
    opponent_champion_id?: number;
    role?: Lane;
  };
};

/** The filter as `AND`ed conditions, or `undefined` when no row can match. */
function predicateOf(filter: LaneResultsFilter): SqlFragment | undefined {
  const conditions: string[] = [];
  const params: BoundParam[] = [];
  for (const [column, values] of Object.entries(filter.anyOf)) {
    // DuckDB cannot bind an empty list, and nothing is in one.
    if (values.length === 0) return undefined;
    conditions.push(`${column} IN (SELECT unnest(?))`);
    params.push(listParam([...values]));
  }
  for (const [column, value] of Object.entries(filter.equals ?? {})) {
    conditions.push(`${column} = ?`);
    params.push(scalarParam(value));
  }
  return { sql: conditions.join(" AND "), params };
}

/**
 * The `lane_results` rows matching `filter`, newest game first, read on the
 * page's own slot.
 *
 * A page states that lane data is not available yet and never recomputes lane
 * results from timelines. An available table with no matching rows is a real
 * answer, an empty list.
 */
export async function readLaneResultsOnPage(
  page: LakePage,
  filter: LaneResultsFilter,
): Promise<LaneResultsRead> {
  if (page.files.laneResultsParquet.length === 0) {
    return { status: "unavailable" };
  }
  const predicate = predicateOf(filter);
  if (predicate === undefined) return { status: "available", rows: [] };
  const source = buildLaneResultsSource(page.files, predicate);
  if (source === undefined) return { status: "unavailable" };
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
