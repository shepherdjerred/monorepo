import { laneToString, type Lane } from "@scout-for-lol/data";
import {
  metaBracketLabel,
  metaQueueLabel,
} from "@scout-for-lol/data/meta/meta-labels.ts";
import { formatPercent } from "@scout-for-lol/design-system/domain/profile/win-rate-bar";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type PublicMatchupOutput =
  RouterOutputs["consumerChampion"]["publicMatchup"];
/** The matchup the public meta holds a figure for: its absence is `unavailable`. */
export type PublicMatchupData = Extract<
  PublicMatchupOutput,
  { status: "available" }
>;

type Edge = "champion" | "opponent" | "even";

/** Which side an interval is wholly on, or even when it spans 50%. */
function edgeOf(rate: { lower: number; upper: number }): Edge {
  if (rate.lower > 0.5) return "champion";
  return rate.upper < 0.5 ? "opponent" : "even";
}

export type PublicHero = {
  /** "Syndra has the edge." */
  lead: string;
  /** "Ahri wins 47.8% of 1,050 games against Syndra." */
  sub: string;
  /** "Mid lane, on patch 16.23, Ranked Solo/Duo, Emerald to Diamond." */
  context: string;
};

/**
 * What the public meta says about the matchup: who has the edge (named only
 * when the win-rate interval is wholly on one side of 50%), the win rate with
 * its game count, and the lane, patch, queue and rank bracket behind it.
 * Nothing while the public meta holds no figure for the pair.
 */
export function publicHero(
  matchup: PublicMatchupOutput | undefined,
  names: { champion: string; opponent: string },
  lane: Lane,
): PublicHero | undefined {
  if (matchup?.status !== "available") return undefined;
  const leads: Record<Edge, string> = {
    champion: `${names.champion} has the edge.`,
    opponent: `${names.opponent} has the edge.`,
    even: "Neither side has the edge.",
  };
  const { games, context } = matchup;
  return {
    lead: leads[edgeOf(matchup.winRate)],
    sub: `${names.champion} wins ${formatPercent(matchup.winRate.value * 100)} of ${games.toLocaleString("en-US")} ${games === 1 ? "game" : "games"} against ${names.opponent}.`,
    context: `${laneToString(lane)} lane, on patch ${context.patch}, ${metaQueueLabel(context.queue)}, ${metaBracketLabel(context.bracket)}.`,
  };
}
