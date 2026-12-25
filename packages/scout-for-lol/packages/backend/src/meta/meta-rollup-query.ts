import { z } from "zod";
import {
  META_BRACKET_TIERS,
  type MetaThresholds,
} from "@scout-for-lol/data/meta/meta-serving.ts";
import type { RollupRow } from "#src/meta/meta-entries.ts";
import { MetaPartialKindSchema } from "#src/report-lake/crawl/meta-partials.ts";
import type { DuckDBSession } from "#src/reports/duckdb/instance.ts";

/**
 * The roll-up's sums, read a part of the partials at a time.
 *
 * Summing every retained day in one query holds every distinct key at once.
 * That outgrew DuckDB's memory at about seven crawl days and then spilled
 * more with each day added, towards the scratch volume's size limit, where
 * the pod is evicted. The summed rows also all sat in JavaScript until the
 * files were written, next to whatever else the backend held.
 *
 * So the few rows that describe every champion (`META_OVERVIEW_KINDS`) are
 * read first, then the rest one group of champions at a time. More days mean
 * more groups, not larger ones. A champion too large for one query is summed
 * in slices.
 */

/** The kinds that the manifest, the tier files and all names come from. */
export const META_OVERVIEW_KINDS = ["matches", "champion", "ban"] as const;

const OVERVIEW_KINDS_SQL = META_OVERVIEW_KINDS.map((kind) => `'${kind}'`).join(
  ", ",
);

/**
 * The most partial rows a group or slice holds on average. About 7 million summed
 * without spilling on the maintenance instance (2 GB), so this leaves room
 * for slices that come out larger than the average.
 */
export const MAX_ROLLUP_SLICE_ROWS = 2_000_000;

/**
 * What decides a row's slice: every column that `kind_total` and the final
 * sums group by, except `bracket`. The brackets overlap (`all` counts every
 * tier), so a row belongs to several of them. All rows of a total therefore
 * share a slice, and no sum is ever split. Hashing more than the champion
 * keeps the slices even when one champion has most of the rows.
 */
const SLICE_KEY = "hash(kind, patch, queue_id, role, champion_id)";

export function rollupSliceCount(rows: number, maxRowsPerSlice: number) {
  return Math.max(1, Math.ceil(rows / maxRowsPerSlice));
}

/** Selects the rows of slice `$3` of `$2`. */
export const ROLLUP_SLICE_FILTER = `${SLICE_KEY} % CAST($2 AS UBIGINT) = CAST($3 AS UBIGINT)`;

const NumberLikeSchema = z.union([z.bigint(), z.number()]).transform(Number);

const RollupRowSchema = z.object({
  kind: MetaPartialKindSchema,
  patch: z.string(),
  queue_id: NumberLikeSchema,
  bracket: z.string(),
  role: z.string(),
  champion_id: NumberLikeSchema,
  key1: z.string(),
  key2: z.string(),
  games: NumberLikeSchema,
  wins: NumberLikeSchema,
  kind_total: NumberLikeSchema,
});

function bracketCase(): string {
  const arms = Object.entries(META_BRACKET_TIERS).map(
    ([bracket, tiers]) =>
      `WHEN tier IN (${tiers.map((tier) => `'${tier}'`).join(", ")}) THEN '${bracket}'`,
  );
  return `CASE ${arms.join(" ")} END`;
}

function rollupSql(thresholds: MetaThresholds, partFilter: string): string {
  const entry = thresholds.minEntryGames.toString();
  const matchup = thresholds.minMatchupGames.toString();
  return `
WITH src AS (
  SELECT *, ${bracketCase()} AS grp
  FROM read_parquet($1, hive_partitioning = false)
  WHERE ${partFilter} AND ${ROLLUP_SLICE_FILTER}
), agg AS (
  SELECT kind, patch, queue_id, grp AS bracket, role, champion_id, key1, key2,
    sum(games) AS games, sum(wins) AS wins
  FROM src WHERE grp IS NOT NULL GROUP BY ALL
  UNION ALL
  SELECT kind, patch, queue_id, 'all' AS bracket, role, champion_id, key1, key2,
    sum(games) AS games, sum(wins) AS wins
  FROM src GROUP BY ALL
), totalled AS (
  SELECT *, sum(games) OVER (PARTITION BY kind, patch, queue_id, bracket, role, champion_id) AS kind_total
  FROM agg
)
SELECT kind, patch, queue_id, bracket, role, champion_id, key1, key2, games, wins, kind_total
FROM totalled
WHERE kind IN ('matches', 'champion', 'ban', 'trait_base')
  OR (kind IN ('matchup', 'matchup_spell', 'lane_matchup') AND games >= ${matchup})
  OR (kind NOT IN ('matches', 'champion', 'ban', 'trait_base', 'matchup', 'matchup_spell', 'lane_matchup') AND games >= ${entry})
ORDER BY kind, patch, queue_id, bracket, role, champion_id, key1, key2`;
}

const RowCountsSchema = z.array(
  z.object({
    champion_id: NumberLikeSchema.nullable(),
    rows: NumberLikeSchema,
  }),
);

export type PartialRowCounts = {
  overview: number;
  detailByChampion: Map<number, number>;
};

/** How many partial rows the overview and each champion's detail hold. */
export async function countPartialRows(
  session: DuckDBSession,
  files: string[],
): Promise<PartialRowCounts> {
  const counts = RowCountsSchema.parse(
    await session.run(
      `SELECT CASE WHEN kind NOT IN (${OVERVIEW_KINDS_SQL}) THEN champion_id END AS champion_id,
        count(*) AS rows
      FROM read_parquet($1, hive_partitioning = false)
      GROUP BY 1`,
      [session.list(files)],
    ),
  );
  const result: PartialRowCounts = { overview: 0, detailByChampion: new Map() };
  for (const { champion_id: championId, rows } of counts) {
    if (championId === null) result.overview = rows;
    else result.detailByChampion.set(championId, rows);
  }
  return result;
}

export type ChampionGroup = { championIds: number[]; rows: number };

/**
 * Shares the champions out so that no group holds more than `maxRows`, except
 * a champion that is larger on its own: it gets a group to itself. Largest
 * first, each into the first group with room.
 */
export function groupChampions(
  championIds: readonly number[],
  detailByChampion: ReadonlyMap<number, number>,
  maxRows: number,
): ChampionGroup[] {
  const groups: ChampionGroup[] = [];
  const sized = championIds
    .map((id) => ({ id, rows: detailByChampion.get(id) ?? 0 }))
    .toSorted((left, right) => right.rows - left.rows || left.id - right.id);
  for (const { id, rows } of sized) {
    const group = groups.find((candidate) => candidate.rows + rows <= maxRows);
    if (group === undefined) {
      groups.push({ championIds: [id], rows });
    } else {
      group.championIds.push(id);
      group.rows += rows;
    }
  }
  return groups;
}

/**
 * Sums one part of the partial files into one row per key and bracket: the
 * overview rows of every champion, or the detail rows of a group.
 *
 * Rows are ordered within a slice, not across slices. The assembly looks rows
 * up by key and sorts what it writes, so the serving files don't depend on
 * how the rows were shared out (`meta-rollup.test.ts` compares them byte for
 * byte).
 */
export async function readRollupRows(
  session: DuckDBSession,
  files: string[],
  options: {
    thresholds: MetaThresholds;
    maxRowsPerSlice: number;
    part: { overviewRows: number } | ChampionGroup;
  },
): Promise<RollupRow[]> {
  const { part } = options;
  const [filter, inputRows] =
    "championIds" in part
      ? [
          `kind NOT IN (${OVERVIEW_KINDS_SQL}) AND champion_id IN (${part.championIds.map((id) => id.toString()).join(", ")})`,
          part.rows,
        ]
      : [`kind IN (${OVERVIEW_KINDS_SQL})`, part.overviewRows];
  const slices = rollupSliceCount(inputRows, options.maxRowsPerSlice);
  const sql = rollupSql(options.thresholds, filter);
  const rows: RollupRow[] = [];
  for (let slice = 0; slice < slices; slice++) {
    const raw = await session.run(sql, [session.list(files), slices, slice]);
    for (const row of raw) rows.push(RollupRowSchema.parse(row));
  }
  return rows;
}
