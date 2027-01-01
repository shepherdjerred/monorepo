import { MATCH_LAKE_COLUMNS } from "@scout-for-lol/data/model/reports/lake-columns.ts";
import {
  buildUnionSource,
  GAME_CREATED_MS_SQL,
  type LakeFiles,
} from "#src/reports/duckdb/lake.ts";
import { MODE_SQL, OTHER_MODE_SQL } from "#src/reports/duckdb/column-map.ts";
import { frag, seq } from "#src/reports/duckdb/sql-fragment.ts";

/**
 * How a game compares with the player's earlier ones: `win_streak` and
 * `is_personal_best_kills`.
 *
 * Both need games from before the query's window, so they are read from the
 * whole recorded history of the scope's accounts, whatever the query filters
 * by. Only tracked games count, never crawled ones. A player is a person: all
 * their accounts share one history, and a match is one game in it.
 *
 * A streak runs across every queue. A best is among games of one mode, because
 * an ARAM or Arena game has far more kills than one on Summoner's Rift.
 */

/** Earlier games of a mode a player needs before a best means anything. */
const PERSONAL_BEST_MIN_GAMES = 20;

/** All a history reads. Every column here is read for the whole lake. */
const FORM_LAKE_COLUMNS = {
  match_id: MATCH_LAKE_COLUMNS.match_id,
  puuid: MATCH_LAKE_COLUMNS.puuid,
  game_creation_at: MATCH_LAKE_COLUMNS.game_creation_at,
  game_start_at: MATCH_LAKE_COLUMNS.game_start_at,
  queue: MATCH_LAKE_COLUMNS.queue,
  win: MATCH_LAKE_COLUMNS.win,
  kills: MATCH_LAKE_COLUMNS.kills,
  early_surrendered: MATCH_LAKE_COLUMNS.early_surrendered,
  end_of_game_result: MATCH_LAKE_COLUMNS.end_of_game_result,
} as const;

/** A remake has no result. The same rule as the match page's. */
const REMAKE =
  "(coalesce(h.early_surrendered, false) OR coalesce(h.end_of_game_result, 'GameComplete') <> 'GameComplete')";

const IN_ORDER = "ORDER BY created_ms, match_id ROWS";
const EARLIER_IN_MODE = `(PARTITION BY player_id, mode ${IN_ORDER} BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)`;

/** Reads the `accounts` CTE, so only a tracked scope may join it. */
export function formLookup(files: LakeFiles) {
  if (files.personal !== undefined) {
    throw new Error("A player's history must read their saved games first.");
  }
  const history = buildUnionSource({
    parquetFiles: files.matchesParquet,
    stagingFiles: files.matchesStaging,
    columns: FORM_LAKE_COLUMNS,
    dedupe: "none",
    predicate: frag("puuid IN (SELECT puuid FROM accounts)"),
  });
  if (history === undefined) {
    throw new Error("A player's history needs the matches the query reads.");
  }
  return {
    cte: seq(
      `form_rows AS (SELECT h.match_id, a.player_id, ${GAME_CREATED_MS_SQL} AS created_ms, h.queue, h.win, h.kills, ${REMAKE} AS remake FROM (`,
      history,
      ") h JOIN accounts a ON a.puuid = h.puuid), ",
      // A row's copies, and a player's two accounts in one match, are one game.
      // Grouping them takes less memory than the window other reads use.
      `form_games AS (SELECT player_id, match_id, min(created_ms) AS created_ms, any_value(${MODE_SQL}) AS mode, bool_or(win) AS win, max(kills) AS kills FROM form_rows GROUP BY player_id, match_id HAVING NOT bool_or(remake)), `,
      // Every win since a loss shares that loss's number, so a win's place
      // among them is the streak.
      `form_runs AS (SELECT *, count(*) FILTER (WHERE win IS NOT TRUE) OVER (PARTITION BY player_id ${IN_ORDER} UNBOUNDED PRECEDING) AS losses, `,
      `count(*) OVER ${EARLIER_IN_MODE} AS earlier_games, max(kills) OVER ${EARLIER_IN_MODE} AS earlier_best FROM form_games), `,
      `form_dim AS (SELECT player_id, match_id, CASE WHEN win THEN (count(*) FILTER (WHERE win) OVER (PARTITION BY player_id, losses ${IN_ORDER} UNBOUNDED PRECEDING))::INTEGER ELSE 0 END AS win_streak, `,
      `(mode <> ${OTHER_MODE_SQL} AND earlier_games >= ${PERSONAL_BEST_MIN_GAMES.toString()} AND coalesce(kills > earlier_best, false)) AS is_personal_best_kills FROM form_runs)`,
    ),
    joins:
      " LEFT JOIN accounts fa ON fa.puuid = m.puuid LEFT JOIN form_dim fd ON fd.match_id = m.match_id AND fd.player_id = fa.player_id",
    items: [
      "fd.win_streak AS win_streak",
      "fd.is_personal_best_kills AS is_personal_best_kills",
    ],
  };
}
