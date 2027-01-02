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
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { knownPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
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
 * The plots the live map marks, by the label it shows: the plot's own name,
 * else its builder's. Nothing says when a builder was last there.
 */
function plots(db: Database): Pick<Places, "plots" | "plotsCapped"> {
  const rows = db
    .query<
      {
        uuid: string;
        plot: string | null;
        builder: string | null;
        x: number;
        z: number;
      },
      []
    >(
      `SELECT p.owner_uuid AS uuid, p.name AS plot,
         COALESCE(who.name, p.owner_name) AS builder,
         p.world_x AS x, p.world_z AS z
       FROM creative_plots AS p
       LEFT JOIN players AS who ON who.uuid = p.owner_uuid
       ORDER BY p.plot_z, p.plot_x`,
    )
    .all();
  const inside = rows.filter(
    ({ x, z }) =>
      Math.hypot(
        Math.abs(x) + CREATIVE_PLOT_HALF_WIDTH,
        Math.abs(z) + CREATIVE_PLOT_HALF_WIDTH,
      ) <= CREATIVE_BORDER_RADIUS,
  );
  const listed = new Set(countedPlayers(inside).map(({ uuid }) => uuid));
  const labelled = inside.map(({ uuid, plot, builder }) => {
    const named = plot?.trim() ?? "";
    if (named !== "") return { label: named };
    return { label: listed.has(uuid) ? knownPlayerName(builder, uuid) : null };
  });
  return { plots: labelled, plotsCapped: rows.length >= PLOTS_SENT };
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
    ...(world === "creative" ? plots(db) : { plots: [], plotsCapped: false }),
  };
}
