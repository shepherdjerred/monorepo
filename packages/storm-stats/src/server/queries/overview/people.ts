import type { Database } from "bun:sqlite";
import type { OverviewPlayer } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";

/**
 * Who the Overview may name: a named person who has played since records
 * began. Anyone else is null, so whatever is about them is left out.
 */
export function playerLookup(
  db: Database,
): (uuid: string) => OverviewPlayer | null {
  const skinHashOf = loadSkinHashLookup(db);
  const name = db.query<{ name: string }, [string]>(
    "SELECT name FROM players WHERE uuid = ?",
  );
  return (uuid) => {
    const row = name.get(uuid);
    if (row === null) return null;
    const [shown] = topPlayers(db, [{ uuid, name: row.name }], 1);
    return shown === undefined
      ? null
      : { ...shown, skinHash: skinHashOf(uuid) };
  };
}
