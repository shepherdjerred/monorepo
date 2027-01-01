import type { DuckDbColumnType } from "@scout-for-lol/data";
import {
  CRAWL_MATCH_LAKE_COLUMNS,
  CRAWL_MATCH_TEAM_BAN_LAKE_COLUMNS,
  CRAWL_MATCH_TEAM_LAKE_COLUMNS,
  CRAWL_TIMELINE_EVENT_LAKE_COLUMNS,
  CRAWL_TIMELINE_EVENT_PARTICIPANT_LAKE_COLUMNS,
} from "#src/report-lake/crawl/crawl-lake-schema.ts";
import { duckDbColumnsSpec } from "#src/report-lake/schema.ts";
import {
  crawlFilePaths,
  type CrawlFile,
} from "#src/reports/duckdb/lake/crawl-files.ts";
import type { LakeFiles } from "#src/reports/duckdb/lake/files.ts";
import { withPersonalGames } from "#src/reports/duckdb/lake/personal-union.ts";
import type {
  LakeBoundParam as BoundParam,
  LakeSqlFragment as SqlFragment,
} from "#src/reports/duckdb/lake/sql-fragment-types.ts";
import {
  includesCrawl,
  type LakePopulation,
} from "#src/reports/duckdb/lake/population.ts";

/**
 * The crawl branch of a lake source, and how it joins the tracked one.
 *
 * For the `all` population a source is the tracked relation (parquet ∪
 * staging, deduped exactly as before) UNION ALL BY NAME the crawl table's
 * rows. Two rules make that union correct and cheap:
 *
 * - **No dedupe window on the crawl branch.** The crawl stores a match once
 *   (`CrawlMatch` is keyed by match id and the fold's ledger never folds a
 *   segment twice), so its rows are already unique per key; a window over
 *   millions of crawl rows would cost memory for nothing.
 * - **A tracked match always wins.** The crawl can fetch a match Scout also
 *   tracks (it seeds from tracked games' participants). The crawl branch is
 *   anti-joined on `match_id` against every tracked match id — unfiltered, so
 *   a tracked match the query's predicate excludes is not read back from the
 *   crawl instead — and a game is never counted twice.
 * - **An erased player is gone at once.** While an erasure's lake rewrite has
 *   not published, its hash is in `LakeFiles.crawlTombstones` and the branch
 *   is anti-joined on every crawled match naming that player.
 *
 * Columns the crawl table lacks (the reduced timeline's frame fields, the
 * tracked timeline's partitioning) read as NULL, and the predicate is applied
 * over that projection so it may name them.
 *
 * `provenance` ('tracked' or 'crawl') is a constant added per branch: always
 * for `all`, and for `tracked` only when the read asks for it, so a tracked
 * read that does not name it compiles to exactly the SQL it did before.
 */

export type SourceOptions = {
  population?: LakePopulation | undefined;
  /** Add the `provenance` column ('tracked' | 'crawl'). */
  provenance?: boolean | undefined;
};

type Columns = Readonly<Record<string, DuckDbColumnType>>;

/** The tables the crawl has too, and where. */
const CRAWL_TABLES = {
  matches: { files: "matches", columns: CRAWL_MATCH_LAKE_COLUMNS },
  match_teams: { files: "matchTeams", columns: CRAWL_MATCH_TEAM_LAKE_COLUMNS },
  match_team_bans: {
    files: "matchTeamBans",
    columns: CRAWL_MATCH_TEAM_BAN_LAKE_COLUMNS,
  },
  timeline_events: {
    files: "timelineEvents",
    columns: CRAWL_TIMELINE_EVENT_LAKE_COLUMNS,
  },
  timeline_event_participants: {
    files: "timelineEventParticipants",
    columns: CRAWL_TIMELINE_EVENT_PARTICIPANT_LAKE_COLUMNS,
  },
} as const satisfies Record<
  string,
  { files: keyof LakeFiles["crawl"]; columns: Columns }
>;

/** Every tracked match id, parquet and staging, for the crawl anti-join. */
function trackedMatchKeys(files: LakeFiles): SqlFragment | undefined {
  const branches: string[] = [];
  const params: BoundParam[] = [];
  if (files.matchesParquet.length > 0) {
    branches.push("SELECT match_id FROM read_parquet(?)");
    params.push({ kind: "list", values: files.matchesParquet });
  }
  if (files.matchesStaging.length > 0) {
    branches.push(
      `SELECT match_id FROM read_json(?, format='newline_delimited', columns=${duckDbColumnsSpec({ match_id: "VARCHAR" })})`,
    );
    params.push({ kind: "list", values: files.matchesStaging });
  }
  return branches.length === 0
    ? undefined
    : { sql: branches.join(" UNION "), params };
}

function crawlProjection(
  columns: Readonly<Record<string, DuckDbColumnType>>,
  available: Readonly<Record<string, DuckDbColumnType>>,
): string {
  return Object.entries(columns)
    .map(([name, type]) =>
      name in available ? name : `CAST(NULL AS ${type}) AS ${name}`,
    )
    .join(", ");
}

/**
 * Every crawled match naming a tombstoned player, from the same build's
 * `matches_crawl` files. A match is dropped whole, as the fold drops it, so
 * no table of the crawl branch shows any part of it.
 */
function tombstonedMatchIds(files: LakeFiles): SqlFragment | undefined {
  if (files.crawlTombstones.length === 0) return undefined;
  if (files.crawl.matches.length === 0) {
    throw new Error(
      "Crawl tombstones need the build's matches_crawl files to find the matches they hide",
    );
  }
  return {
    sql: "SELECT DISTINCT match_id FROM read_parquet(?, hive_partitioning = false) WHERE puuid IS NOT NULL AND sha256(puuid) IN (SELECT unnest(?))",
    params: [
      { kind: "list", values: crawlFilePaths(files.crawl.matches) },
      { kind: "list", values: [...files.crawlTombstones] },
    ],
  };
}

function crawlBranch(input: {
  files: LakeFiles;
  crawlFiles: readonly CrawlFile[];
  columns: Readonly<Record<string, DuckDbColumnType>>;
  crawlColumns: Readonly<Record<string, DuckDbColumnType>>;
  predicate: SqlFragment;
}): SqlFragment {
  const where =
    input.predicate.sql.length > 0 ? ` WHERE ${input.predicate.sql}` : "";
  const visible = `SELECT * FROM (SELECT ${crawlProjection(input.columns, input.crawlColumns)}, 'crawl' AS provenance FROM read_parquet(?, hive_partitioning = false))${where}`;
  const visibleParams: BoundParam[] = [
    { kind: "list", values: crawlFilePaths(input.crawlFiles) },
    ...input.predicate.params,
  ];
  const tombstoned = tombstonedMatchIds(input.files);
  const rows =
    tombstoned === undefined
      ? visible
      : `SELECT v.* FROM (${visible}) v ANTI JOIN (${tombstoned.sql}) t ON v.match_id = t.match_id`;
  const rowParams: BoundParam[] =
    tombstoned === undefined
      ? visibleParams
      : [...visibleParams, ...tombstoned.params];
  const keys = trackedMatchKeys(input.files);
  if (keys === undefined) return { sql: rows, params: rowParams };
  return {
    sql: `SELECT c.* FROM (${rows}) c ANTI JOIN (${keys.sql}) k ON c.match_id = k.match_id`,
    params: [...rowParams, ...keys.params],
  };
}

/**
 * The tracked source for `options.population`, with the crawl branch and
 * `provenance` added as the options ask. Returns `tracked` unchanged for a
 * tracked read that does not ask for `provenance`.
 *
 * A read that passed a person's own games also gets those the main store
 * lacks (`personal-union.ts`). They never mix with the crawl: one is for its
 * owner only, and the other is open to everyone.
 */
export function withPopulation(input: {
  files: LakeFiles;
  tracked: SqlFragment | undefined;
  table: keyof typeof CRAWL_TABLES;
  columns: Readonly<Record<string, DuckDbColumnType>>;
  predicate: SqlFragment;
  options: SourceOptions;
}): SqlFragment | undefined {
  const all = includesCrawl(input.options.population);
  const { personal } = input.files;
  if (all && personal !== undefined) {
    throw new Error("A read of someone's saved games can't read the crawl too");
  }
  const tracked =
    personal === undefined
      ? input.tracked
      : withPersonalGames({
          ...input,
          personal,
          trackedMatchIds: trackedMatchKeys(input.files),
        });
  if (!all && input.options.provenance !== true) return tracked;
  const crawl = CRAWL_TABLES[input.table];
  const crawlFiles = input.files.crawl[crawl.files];
  const branches: SqlFragment[] = [];
  if (tracked !== undefined) {
    branches.push({
      sql: `SELECT *, 'tracked' AS provenance FROM (${tracked.sql})`,
      params: tracked.params,
    });
  }
  if (all && crawlFiles.length > 0) {
    branches.push(
      crawlBranch({
        files: input.files,
        crawlFiles,
        columns: input.columns,
        crawlColumns: crawl.columns,
        predicate: input.predicate,
      }),
    );
  }
  const [first, second] = branches;
  if (first === undefined) return undefined;
  if (second === undefined) return first;
  return {
    sql: `${first.sql} UNION ALL BY NAME ${second.sql}`,
    params: [...first.params, ...second.params],
  };
}
