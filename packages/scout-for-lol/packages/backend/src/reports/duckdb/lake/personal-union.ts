import type { DuckDbColumnType } from "@scout-for-lol/data";
import {
  PERSONAL_LAKE_TABLES,
  type PersonalLakeTable,
} from "#src/report-lake/personal/personal-lake.ts";
import type { MainStoreRows } from "#src/reports/duckdb/lake/files.ts";
import type { PersonalGames } from "#src/reports/duckdb/lake/personal-games.ts";
import type {
  LakeBoundParam as BoundParam,
  LakeSqlFragment as SqlFragment,
} from "#src/reports/duckdb/lake/sql-fragment-types.ts";

/** The personal store as one read sees it: its files, and what may come out. */
export type PersonalStoreRead = {
  readonly tables: Readonly<Record<PersonalLakeTable, readonly string[]>>;
  readonly games: PersonalGames;
  /** SHA-256 of every erased player's PUUID. Their names never come out. */
  readonly erased: readonly string[];
};

/** What a page shows for a player who asked to be erased. */
export const REMOVED_PLAYER_NAME = "Removed player";

/** What each identity column becomes in an erased player's row. */
const REMOVED_IDENTITY: Readonly<Record<string, string>> = {
  puuid: "NULL",
  riot_id_game_name: `'${REMOVED_PLAYER_NAME}'`,
  riot_id_tagline: "''",
  summoner_name: "NULL",
  participant_kind: "'unresolved'",
};

/**
 * `columns` of a relation that has a `puuid`, without the erased players'
 * identities. The flag is worked out once per row, from the real PUUID.
 */
function withoutErased(
  relation: SqlFragment,
  columns: readonly string[],
  erased: readonly string[],
): SqlFragment {
  if (erased.length === 0 || !columns.includes("puuid")) return relation;
  const projection = columns
    .map((column) => {
      const removed = REMOVED_IDENTITY[column];
      return removed === undefined
        ? column
        : `CASE WHEN is_erased THEN ${removed} ELSE ${column} END AS ${column}`;
    })
    .join(", ");
  return {
    sql: `SELECT ${projection} FROM (SELECT *, COALESCE(sha256(puuid) IN (SELECT unnest(?)), FALSE) AS is_erased FROM (${relation.sql}))`,
    params: [{ kind: "list", values: [...erased] }, ...relation.params],
  };
}

/**
 * The personal store's rows a read may see: only games in
 * `personal.games`, and for the `own` view only the viewer's own rows in them.
 * The caller's predicate runs over that, after the erased names are gone, so
 * asking for an erased player finds nothing.
 */
function personalRows(input: {
  personal: PersonalStoreRead;
  table: PersonalLakeTable;
  columns: Readonly<Record<string, DuckDbColumnType>>;
  predicate: SqlFragment;
}): SqlFragment | undefined {
  const files = input.personal.tables[input.table];
  const { view, games } = input.personal.games;
  if (files.length === 0 || games.length === 0) return undefined;
  const columns = Object.keys(input.columns);
  const matchIds = games.map((game) => game.matchId);
  const clauses = ["match_id IN (SELECT unnest(?))"];
  const params: BoundParam[] = [
    { kind: "list", values: [...files] },
    { kind: "list", values: matchIds },
  ];
  if (view === "own" && input.table === "matches") {
    clauses.push("(match_id, puuid) IN (SELECT (unnest(?), unnest(?)))");
    params.push(
      { kind: "list", values: matchIds },
      { kind: "list", values: games.map((game) => game.puuid) },
    );
  }
  const visible = withoutErased(
    {
      sql: `SELECT ${columns.join(", ")} FROM read_parquet(?) WHERE ${clauses.join(" AND ")}`,
      params,
    },
    columns,
    input.personal.erased,
  );
  return input.predicate.sql.length === 0
    ? visible
    : {
        sql: `SELECT * FROM (${visible.sql}) WHERE ${input.predicate.sql}`,
        params: [...visible.params, ...input.predicate.params],
      };
}

/**
 * The main store's rows, plus the saved games it doesn't have. A game in both
 * is read from the main store, whole, so it is never counted twice.
 *
 * On one game's own page the main store's rows lose erased names too: that
 * store is never cleaned.
 */
export function withPersonalGames(
  personal: PersonalStoreRead,
  input: MainStoreRows,
): SqlFragment | undefined {
  const { trackedMatchIds } = input;
  // A table the personal store lacks, such as timelines, is left as it is.
  const table = PERSONAL_LAKE_TABLES.find((name) => name === input.table);
  const columns = Object.keys(input.columns);
  const tracked =
    input.tracked !== undefined && personal.games.view === "game"
      ? withoutErased(input.tracked, columns, personal.erased)
      : input.tracked;
  const rows = table && personalRows({ ...input, personal, table });
  if (rows === undefined) return tracked;
  const saved =
    trackedMatchIds === undefined
      ? rows
      : {
          sql: `SELECT s.* FROM (${rows.sql}) s ANTI JOIN (${trackedMatchIds.sql}) k ON s.match_id = k.match_id`,
          params: [...rows.params, ...trackedMatchIds.params],
        };
  if (tracked === undefined) return saved;
  return {
    sql: `SELECT * FROM (${tracked.sql}) UNION ALL BY NAME ${saved.sql}`,
    params: [...tracked.params, ...saved.params],
  };
}
