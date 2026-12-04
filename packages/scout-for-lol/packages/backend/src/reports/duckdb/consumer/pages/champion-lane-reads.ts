import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import type { LakePage } from "#src/reports/duckdb/consumer/pages/lake-page.ts";
import { readLaneResultsOnPage } from "#src/reports/duckdb/consumer/pages/lane-results-page-reads.ts";
import type { EntryAccountPair } from "#src/reports/duckdb/consumer/pages/ranked-entry-games.ts";
import { listParam, scalarParam } from "#src/reports/duckdb/lake.ts";
import {
  addAheadAt15,
  emptyAheadAt15,
  type AheadAt15,
} from "#src/reports/lanes/ahead-at-15.ts";

/**
 * How often each page entry was ahead at 15 minutes on one champion, over the
 * very games its record counts, or `undefined` while the published lake
 * holds no `lane_results` rows (a state a page leaves out, never reads as zero).
 *
 * `games` are the entries' scoped games, one per entry and match; a lane row
 * counts for an entry only when it is on one of the entry's own accounts and
 * in one of the entry's scoped matches, once however many accounts were in it.
 */
export async function readChampionLane(
  page: LakePage,
  options: {
    championId: number;
    pairs: readonly EntryAccountPair[];
    games: readonly { entry_key: string; match_id: RiotMatchId }[];
  },
): Promise<Map<string, AheadAt15> | undefined> {
  const read = await readLaneResultsOnPage(page, {
    sql: "puuid IN (SELECT unnest(?)) AND champion_id = ?",
    params: [
      listParam([...new Set(options.pairs.map((pair) => pair.puuid))]),
      scalarParam(options.championId),
    ],
  });
  if (read.status === "unavailable") return undefined;
  const entryByPuuid = Map.groupBy(options.pairs, (pair): string => pair.puuid);
  const scoped = new Set(
    options.games.map((game) => `${game.entry_key}:${game.match_id}`),
  );
  const tallies = new Map<string, AheadAt15>(
    [...new Set(options.pairs.map((pair) => pair.entryKey))].map((key) => [
      key,
      emptyAheadAt15(),
    ]),
  );
  const counted = new Set<string>();
  for (const row of read.rows) {
    if (row.puuid === null) continue;
    for (const { entryKey } of entryByPuuid.get(row.puuid) ?? []) {
      const key = `${entryKey}:${row.match_id}`;
      const tally = tallies.get(entryKey);
      if (tally === undefined || !scoped.has(key) || counted.has(key)) continue;
      counted.add(key);
      addAheadAt15(tally, row);
    }
  }
  return tallies;
}
