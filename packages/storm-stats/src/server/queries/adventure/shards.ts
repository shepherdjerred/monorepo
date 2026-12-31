import type { Database } from "bun:sqlite";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import type { ShardsResponse } from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { TOP_TIER } from "@shepherdjerred/storm-stats/server/queries/overview/events-log.ts";
import { people } from "./people.ts";

const LATELY_LISTED = 14;

export type Attempt = {
  readonly id: string;
  readonly at: string;
  readonly uuid: string;
  readonly name: string;
  readonly item: string;
  readonly tier: number;
  readonly outcome: string;
};

/** Every counted attempt since 2026, oldest first. */
export function shardAttempts(db: Database): Attempt[] {
  return countedPlayers(
    db
      .query<Attempt, []>(
        `SELECT event_id AS id, occurred_at AS at, player_uuid AS uuid,
                player_name AS name, item_material AS item, to_tier AS tier,
                outcome
         FROM shard_events
         WHERE ${sinceStatsStart("occurred_at")}
         ORDER BY occurred_at, event_id`,
      )
      .all(),
  );
}

export function queryShards(db: Database): ShardsResponse {
  const who = people(db);
  const attempts = shardAttempts(db);
  const forged = attempts.filter(({ outcome }) => outcome === "upgraded");
  return {
    upgrades: forged.length,
    unsuccessful: attempts.length - forged.length,
    best: Math.max(0, ...forged.map(({ tier }) => tier)),
    tiers: Array.from({ length: TOP_TIER }, (_, index) => ({
      tier: index + 1,
      count: forged.filter(({ tier }) => tier === index + 1).length,
    })),
    lately: who
      .named(forged.toReversed())
      .slice(0, LATELY_LISTED)
      .map((forge) => ({
        id: forge.id,
        at: forge.at,
        player: who.player(forge),
        item: forge.item.toLowerCase(),
        tier: forge.tier,
      })),
  };
}
