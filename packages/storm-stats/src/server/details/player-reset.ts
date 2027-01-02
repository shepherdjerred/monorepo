import type { Database } from "bun:sqlite";

/**
 * Every detail table with rows about a player, its player column, and its
 * observation time when it has one. Rows seen after the reset are kept.
 */
const PLAYER_TABLES = [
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
    `INSERT INTO player_resets (player_uuid, reset_at) VALUES (?, ?)
     ON CONFLICT(player_uuid) DO UPDATE SET reset_at = MAX(reset_at, excluded.reset_at)`,
  ).run(playerUuid, resetAt);
  // Delete the entire shared result so timelines, names and derived scores agree.
  db.query(`DELETE FROM duel_matches WHERE ended_at <= ? AND EXISTS (
      SELECT 1 FROM json_each(summary, '$.players') p
      WHERE json_extract(p.value, '$.uuid') = ?
    )`).run(resetAt, playerUuid);
  for (const { table, player, at } of PLAYER_TABLES) {
    const seen = at === null ? "1" : `${at} <= $resetAt`;
    db.query(
      `DELETE FROM ${table} WHERE ${player} = $playerUuid AND ${seen}`,
    ).run({ $playerUuid: playerUuid, $resetAt: resetAt });
  }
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
