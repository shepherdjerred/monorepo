import {
  LOW_SAMPLE_GAME_THRESHOLD,
  championNameToDisplayName,
} from "@scout-for-lol/data";
import type { GameResult } from "@scout-for-lol/design-system/domain/profile/result-strip";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";
import {
  rankHeadline,
  rankLpLine,
  rankTrack,
  type RankedSide,
  type RankTrack,
} from "#src/lib/compare/compare-rank.ts";

export type CompareData = RouterOutputs["consumerPlayer"]["compare"];
export type CompareSide = CompareData["left"];

/** Whole-number percent: 12 of 20 is 60. */
export function percentOf(wins: number, games: number): number {
  return Math.round((wins / games) * 100);
}

function plural(count: number, noun: string): string {
  return `${count.toString()} ${noun}${count === 1 ? "" : "s"}`;
}

function countWord(count: number): string {
  return count === 1 ? "one" : count.toString();
}

/** "You" for the viewer's side, the alias for anyone else. */
export function sideName(side: CompareSide): string {
  return side.isYou ? "You" : side.alias;
}

/** "You and RiverQuartz": the viewer first when they are one of the two. */
export function compareTitle(data: CompareData): string {
  const [first, second] = data.right.isYou
    ? [data.right, data.left]
    : [data.left, data.right];
  return `${sideName(first)} and ${second.alias}`;
}

function rankedSide(side: CompareSide): RankedSide | undefined {
  return side.rank === null
    ? undefined
    : { name: side.alias, isYou: side.isYou, rank: side.rank };
}

function bothRanked(data: CompareData): [RankedSide, RankedSide] | undefined {
  const left = rankedSide(data.left);
  const right = rankedSide(data.right);
  return left === undefined || right === undefined ? undefined : [left, right];
}

/** "Won 6 of 9 on the same team". */
export function togetherLine(data: CompareData): string {
  return `Won ${data.together.wins.toString()} of ${data.together.games.toString()} on the same team`;
}

/**
 * The hero's sentence: how far apart the two ranks are, then how they have
 * done together. Either half is left out when there is nothing to say.
 */
export function compareLead(data: CompareData): string {
  const ranks = bothRanked(data);
  const together = data.together.games === 0 ? [] : [togetherSentence(data)];
  return [
    ...(ranks === undefined ? [] : [`${rankHeadline(...ranks)}.`]),
    ...together,
  ].join(" ");
}

function togetherSentence(data: CompareData): string {
  const { games, wins } = data.together;
  const subject = data.left.isYou || data.right.isYou ? "You've" : "They've";
  return `${subject} won ${wins.toString()} of ${games.toString()} together.`;
}

export type RankPanel = { lead: string; track: RankTrack | undefined };

/** The rank panel, or nothing while either person has no rank on record. */
export function rankPanel(data: CompareData): RankPanel | undefined {
  const ranks = bothRanked(data);
  return ranks === undefined
    ? undefined
    : { lead: rankLpLine(...ranks), track: rankTrack(...ranks) };
}

export type FormRow = {
  side: "left" | "right";
  name: string;
  isYou: boolean;
  /** "Won 12 of 20". */
  summary: string;
  games: number;
  wins: number;
};

function formRow(
  side: CompareSide,
  which: "left" | "right",
): FormRow | undefined {
  if (side.form === null) return undefined;
  return {
    side: which,
    name: side.alias,
    isYou: side.isYou,
    summary: `Won ${side.form.wins.toString()} of ${side.form.games.toString()}`,
    games: side.form.games,
    wins: side.form.wins,
  };
}

/** Each person's last games as a count of wins and losses, not in order. */
export function tallyResults(wins: number, games: number): GameResult[] {
  return [
    ...Array.from({ length: wins }, (): GameResult => "win"),
    ...Array.from({ length: games - wins }, (): GameResult => "loss"),
  ];
}

function formLead(rows: readonly [FormRow, FormRow]): string | undefined {
  const [left, right] = rows;
  if (left.games !== right.games) return undefined;
  const lead = left.wins - right.wins;
  if (lead === 0) {
    return `Both won ${left.wins.toString()} of the last ${left.games.toString()}`;
  }
  const ahead = lead > 0 ? left : right;
  return `${ahead.isYou ? "You" : ahead.name} won ${countWord(Math.abs(lead))} more of the last ${left.games.toString()}`;
}

export type LatelyPanel = { lead: string | undefined; rows: FormRow[] };

/** Recent form for each person who has any; nothing when neither does. */
export function latelyPanel(data: CompareData): LatelyPanel | undefined {
  const left = formRow(data.left, "left");
  const right = formRow(data.right, "right");
  const rows = [left, right].filter((row) => row !== undefined);
  if (rows.length === 0) return undefined;
  return {
    lead:
      left === undefined || right === undefined
        ? undefined
        : formLead([left, right]),
    rows,
  };
}

export type TogetherPanel = {
  lead: string;
  /** Oldest first, as the result strip reads them. */
  results: GameResult[];
  label: string;
  /** "See those 9 games", or the newest twenty when there are more. */
  seeAll: string;
  matches: CompareData["together"]["matches"];
};

/** Games on the same team, or nothing when they never played together. */
export function togetherPanel(data: CompareData): TogetherPanel | undefined {
  const { games, wins, matches } = data.together;
  if (games === 0) return undefined;
  const losses = games - wins;
  const results = matches
    .toReversed()
    .map((match): GameResult => (match.win ? "win" : "loss"));
  return {
    lead: togetherLine(data),
    results,
    label: `${plural(games, "game")} together: ${plural(wins, "win")} and ${losses.toString()} ${losses === 1 ? "loss" : "losses"}.`,
    seeAll:
      matches.length < games
        ? `See the latest ${matches.length.toString()} games`
        : `See ${games === 1 ? "that game" : `those ${games.toString()} games`}`,
    matches,
  };
}

export type AgainstPanel = {
  /** "3 games on opposite teams." */
  sub: string;
  left: { name: string; isYou: boolean; wins: number };
  right: { name: string; isYou: boolean; wins: number };
  label: string;
};

/** The score between them, or nothing when they have never met. */
export function againstPanel(data: CompareData): AgainstPanel | undefined {
  if (data.against.length === 0) return undefined;
  const leftWins = data.against.filter((game) => game.winner === "left").length;
  const rightWins = data.against.length - leftWins;
  return {
    sub: `${plural(data.against.length, "game")} on opposite teams.`,
    left: { name: data.left.alias, isYou: data.left.isYou, wins: leftWins },
    right: { name: data.right.alias, isYou: data.right.isYou, wins: rightWins },
    label: `${data.left.alias} ${leftWins.toString()}, ${data.right.alias} ${rightWins.toString()}.`,
  };
}

export type ChampionBar = {
  side: "left" | "right";
  name: string;
  isYou: boolean;
  percent: number;
  games: number;
  /** The game count is too small for the rate to mean much. */
  smallSample: boolean;
  /** For assistive technology: "Northstar: 61%, 41 games". */
  label: string;
};

function championBar(
  side: CompareSide,
  which: "left" | "right",
  tally: { games: number; wins: number },
): ChampionBar {
  const percent = percentOf(tally.wins, tally.games);
  return {
    side: which,
    name: side.alias,
    isYou: side.isYou,
    percent,
    games: tally.games,
    smallSample: tally.games < LOW_SAMPLE_GAME_THRESHOLD,
    label: `${side.alias}: ${percent.toString()}%, ${plural(tally.games, "game")}`,
  };
}

export type ChampionRow = {
  championId: number;
  name: string;
  bars: [ChampionBar, ChampionBar];
};

/** The champions both play, each with both people's rate and games. */
export function championRows(data: CompareData): ChampionRow[] {
  return data.champions.map((champion) => ({
    championId: champion.championId,
    name: championNameToDisplayName(champion.championName),
    bars: [
      championBar(data.left, "left", champion.left),
      championBar(data.right, "right", champion.right),
    ],
  }));
}
