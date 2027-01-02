import type { Database } from "bun:sqlite";
import type { TownsResponse } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import { loadSettlements } from "./settlements.ts";
import { loadMostVisited } from "./visits.ts";

/**
 * Creative plots by who owns them now, not by who first built there. A plot's
 * own name isn't sent: it is often another player's, listed or not.
 */
function loadPlotOwners(db: Database): TownsResponse["plotOwners"] {
  const rows = db
    .query<{ uuid: string; name: string; plots: number }, []>(
      `SELECT owner_uuid AS uuid, MIN(owner_name) AS name, COUNT(*) AS plots
       FROM creative_plots
       GROUP BY owner_uuid`,
    )
    .all();
  const owners = rows.toSorted(
    (a, b) =>
      b.plots - a.plots ||
      a.name.localeCompare(b.name) ||
      a.uuid.localeCompare(b.uuid),
  );
  const skinHashOf = loadSkinHashLookup(db);
  return topPlayers(db, owners, owners.length).map(({ uuid, name, plots }) => ({
    owner: { uuid, name, skinHash: skinHashOf(uuid) },
    plots,
  }));
}

export function loadTowns(db: Database, now = new Date()): TownsResponse {
  const towns = loadSettlements(db).map(({ summary }) => summary);
  return {
    towns,
    plotOwners: loadPlotOwners(db),
    mostVisited: loadMostVisited(db, towns, now),
  };
}
