import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import type { LaneResultReadRow } from "#src/report-lake/lane-results/lane-result-columns.ts";
import type { LakePage } from "#src/reports/duckdb/consumer/pages/lake-page.ts";
import { readLaneResultsOnPage } from "#src/reports/duckdb/consumer/pages/lane-results-page-reads.ts";
import { listParam } from "#src/reports/duckdb/lake.ts";
import {
  addAheadAt15,
  emptyAheadAt15,
  type AheadAt15,
} from "#src/reports/lanes/ahead-at-15.ts";
import type { ComparedPerson } from "#src/trpc/router/consumer/compare/compare-people.ts";

/**
 * Each compared person's "ahead at 15 minutes" over the games their recent
 * form covers. `unavailable` while the published lake holds no `lane_results` rows,
 * which is never the same as two people with no lane games.
 */
export type CompareLane =
  | { status: "unavailable" }
  | { status: "available"; left: AheadAt15; right: AheadAt15 };

type PersonWindow = {
  person: ComparedPerson;
  /** The matches the person's recent form counts. */
  matchIds: ReadonlySet<RiotMatchId>;
};

function tallyPerson(
  window: PersonWindow,
  rows: readonly Pick<
    LaneResultReadRow,
    "puuid" | "match_id" | "gold_diff_at_15"
  >[],
): AheadAt15 {
  const accounts = new Set<string>(window.person.puuids);
  const seen = new Set<string>();
  const tally = emptyAheadAt15();
  for (const row of rows) {
    if (row.puuid === null || !accounts.has(row.puuid)) continue;
    if (!window.matchIds.has(row.match_id) || seen.has(row.match_id)) continue;
    seen.add(row.match_id);
    addAheadAt15(tally, row);
  }
  return tally;
}

/**
 * Both people's lane results on the Compare page's own lake slot. A person's
 * match counts once however many of their accounts were in it, and a game
 * outside their form window is not counted for them even when the other
 * person's window holds it.
 */
export async function readCompareLane(
  page: LakePage,
  left: PersonWindow,
  right: PersonWindow,
): Promise<CompareLane> {
  const read = await readLaneResultsOnPage(page, {
    sql: "puuid IN (SELECT unnest(?)) AND match_id IN (SELECT unnest(?))",
    params: [
      listParam([...left.person.puuids, ...right.person.puuids]),
      listParam([...new Set([...left.matchIds, ...right.matchIds])]),
    ],
  });
  if (read.status === "unavailable") return read;
  return {
    status: "available",
    left: tallyPerson(left, read.rows),
    right: tallyPerson(right, read.rows),
  };
}
