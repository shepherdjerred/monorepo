import type { Database } from "bun:sqlite";
import type { TownsResponse } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import { loadSettlements } from "./settlements.ts";
import { loadMostVisited } from "./visits.ts";

type PlotRow = { uuid: string; name: string; plotName: string | null };

/** Creative plots by who owns them now, not by who first built there. */
function loadPlotOwners(db: Database): TownsResponse["plotOwners"] {
  const rows = db
    .query<PlotRow, []>(
      `SELECT owner_uuid AS uuid, owner_name AS name, name AS plotName
       FROM creative_plots
       ORDER BY plot_x, plot_z`,
    )
    .all();
  const owners = [...Map.groupBy(rows, ({ uuid }) => uuid).values()]
    .flatMap((plots) => {
      const [first] = plots;
      if (first === undefined) return [];
      const names = plots.flatMap(({ plotName }) => {
        const name = plotName?.trim() ?? "";
        return name === "" ? [] : [name];
      });
      return [
        { uuid: first.uuid, name: first.name, plots: plots.length, names },
      ];
    })
    .toSorted((a, b) => b.plots - a.plots || a.name.localeCompare(b.name));
  const skinHashOf = loadSkinHashLookup(db);
  return topPlayers(db, owners, owners.length).map(
    ({ uuid, name, plots, names }) => ({
      owner: { uuid, name, skinHash: skinHashOf(uuid) },
      plots,
      names,
    }),
  );
}

export function loadTowns(db: Database, now = new Date()): TownsResponse {
  const towns = loadSettlements(db).map(({ summary }) => summary);
  return {
    towns,
    plotOwners: loadPlotOwners(db),
    mostVisited: loadMostVisited(db, towns, now),
  };
}
