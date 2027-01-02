import type { Database } from "bun:sqlite";
import { UNKNOWN_PLAYER_NAME } from "@shepherdjerred/storm-stats/shared/player-name.ts";

/**
 * Stands in for a reset player in a match or run other people were in. A null
 * id already means a bot there.
 */
export const RESET_PLAYER_UUID = "00000000-0000-0000-0000-000000000000";

/** Rows about one player, with the time that decides if a reset clears them. */
const HISTORY_TABLES = [
  { table: "session_intervals", at: "started_at" },
  { table: "sessions", at: "started_at" },
  { table: "connection_bounces", at: "occurred_at" },
  { table: "connection_diagnostics", at: "occurred_at" },
  { table: "shard_events", at: "occurred_at" },
  { table: "advancement_events", at: "occurred_at" },
  { table: "feature_events", at: "occurred_at" },
  { table: "world_changes", at: "occurred_at" },
  { table: "daily_crystal_balances", at: "captured_at" },
  { table: "player_gameplay", at: "captured_at" },
  { table: "player_progression", at: "captured_at" },
  { table: "player_rwf_detail", at: "captured_at" },
  { table: "player_arena_detail", at: "captured_at" },
  { table: "player_vanilla_stats", at: "captured_at" },
  { table: "player_world_extras", at: "captured_at" },
  { table: "player_resources", at: "captured_at" },
  { table: "player_journey", at: "tracked_since" },
] as const;

/** Rows without a time of their own. They go when their parent's row goes. */
const CHILD_TABLES = [
  { table: "player_rwf_kits", parent: "player_rwf_detail" },
  { table: "player_bot_bonds", parent: "player_rwf_detail" },
  { table: "player_survival_arena", parent: "player_arena_detail" },
] as const;

/** Current values. The game sends the whole set again every few minutes. */
const CURRENT_TABLES = [
  { table: "friendships", player: "player_low" },
  { table: "friendships", player: "player_high" },
  { table: "creative_plots", player: "owner_uuid" },
  { table: "shop_merchants", player: "uuid" },
] as const;

const SHARED_GAMES = [
  { game: "rwf_matches", players: "rwf_match_players", id: "match_id" },
  { game: "arena_runs", players: "arena_run_players", id: "run_id" },
] as const;

type Reset = { readonly $player: string; readonly $resetAt: string };

/** A fight with someone else keeps their side. Every other fight goes. */
function clearFights(db: Database, reset: Reset): void {
  db.query(
    `DELETE FROM combat_events
     WHERE (killer_uuid = $player OR victim_uuid = $player)
       AND occurred_at <= $resetAt
       AND (combat_kind <> 'pvp'
         OR COALESCE(killer_uuid, $player) = COALESCE(victim_uuid, $player))`,
  ).run(reset);
  for (const [side, other] of [
    ["killer", "victim"],
    ["victim", "killer"],
  ] as const) {
    db.query(
      `UPDATE combat_events
       SET ${side}_uuid = NULL, ${side}_name = NULL,
           session_id = (
             SELECT s.session_id FROM sessions s
             WHERE s.session_id = combat_events.session_id
               AND s.player_uuid = combat_events.${other}_uuid
           )
       WHERE ${side}_uuid = $player AND occurred_at <= $resetAt`,
    ).run(reset);
  }
}

/** Dated by the start, since the player can't have started one after it. */
function clearGames(db: Database, reset: Reset): void {
  for (const { game, players, id } of SHARED_GAMES) {
    const games = db
      .query<{ id: string }, Reset>(
        `SELECT DISTINCT g.${id} AS id FROM ${players} p
         JOIN ${game} g ON g.${id} = p.${id}
         WHERE p.player_uuid = $player AND g.started_at <= $resetAt`,
      )
      .all(reset);
    const anonymise = db.query(
      `UPDATE ${players} SET player_uuid = ?, player_name = ?
       WHERE ${id} = ? AND player_uuid = ?`,
    );
    const others = db.query(
      `SELECT 1 FROM ${players} WHERE ${id} = ? AND player_uuid <> ?`,
    );
    for (const { id: gameId } of games) {
      anonymise.run(
        RESET_PLAYER_UUID,
        UNKNOWN_PLAYER_NAME,
        gameId,
        reset.$player,
      );
      if (others.get(gameId, RESET_PLAYER_UUID) === null) {
        db.query(`DELETE FROM ${players} WHERE ${id} = ?`).run(gameId);
        db.query(`DELETE FROM ${game} WHERE ${id} = ?`).run(gameId);
      }
    }
  }
}

/** Rebuilds the player's totals from what they did after the reset. */
function recountPlayer(db: Database, reset: Reset): void {
  const player = { $player: reset.$player };
  const seen = db
    .query<{ first: string | null; last: string | null }, { $player: string }>(
      `SELECT MIN(at) AS first, MAX(at) AS last FROM (
         SELECT started_at AS at FROM sessions WHERE player_uuid = $player
         UNION ALL SELECT ended_at FROM sessions WHERE player_uuid = $player
         UNION ALL SELECT ended_at FROM session_intervals WHERE player_uuid = $player
         UNION ALL SELECT captured_at FROM player_gameplay WHERE player_uuid = $player
         UNION ALL SELECT occurred_at FROM shard_events WHERE player_uuid = $player
         UNION ALL SELECT occurred_at FROM advancement_events WHERE player_uuid = $player
         UNION ALL SELECT occurred_at FROM combat_events
           WHERE killer_uuid = $player OR victim_uuid = $player
         UNION ALL SELECT r.ended_at FROM arena_runs r
           JOIN arena_run_players p ON p.run_id = r.run_id
           WHERE p.player_uuid = $player
       )`,
    )
    .get(player);
  const first = seen?.first ?? null;
  const last = seen?.last ?? null;
  if (first === null || last === null) {
    db.query("DELETE FROM players WHERE uuid = ?").run(reset.$player);
    return;
  }
  db.query(
    `UPDATE players SET
       first_seen_at = $first, last_seen_at = $last,
       nickname = CASE WHEN EXISTS (
         SELECT 1 FROM player_gameplay WHERE player_uuid = $player
       ) THEN nickname END,
       (connected_ms, active_ms, sessions_count, longest_session_ms,
        ping_min_ms, ping_max_ms, ping_sum_ms, ping_count) = (
         SELECT COALESCE(SUM(connected_ms), 0), COALESCE(SUM(active_ms), 0),
                COUNT(*), COALESCE(MAX(connected_ms), 0),
                MIN(ping_min_ms), MAX(ping_max_ms),
                COALESCE(SUM(CASE WHEN interval_ping_count > 0
                  THEN interval_ping_sum_ms ELSE ping_avg_ms END), 0),
                COALESCE(SUM(CASE WHEN interval_ping_count > 0
                  THEN interval_ping_count ELSE ping_avg_ms IS NOT NULL END), 0)
         FROM sessions WHERE player_uuid = $player
       ),
       (last_country_code, last_country_name, last_join_address) = (
         SELECT country_code, country_name, join_address FROM sessions
         WHERE player_uuid = $player ORDER BY started_at DESC LIMIT 1
       ),
       (pvp_kills, mob_kills, pvp_deaths, mob_deaths, env_deaths) = (
         SELECT COUNT(*) FILTER (WHERE killer_uuid = $player AND combat_kind = 'pvp'),
                COUNT(*) FILTER (WHERE killer_uuid = $player AND combat_kind = 'pve_kill'),
                COUNT(*) FILTER (WHERE victim_uuid = $player AND combat_kind = 'pvp'),
                COUNT(*) FILTER (WHERE victim_uuid = $player AND combat_kind = 'pve_death'),
                COUNT(*) FILTER (WHERE victim_uuid = $player AND combat_kind = 'env_death')
         FROM combat_events WHERE killer_uuid = $player OR victim_uuid = $player
       ),
       bounces_count = (
         SELECT COUNT(*) FROM connection_bounces WHERE player_uuid = $player
       )
     WHERE uuid = $player`,
  ).run({ ...player, $first: first, $last: last });
}

/**
 * Removes a player from every table that isn't a detail table. Totals that name
 * nobody stay, and so do staff records, which have reset events of their own.
 */
export function clearPlayerHistory(
  db: Database,
  playerUuid: string,
  resetAt: string,
): void {
  const reset: Reset = { $player: playerUuid, $resetAt: resetAt };
  clearFights(db, reset);
  clearGames(db, reset);
  for (const { table, at } of HISTORY_TABLES) {
    db.query(
      `DELETE FROM ${table} WHERE player_uuid = $player AND ${at} <= $resetAt`,
    ).run(reset);
  }
  for (const { table, parent } of CHILD_TABLES) {
    db.query(
      `DELETE FROM ${table} WHERE player_uuid = ?1
         AND NOT EXISTS (SELECT 1 FROM ${parent} WHERE player_uuid = ?1)`,
    ).run(playerUuid);
  }
  for (const { table, player } of CURRENT_TABLES) {
    db.query(`DELETE FROM ${table} WHERE ${player} = ?`).run(playerUuid);
  }
  db.query(
    `UPDATE shop_market_state SET top_merchants_json = (
       SELECT json_group_array(json(value)) FROM json_each(top_merchants_json)
       WHERE json_extract(value, '$.uuid') <> ?
     )`,
  ).run(playerUuid);
  recountPlayer(db, reset);
}
