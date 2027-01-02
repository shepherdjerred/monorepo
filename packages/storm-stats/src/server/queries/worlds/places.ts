/** What stands in a world: towns, camps and Creative plots. Not who is there. */
import type { Database } from "bun:sqlite";
import {
  PLOTS_SENT,
  type Days,
  type WorldId,
  type WorldResponse,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import {
  CREATIVE_BORDER_RADIUS,
  CREATIVE_PLOT_HALF_WIDTH,
} from "@shepherdjerred/storm-stats/shared/next/worlds-content.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { tally } from "./population.ts";

type Places = WorldResponse["places"];

const BANDS = [0, 1000, 2500, 5000] as const;

type Home = {
  readonly name: string;
  readonly kind: string;
  readonly claims: number;
  readonly created: string | null;
  readonly x: number | null;
  readonly z: number | null;
};

function distances(homes: readonly Home[]): Places["distances"] {
  const blocks = homes.flatMap(({ x, z }) =>
    x === null || z === null ? [] : [Math.hypot(x, z)],
  );
  if (blocks.length === 0) return [];
  return BANDS.map((from, index) => {
    const to = BANDS[index + 1] ?? null;
    const found = blocks.filter(
      (far) => far >= from && (to === null || far < to),
    ).length;
    return { from, to, places: found };
  });
}

/** Camps made on each of the days. A camp's name holds its owner's, so none. */
function newCamps(camps: readonly Home[], days: Days): Places["newCamps"] {
  if (days === null) return [];
  const made = camps.flatMap(({ created }) => {
    if (created === null) return [];
    const day = toPacificDay(created);
    return day >= days.from && day <= days.to ? [day] : [];
  });
  return tally(made, (day) => day)
    .map(({ key, total }) => ({ day: key, camps: total }))
    .toSorted((a, b) => a.day.localeCompare(b.day));
}

/**
 * Plots inside the border, and how many each listed player has built. A plot's
 * own name isn't sent: it is often another player's, listed or not.
 */
function plots(db: Database): Pick<Places, "plots" | "plotsCapped"> {
  const rows = db
    .query<{ uuid: string; name: string; x: number; z: number }, []>(
      `SELECT p.owner_uuid AS uuid, COALESCE(who.name, p.owner_name) AS name,
         p.world_x AS x, p.world_z AS z
       FROM creative_plots AS p
       LEFT JOIN players AS who ON who.uuid = p.owner_uuid`,
    )
    .all();
  const inside = rows.filter(
    ({ x, z }) =>
      Math.hypot(
        Math.abs(x) + CREATIVE_PLOT_HALF_WIDTH,
        Math.abs(z) + CREATIVE_PLOT_HALF_WIDTH,
      ) <= CREATIVE_BORDER_RADIUS,
  );
  const builders = [...Map.groupBy(inside, ({ uuid }) => uuid).values()]
    .flatMap((owned) => {
      const [first] = owned;
      return first === undefined
        ? []
        : [{ uuid: first.uuid, name: first.name, plots: owned.length }];
    })
    .toSorted(
      (a, b) =>
        b.plots - a.plots ||
        a.name.localeCompare(b.name) ||
        a.uuid.localeCompare(b.uuid),
    );
  return {
    plots: {
      total: inside.length,
      builders: topPlayers(db, builders, builders.length).map(
        ({ name, plots: built }) => ({ name, plots: built }),
      ),
    },
    plotsCapped: rows.length >= PLOTS_SENT,
  };
}

export function places(db: Database, world: WorldId, month: Days): Places {
  const homes = db
    .query<Home, [string]>(
      `SELECT name, kind, claims, created_at AS created,
         home_x AS x, home_z AS z
       FROM towns_directory WHERE home_world = ?1
       ORDER BY claims DESC, name`,
    )
    .all(world);
  const towns = homes.filter(({ kind }) => kind === "town");
  const camps = homes.filter(({ kind }) => kind === "camp");
  return {
    towns: towns.map(({ name, claims }) => ({ name, claims })),
    camps: camps.length,
    distances: distances([...towns, ...camps]),
    newCamps: newCamps(camps, month),
    ...(world === "creative"
      ? plots(db)
      : { plots: { total: 0, builders: [] }, plotsCapped: false }),
  };
}
