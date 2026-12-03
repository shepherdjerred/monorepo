import {
  DivisionSchema,
  divisionToString,
  type Rank,
} from "@scout-for-lol/data";
import { rankLabel } from "#src/lib/live/live-game.ts";

const TIERS: readonly Rank["tier"][] = [
  "iron",
  "bronze",
  "silver",
  "gold",
  "platinum",
  "emerald",
  "diamond",
  "master",
  "grandmaster",
  "challenger",
];

const DIVISIONS_PER_TIER = 4;
const LP_PER_DIVISION = 100;

/** The most divisions one track spans before it stops saying anything. */
const MAX_TRACK_DIVISIONS = 4;

function tierIndex(rank: Rank): number {
  return TIERS.indexOf(rank.tier);
}

function isApex(rank: Rank): boolean {
  return tierIndex(rank) >= TIERS.indexOf("master");
}

/**
 * Which division of the whole ladder a rank sits in, counting up from Iron IV.
 * Master and above are one ladder of LP with no divisions.
 */
function divisionIndex(rank: Rank): number | undefined {
  return isApex(rank)
    ? undefined
    : tierIndex(rank) * DIVISIONS_PER_TIER +
        (DIVISIONS_PER_TIER - rank.division);
}

/** Negative when `left` is behind `right`, positive when ahead. */
function compareRanks(left: Rank, right: Rank): number {
  return (
    tierIndex(left) - tierIndex(right) ||
    (divisionIndex(left) ?? 0) - (divisionIndex(right) ?? 0) ||
    left.lp - right.lp
  );
}

/** LP between two ranks, when the ladder between them is made of LP. */
function lpBetween(ahead: Rank, behind: Rank): number | undefined {
  const aheadDivision = divisionIndex(ahead);
  const behindDivision = divisionIndex(behind);
  if (aheadDivision !== undefined && behindDivision !== undefined) {
    return (
      (aheadDivision - behindDivision) * LP_PER_DIVISION + ahead.lp - behind.lp
    );
  }
  return ahead.tier === behind.tier ? ahead.lp - behind.lp : undefined;
}

function countWord(count: number, noun: string): string {
  const words: Record<number, string> = { 1: "one", 2: "two", 3: "three" };
  return `${words[count] ?? count.toString()} ${noun}${count === 1 ? "" : "s"}`;
}

export type RankedSide = { name: string; isYou: boolean; rank: Rank };

function subject(side: RankedSide): { name: string; verb: string } {
  return side.isYou
    ? { name: "You", verb: "are" }
    : { name: side.name, verb: "is" };
}

/** Both ranks, best first, and whether they are level. */
function ordered(
  left: RankedSide,
  right: RankedSide,
): { ahead: RankedSide; behind: RankedSide } | undefined {
  const order = compareRanks(left.rank, right.rank);
  if (order === 0) return undefined;
  return order > 0
    ? { ahead: left, behind: right }
    : { ahead: right, behind: left };
}

function levelLine(side: RankedSide): string {
  return `Level at ${rankLabel(side.rank)}, ${side.rank.lp.toString()} LP`;
}

/**
 * Who is ahead and by how much, in divisions: "RiverQuartz is one division
 * ahead". Divisions are counted on the ladder, so Emerald II to Emerald I is
 * one however many LP apart. Within a division it is LP; at Master and above
 * it is LP or, across tiers, the tier.
 */
export function rankHeadline(left: RankedSide, right: RankedSide): string {
  const placed = ordered(left, right);
  if (placed === undefined) return levelLine(left);
  const { ahead, behind } = placed;
  const who = subject(ahead);
  const aheadDivision = divisionIndex(ahead.rank);
  const behindDivision = divisionIndex(behind.rank);
  const gap =
    aheadDivision === undefined || behindDivision === undefined
      ? undefined
      : aheadDivision - behindDivision;
  if (gap !== undefined && gap > 0) {
    return `${who.name} ${who.verb} ${countWord(gap, "division")} ahead`;
  }
  const lp = lpBetween(ahead.rank, behind.rank);
  return lp === undefined
    ? `${who.name} ${who.verb} ahead at ${rankLabel(ahead.rank)}`
    : `${who.name} ${who.verb} ${lp.toString()} LP ahead`;
}

/** The same gap in LP wherever the ladder allows it: "RiverQuartz is 58 LP ahead". */
export function rankLpLine(left: RankedSide, right: RankedSide): string {
  const placed = ordered(left, right);
  if (placed === undefined) return levelLine(left);
  const lp = lpBetween(placed.ahead.rank, placed.behind.rank);
  if (lp === undefined) return rankHeadline(left, right);
  const who = subject(placed.ahead);
  return `${who.name} ${who.verb} ${lp.toString()} LP ahead`;
}

export type RankTrack = {
  /** The divisions the track covers, lowest first. */
  divisions: string[];
  /** Where each division starts after the first, as a percent of the track. */
  ticks: number[];
  /** Each person's place on the track, as a percent. */
  pins: { side: "left" | "right"; percent: number; lp: number }[];
  /** The stretch between the two pins. */
  gap: { from: number; width: number };
};

function divisionName(index: number): string {
  const tier = TIERS[Math.floor(index / DIVISIONS_PER_TIER)];
  if (tier === undefined) {
    throw new Error(`No tier for division index ${index.toString()}`);
  }
  const division = DivisionSchema.parse(
    DIVISIONS_PER_TIER - (index % DIVISIONS_PER_TIER),
  );
  return `${tier.charAt(0).toUpperCase()}${tier.slice(1)} ${divisionToString(division)}`;
}

/**
 * One track with both people on it, the divisions between them laid end to
 * end. Only drawn when both are below Master and no more than four divisions
 * apart; further than that the pins stop telling you anything.
 */
export function rankTrack(
  left: RankedSide,
  right: RankedSide,
): RankTrack | undefined {
  const leftDivision = divisionIndex(left.rank);
  const rightDivision = divisionIndex(right.rank);
  if (leftDivision === undefined || rightDivision === undefined) {
    return undefined;
  }
  const lowest = Math.min(leftDivision, rightDivision);
  const count = Math.abs(leftDivision - rightDivision) + 1;
  if (count > MAX_TRACK_DIVISIONS) return undefined;
  const place = (side: RankedSide, division: number): number =>
    Math.round(
      ((division -
        lowest +
        Math.min(side.rank.lp, LP_PER_DIVISION) / LP_PER_DIVISION) /
        count) *
        100 *
        100,
    ) / 100;
  const pins = [
    {
      side: "left" as const,
      percent: place(left, leftDivision),
      lp: left.rank.lp,
    },
    {
      side: "right" as const,
      percent: place(right, rightDivision),
      lp: right.rank.lp,
    },
  ];
  const [first, second] = pins.toSorted((a, b) => a.percent - b.percent);
  if (first === undefined || second === undefined) {
    throw new Error("A track has two pins");
  }
  return {
    divisions: Array.from({ length: count }, (_, offset) =>
      divisionName(lowest + offset),
    ),
    ticks: Array.from(
      { length: count - 1 },
      (_, index) => ((index + 1) / count) * 100,
    ),
    pins,
    gap: { from: first.percent, width: second.percent - first.percent },
  };
}
