import type { Database } from "bun:sqlite";
import type { OverviewFirstsResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { loadArenaRuns, loadForges, runTeam } from "./events-log.ts";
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
  const forges = loadForges(db);
  const best = Math.max(0, ...forges.map(({ tier }) => tier));
  const firsts: { readonly at: string; readonly first: First }[] = [];
  for (
    let tier = best;
    tier >= Math.max(LOWEST_TIER_LISTED, best - TIERS_LISTED + 1);
    tier -= 1
  ) {
    const forge = forges.find((entry) => entry.tier >= tier);
    if (forge === undefined) continue;
    const player = playerOf(forge.uuid);
    if (player !== null)
      firsts.push({
        at: forge.at,
        first: { kind: "shard", tier, day: toPacificDay(forge.at), player },
      });
  }
  const wins = loadArenaRuns(db).filter(({ victory }) => victory === 1);
  for (const [arena, runs] of Map.groupBy(wins, (run) => run.arena)) {
    const [run] = runs;
    if (run === undefined) continue;
    const team = runTeam(db, run.id, playerOf);
    if (team !== null)
      firsts.push({
        at: run.at,
        first: {
          kind: "arena",
          arena,
          day: toPacificDay(run.at),
          others: team.size - 1,
          player: team.player,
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
