import type { Database } from "bun:sqlite";
import type { PlayerGameplaySnapshot } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { isCitizensNpcUuid } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { clearPlayerHistory } from "./clear-history.ts";

/**
 * Every detail table with rows about a player, its player column, and its
 * observation time when it has one. Rows seen after the reset are kept.
 * `clear-history.ts` has the older tables.
 */
const DETAIL_TABLES = [
  { table: "town_members", player: "player_uuid", at: null },
  { table: "daily_skill_levels", player: "player_uuid", at: "captured_at" },
  { table: "player_specializations", player: "player_uuid", at: "captured_at" },
  { table: "track_promotions", player: "player_uuid", at: "occurred_at" },
  { table: "daily_mining", player: "player_uuid", at: "captured_at" },
  { table: "shop_listings", player: "owner_uuid", at: null },
  { table: "seasonal_standings", player: "player_uuid", at: null },
  { table: "shared_play_optins", player: "player_uuid", at: null },
  { table: "rwf_kills", player: "killer_uuid", at: "occurred_at" },
  { table: "rwf_kills", player: "victim_uuid", at: "occurred_at" },
  { table: "stargate_gate_owners", player: "owner_uuid", at: "captured_at" },
] as const;

export function applyPlayerReset(
  db: Database,
  playerUuid: string,
  resetAt: string,
): void {
  db.query(
    `INSERT INTO player_resets (player_uuid, reset_at, cleared_all) VALUES (?, ?, 1)
     ON CONFLICT(player_uuid) DO UPDATE SET reset_at = MAX(reset_at, excluded.reset_at)`,
  ).run(playerUuid, resetAt);
  // Delete the entire shared result so timelines, names and derived scores agree.
  db.query(`DELETE FROM duel_matches WHERE ended_at <= ? AND EXISTS (
      SELECT 1 FROM json_each(summary, '$.players') p
      WHERE json_extract(p.value, '$.uuid') = ?
    )`).run(resetAt, playerUuid);
  for (const { table, player, at } of DETAIL_TABLES) {
    const seen = at === null ? "1" : `${at} <= $resetAt`;
    db.query(
      `DELETE FROM ${table} WHERE ${player} = $playerUuid AND ${seen}`,
    ).run({ $playerUuid: playerUuid, $resetAt: resetAt });
  }
  clearPlayerHistory(db, playerUuid, resetAt);
}

/**
 * Resets stored by a build that cleared only the detail tables still have to
 * clear the rest. The detail tables are left alone: the game has sent those
 * players' new details since, and won't repeat them.
 */
export function finishStoredResets(db: Database): void {
  const tracked = db
    .query("SELECT 1 FROM pragma_table_info('player_resets') WHERE name = ?")
    .get("cleared_all");
  if (tracked === null) {
    db.run(
      "ALTER TABLE player_resets ADD COLUMN cleared_all INTEGER NOT NULL DEFAULT 0;",
    );
  }
  db.transaction(() => {
    const resets = db
      .query<{ player_uuid: string; reset_at: string }, []>(
        "SELECT player_uuid, reset_at FROM player_resets WHERE cleared_all = 0",
      )
      .all();
    for (const { player_uuid: playerUuid, reset_at: resetAt } of resets) {
      clearPlayerHistory(db, playerUuid, resetAt);
    }
    db.run("UPDATE player_resets SET cleared_all = 1 WHERE cleared_all = 0");
  })();
}

/** Whether what was seen of a player at `at` was wiped by a later `/reset`. */
export function wasReset(
  db: Database,
  playerUuid: string,
  at: string,
): boolean {
  return (
    db
      .query<{ found: number }, [string, string]>(
        "SELECT 1 AS found FROM player_resets WHERE player_uuid = ? AND reset_at >= ?",
      )
      .get(playerUuid, at) !== null
  );
}

/** Leaves out NPCs, and players read before their reset. */
export function snapshotsToStore(
  db: Database,
  snapshots: readonly PlayerGameplaySnapshot[],
): PlayerGameplaySnapshot[] {
  return snapshots.filter(
    ({ playerUuid, capturedAt }) =>
      !isCitizensNpcUuid(playerUuid) && !wasReset(db, playerUuid, capturedAt),
  );
}
