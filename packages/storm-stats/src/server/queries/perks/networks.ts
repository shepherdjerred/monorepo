/**
 * Stargate networks and their newest gates. A private network is for its owner
 * and invited players, so nothing about one is sent: only the game's public and
 * town kinds are read, and any other stays out. Gate owners' UUIDs stay on the
 * server except as a listed player.
 */
import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import type { PerkStargatesResponse } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import type { PerkPerson } from "./people.ts";

const SHOWN = 10;

/** True for a network anyone, or a whole town, may see. */
const OPEN_NETWORK = "stargate_networks.kind IN ('public', 'town')";

export function loadNetworks(
  db: Database,
): Pick<PerkStargatesResponse, "networks" | "networkCount"> {
  const all = db
    .query<{ name: string; town: string | null; gates: number }, []>(
      `SELECT name, town_name AS town, gate_count AS gates
       FROM stargate_networks
       WHERE ${OPEN_NETWORK} AND gate_count > 0`,
    )
    .all()
    // A tie goes to the name, as on Leaderboards.
    .toSorted((a, b) => b.gates - a.gates || a.name.localeCompare(b.name));
  return { networks: all.slice(0, SHOWN), networkCount: all.length };
}

export function loadNewestGates(
  db: Database,
  people: readonly PerkPerson[],
): PerkStargatesResponse["newest"] {
  const listed = new Map(people.map(({ player }) => [player.uuid, player]));
  const rows = db
    .query<{ network: string; uuid: string; builtAt: string }, []>(
      `SELECT network_name AS network, owner_uuid AS uuid,
              newest_built_at AS builtAt
       FROM stargate_gate_owners
       JOIN stargate_networks ON stargate_networks.name = network_name
       WHERE ${OPEN_NETWORK} AND newest_built_at IS NOT NULL
         AND ${sinceStatsStart("newest_built_at")}
       ORDER BY newest_built_at DESC, network_name, owner_uuid`,
    )
    .all();
  // The first row of a network is its newest gate, whoever built it.
  return [...Map.groupBy(rows, ({ network }) => network).values()]
    .flatMap(([newest]) => {
      if (newest === undefined) return [];
      const builder = listed.get(newest.uuid);
      return builder === undefined
        ? []
        : [{ network: newest.network, builder, builtAt: newest.builtAt }];
    })
    .slice(0, SHOWN);
}
