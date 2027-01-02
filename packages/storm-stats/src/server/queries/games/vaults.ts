import type { Database } from "bun:sqlite";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sum } from "./people.ts";

/**
 * Daily vaults claimed by the named players, from each one's own total. The
 * per-run count is zero for every run sent before the plugin began recording it,
 * so it cannot answer this.
 */
export function vaultsClaimed(db: Database): number {
  const rows = db
    .query<{ uuid: string; vaults: number }, []>(
      "SELECT player_uuid AS uuid, vaults_claimed AS vaults FROM player_arena_detail",
    )
    .all();
  return sum(countedPlayers(rows), (row) => row.vaults);
}
