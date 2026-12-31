/**
 * Stargate networks and their newest gates, for listed players only. Gate
 * owners' UUIDs stay on the server except as a listed player.
 */
import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import type { PerkStargatesResponse } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import type { PerkPerson } from "./people.ts";

const NEWEST_SHOWN = 8;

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
       WHERE newest_built_at IS NOT NULL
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
    .slice(0, NEWEST_SHOWN);
}

export function loadNetworks(
  db: Database,
  people: readonly PerkPerson[],
): PerkStargatesResponse["networks"] {
  const listed = new Map(people.map(({ player }) => [player.name, player]));
  return db
    .query<
      { name: string; owner: string; town: string | null; gates: number },
      []
    >(
      `SELECT name, owner_name AS owner, town_name AS town, gate_count AS gates
       FROM stargate_networks
       WHERE owner_name IS NOT NULL AND gate_count > 0
       ORDER BY gate_count DESC, name`,
    )
    .all()
    .flatMap((network) => {
      const owner = listed.get(network.owner);
      return owner === undefined ? [] : [{ ...network, owner }];
    });
}
