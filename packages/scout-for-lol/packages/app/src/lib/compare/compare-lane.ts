import { LOW_SAMPLE_GAME_THRESHOLD } from "@scout-for-lol/data";
import type { CompareData, CompareSide } from "#src/lib/compare/compare.ts";

/** A difference this small, in percentage points, reads as the same rate. */
const SAME_RATE_POINTS = 3;
/** A difference under this, in percentage points, is "a little". */
const A_LITTLE_POINTS = 10;

type LaneSummary = Extract<CompareData["lane"], { status: "available" }>;

export type LaneRow = {
  side: "left" | "right";
  name: string;
  isYou: boolean;
  /** "Ahead in 11 of 19 lane games". */
  summary: string;
  /** Whole-number percent of the lane games with a 15:00 checkpoint. */
  percent: number;
  games: number;
  /** For assistive technology: "Northstar: ahead at 15 minutes in 58%". */
  label: string;
};

export type LanePanel = { lead: string | undefined; rows: LaneRow[] };

function laneRow(
  person: CompareSide,
  which: "left" | "right",
  tally: LaneSummary["left"],
): LaneRow | undefined {
  if (tally.games === 0) return undefined;
  const percent = Math.round((tally.ahead / tally.games) * 100);
  const gamesText = `${tally.games.toString()} lane ${tally.games === 1 ? "game" : "games"}`;
  return {
    side: which,
    name: person.alias,
    isYou: person.isYou,
    summary: `Ahead in ${tally.ahead.toString()} of ${gamesText}`,
    percent,
    games: tally.games,
    label: `${person.alias}: ahead at 15 minutes in ${percent.toString()}%`,
  };
}

function laneLead(rows: readonly [LaneRow, LaneRow]): string | undefined {
  const [left, right] = rows;
  // A comparison between two rates needs a sample each can stand on.
  if (
    left.games < LOW_SAMPLE_GAME_THRESHOLD ||
    right.games < LOW_SAMPLE_GAME_THRESHOLD
  ) {
    return undefined;
  }
  const gap = left.percent - right.percent;
  if (Math.abs(gap) < SAME_RATE_POINTS) {
    return "Both are ahead at 15 minutes about as often";
  }
  const ahead = gap > 0 ? left : right;
  const subject = ahead.isYou ? "You are" : `${ahead.name} is`;
  const degree = Math.abs(gap) < A_LITTLE_POINTS ? "a little more" : "more";
  return `${subject} ahead at 15 minutes ${degree} often`;
}

/**
 * Each person's "ahead at 15 minutes" over the games the recent form covers.
 * Nothing while the lake has no lane data yet, or when neither person has a
 * game with a 15:00 checkpoint.
 */
export function lanePanel(data: CompareData): LanePanel | undefined {
  if (data.lane.status === "unavailable") return undefined;
  const left = laneRow(data.left, "left", data.lane.left);
  const right = laneRow(data.right, "right", data.lane.right);
  const rows = [left, right].filter((row) => row !== undefined);
  if (rows.length === 0) return undefined;
  return {
    lead:
      left === undefined || right === undefined
        ? undefined
        : laneLead([left, right]),
    rows,
  };
}
