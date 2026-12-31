import type { Database } from "bun:sqlite";
import type { OverviewFirstsResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { firstColosseumClear, firstForges } from "./events-log.ts";
import { playerLookup } from "./people.ts";

/** Lower tiers are too common for a first to mean much. */
const LOWEST_TIER_LISTED = 3;
const TOP_TIER = 5;
const TIERS_LISTED = 2;

type First = OverviewFirstsResponse["firsts"][number];

/**
 * Who did each thing first, newest first. When the one who did may not be named, the first
 * is left out rather than credited to whoever came second.
 */
export function loadOverviewFirsts(db: Database): OverviewFirstsResponse {
  const playerOf = playerLookup(db);
  const forges = firstForges(db);
  const best = Math.max(0, ...forges.keys());
  const firsts: { readonly at: string; readonly first: First }[] = [];
  for (
    let tier = best;
    tier >= Math.max(LOWEST_TIER_LISTED, best - TIERS_LISTED + 1);
    tier -= 1
  ) {
    const forge = forges.get(tier);
    if (forge === undefined) continue;
    const player = playerOf(forge.uuid);
    if (player !== null)
      firsts.push({
        at: forge.at,
        first: {
          kind: "shard",
          tier,
          item: forge.material.toLowerCase(),
          day: toPacificDay(forge.at),
          player,
        },
      });
  }
  const clear = firstColosseumClear(db, playerOf);
  if (clear !== null && clear !== undefined) {
    const { at, player, others } = clear;
    firsts.push({
      at,
      first: {
        kind: "arena",
        arena: "colosseum",
        day: toPacificDay(at),
        others,
        player,
      },
    });
  }
  return {
    firsts: firsts
      .toSorted((a, b) => b.at.localeCompare(a.at))
      .map(({ first }) => first),
    openTier: best > 0 && best < TOP_TIER ? best + 1 : null,
  };
}
