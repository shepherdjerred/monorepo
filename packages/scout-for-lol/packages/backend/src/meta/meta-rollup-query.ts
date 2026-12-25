import { z } from "zod";
import {
  META_BRACKET_TIERS,
  type MetaThresholds,
} from "@scout-for-lol/data/meta/meta-serving.ts";
import type { RollupRow } from "#src/meta/meta-entries.ts";
import { MetaPartialKindSchema } from "#src/report-lake/crawl/meta-partials.ts";
import type { DuckDBSession } from "#src/reports/duckdb/instance.ts";

/**
 * The roll-up's sums, read one slice of the partials at a time.
 *
 * Summing every retained day in one query holds every distinct key at once.
 * That outgrew DuckDB's memory at about seven crawl days and then spilled
 * more with each day added, towards the scratch volume's size limit, where
 * the pod is evicted. A slice holds only its own keys, and there are more
 * slices when there are more rows, so what one query holds stays the same
 * size however many days are retained.
 */

/**
 * The most partial rows a slice holds on average. About 7 million summed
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

function rollupSql(thresholds: MetaThresholds): string {
  const entry = thresholds.minEntryGames.toString();
  const matchup = thresholds.minMatchupGames.toString();
  return `
WITH src AS (
  SELECT *, ${bracketCase()} AS grp
  FROM read_parquet($1, hive_partitioning = false)
  WHERE ${ROLLUP_SLICE_FILTER}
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

const RowCountSchema = z.tuple([z.object({ rows: NumberLikeSchema })]);

/**
 * Sum the partial files into one row per key and bracket.
 *
 * Rows are ordered within a slice, not across slices. The assembly looks rows
 * up by key and sorts what it writes, so the serving files don't depend on
 * the number of slices (`meta-rollup.test.ts` compares them byte for byte).
 */
export async function readRollupRows(
  session: DuckDBSession,
  files: string[],
  options: { thresholds: MetaThresholds; maxRowsPerSlice: number },
): Promise<RollupRow[]> {
  // From the files' footers: no row is read.
  const [{ rows: inputRows }] = RowCountSchema.parse(
    await session.run(
      "SELECT sum(num_rows) AS rows FROM parquet_file_metadata($1)",
      [session.list(files)],
    ),
  );
  const slices = rollupSliceCount(inputRows, options.maxRowsPerSlice);
  const sql = rollupSql(options.thresholds);
  const rows: RollupRow[] = [];
  for (let slice = 0; slice < slices; slice++) {
    const raw = await session.run(sql, [session.list(files), slices, slice]);
    for (const row of raw) rows.push(RollupRowSchema.parse(row));
  }
  return rows;
}
