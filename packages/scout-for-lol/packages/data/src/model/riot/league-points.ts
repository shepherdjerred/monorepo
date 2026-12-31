import { match, P } from "ts-pattern";
import { z } from "zod";
import {
  divisionToString,
  numberOfDivisions,
  type Division,
} from "#src/model/riot/division.ts";
import { TierSchema, type Tier } from "#src/model/riot/tier.ts";
import type { Region } from "#src/model/riot/league-account.ts";
import { rankResetBetween } from "#src/seasons.ts";
import { startCase } from "#src/util.ts";

/**
 * The part of a `Rank` the ladder maths reads. Declared here, not imported from
 * `rank.ts`, because `rank.ts` imports this module.
 */
type RankLike = {
  division: Division;
  tier: Tier;
  lp: number;
  // Present on a full `Rank`; accepted so rank literals still type-check here.
  wins?: number;
  losses?: number;
};

export type LeaguePoints = z.infer<typeof LeaguePointsSchema>;
export const LeaguePointsSchema = z.number().brand("League Points");

export const leaguePointsPerDivision = 100;

export function rankToLeaguePoints(rank: RankLike | undefined): LeaguePoints {
  if (rank === undefined) {
    return LeaguePointsSchema.parse(0);
  }

  const divisionLp =
    (numberOfDivisions - rank.division) * leaguePointsPerDivision;
  const tierLp = tierToLeaguePoints(rank.tier);
  return LeaguePointsSchema.parse(divisionLp + tierLp + rank.lp);
}

/** A rank with the season's game totals, and when Riot was asked for it. */
export type RankAt = {
  rank: RankLike & { wins: number; losses: number };
  at: Date;
};

/**
 * Where a rank sits on one continuous ladder, for measuring a climb.
 *
 * Iron through Diamond are the ordinary 100 LP divisions. Master, Grandmaster
 * and Challenger have no divisions and share one LP count, which carries on
 * from the top of Diamond, so all three are Master's floor plus their LP. A
 * player who is promoted to Grandmaster by the daily cutoff has not moved.
 *
 * Use {@link rankToLeaguePoints} to put ranks in order; it keeps the three
 * tiers apart, so a difference between two of its values is not a climb.
 */
export function ladderPoints(rank: RankLike): LeaguePoints {
  return MASTER_PLUS.has(rank.tier)
    ? LeaguePointsSchema.parse(tierToLeaguePoints("master") + rank.lp)
    : rankToLeaguePoints(rank);
}

/** LP between two ranks known to have no ranked reset between them. */
export function ladderPointsBetween(from: RankLike, to: RankLike): number {
  return ladderPoints(to) - ladderPoints(from);
}

/**
 * LP gained (or lost, when negative) from one rank to a later one in the same
 * queue. Promotions, demotions, rank decay and any games in between are all in
 * it: it is where the player stands now minus where they stood.
 *
 * `null` when the two ranks state no climb: either side is unranked, or Riot
 * may have reset the rank between them. A reset is known by its window in
 * `SEASONS`. A lower game total backs that up, since a season never loses
 * games: it catches a reset whose window is wrong or missing, but only for
 * someone who had played more games before it than since.
 *
 * Give the account's `region` wherever the change decides a result: servers
 * reset up to a day apart, and without it any of them may have.
 */
export function ladderPointsChange(
  previous: RankAt | undefined,
  next: RankAt | undefined,
  region?: Region,
): number | null {
  if (previous === undefined || next === undefined) return null;
  const from = previous.rank;
  const to = next.rank;
  if (to.wins + to.losses < from.wins + from.losses) return null;
  const wasMasterOrAbove = isMasterOrAbove(from.tier);
  if (rankResetBetween(previous.at, next.at, wasMasterOrAbove, region)) {
    return null;
  }
  return ladderPointsBetween(from, to);
}

export function isMasterOrAbove(tier: Tier): boolean {
  return MASTER_PLUS.has(tier);
}

export function tierToOrdinal(tier: Tier): number {
  return match(tier)
    .with("iron", () => 0)
    .with("bronze", () => 1)
    .with("silver", () => 2)
    .with("gold", () => 3)
    .with("platinum", () => 4)
    .with("emerald", () => 5)
    .with("diamond", () => 6)
    .with("master", () => 7)
    .with("grandmaster", () => 8)
    .with("challenger", () => 9)
    .exhaustive();
}

function tierToLeaguePoints(tier: Tier): LeaguePoints {
  const multiplier = tierToOrdinal(tier);
  return LeaguePointsSchema.parse(
    multiplier * numberOfDivisions * leaguePointsPerDivision,
  );
}

export function lpDiffToString(input: number): string {
  return match(input)
    .with(P.number.negative(), () => `${input.toLocaleString()} LP`)
    .with(0, () => "0 LP")
    .with(P.number.positive(), () => `+${input.toLocaleString()} LP`)
    .run();
}

const MASTER_PLUS = new Set<Tier>(["master", "grandmaster", "challenger"]);
const DIVISION_FLOORS: readonly Division[] = [4, 3, 2, 1];
/**
 * Master+ LP is unbounded, so a 400-LP stride would make Master 400 occupy
 * the same number as Grandmaster 0. Chart space keeps each Master+ tier in
 * its own band so the recorded tier stays visible.
 */
export const masterPlusChartStride = 10_000;

function floorRank(tier: Tier, division: Division): RankLike {
  return { tier, division, lp: 0 };
}

/**
 * Numeric Y for a rank-history chart. Iron through Diamond reuse the
 * competition ladder. Master+ uses {@link masterPlusChartStride} so a high
 * Master LP cannot be drawn or labeled as Grandmaster or Challenger.
 */
export function rankToChartPoints(rank: RankLike): number {
  if (!MASTER_PLUS.has(rank.tier)) {
    return rankToLeaguePoints(rank);
  }
  const masterFloor = rankToLeaguePoints(floorRank("master", 1));
  const offset =
    (tierToOrdinal(rank.tier) - tierToOrdinal("master")) *
    masterPlusChartStride;
  return masterFloor + offset + rank.lp;
}

/**
 * Division-floor ladder ticks for a rank axis. Master+ has no divisions, so
 * each of those tiers is a single tick at 0 LP in chart space.
 */
export function rankLadderAxisTicks(): {
  leaguePoints: number;
  label: string;
}[] {
  const ticks: { leaguePoints: number; label: string }[] = [];
  for (const tier of TierSchema.options) {
    if (MASTER_PLUS.has(tier)) {
      ticks.push({
        leaguePoints: rankToChartPoints(floorRank(tier, 1)),
        label: startCase(tier),
      });
      continue;
    }
    for (const division of DIVISION_FLOORS) {
      ticks.push({
        leaguePoints: rankToChartPoints(floorRank(tier, division)),
        label: `${startCase(tier)} ${divisionToString(division)}`,
      });
    }
  }
  return ticks;
}

export function leaguePointsToRankLabel(leaguePoints: number): string {
  const ticks = rankLadderAxisTicks();
  const first = ticks[0];
  if (first === undefined) {
    throw new Error("Rank ladder has no axis ticks");
  }
  let chosen = first;
  for (const tick of ticks) {
    if (tick.leaguePoints <= leaguePoints) {
      chosen = tick;
    }
  }
  return chosen.label;
}
