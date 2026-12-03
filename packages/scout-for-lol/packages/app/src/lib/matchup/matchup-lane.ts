import { formatPercent } from "@scout-for-lol/design-system/domain/profile/win-rate-bar";
import type { MatchupData } from "#src/lib/matchup/matchup-page.ts";

/** The z value of a 95% interval. */
const Z_95 = 1.96;

/**
 * The 95% Wilson interval of `successes` in `games`, in percent. It stays
 * inside 0 to 100 and widens honestly for a small sample.
 */
export function wilsonRange(
  successes: number,
  games: number,
): { low: number; high: number } {
  const rate = successes / games;
  const z2 = Z_95 * Z_95;
  const centre = (rate + z2 / (2 * games)) / (1 + z2 / games);
  const margin =
    (Z_95 * Math.sqrt((rate * (1 - rate)) / games + z2 / (4 * games * games))) /
    (1 + z2 / games);
  return {
    low: Math.max(0, centre - margin) * 100,
    high: Math.min(1, centre + margin) * 100,
  };
}

export type LaneModel = {
  /** "Syndra usually gets ahead". */
  lead: string;
  /** "Ahri is ahead at 15 minutes in your servers". */
  label: string;
  /** Percent of the games with a 15:00 checkpoint in which the champion was ahead. */
  aheadRate: number;
  range: { low: number; high: number };
  /** The games with a checkpoint: the figure's own count. */
  games: number;
};

function leadOf(
  ranges: {
    ahead: { low: number; high: number };
    behind: { low: number; high: number };
  },
  names: { champion: string; opponent: string },
): string {
  // Each side is named by its own interval: games that were even are neither
  // side getting ahead, so the opponent's edge cannot be read off the
  // champion's ahead rate falling short of half.
  if (ranges.ahead.low > 50) return `${names.champion} usually gets ahead`;
  return ranges.behind.low > 50
    ? `${names.opponent} usually gets ahead`
    : "Neither side usually gets ahead";
}

/**
 * The lane at 15 minutes for the viewer's servers: how often the champion was
 * ahead of its opponent over the games of everyone in scope that have a 15:00
 * checkpoint. A side is named only when its own interval, the share of games it
 * was ahead in, is wholly above half. Nothing when no game has a checkpoint.
 */
export function laneModel(matchup: MatchupData): LaneModel | undefined {
  const { ahead, even, behind } = matchup.standings;
  const games = ahead.games + even.games + behind.games;
  if (games === 0) return undefined;
  const range = wilsonRange(ahead.games, games);
  return {
    lead: leadOf(
      { ahead: range, behind: wilsonRange(behind.games, games) },
      {
        champion: matchup.champion.name,
        opponent: matchup.opponent.name,
      },
    ),
    label: `${matchup.champion.name} is ahead at 15 minutes in your servers`,
    aheadRate: (ahead.games / games) * 100,
    range,
    games,
  };
}

/** The percent span the lane's track covers: 30 to 70, wider when the range needs it. */
export function laneDomain(range: {
  low: number;
  high: number;
}): [number, number] {
  return [
    Math.max(0, Math.min(30, Math.floor(range.low) - 2)),
    Math.min(100, Math.max(70, Math.ceil(range.high) + 2)),
  ];
}

export function laneFigure(model: LaneModel): string {
  return formatPercent(model.aheadRate);
}

function played(wins: number, games: number): string {
  return `${wins.toString()} of ${games.toString()}`;
}

/**
 * What the lane says about the result, each fact with the games it rests on:
 * "Ahri won 4 of 5 when ahead at 15 minutes and 1 of 7 when behind." A side
 * nobody stood on is left out; an even lane is not a fact either way.
 */
export function laneFacts(matchup: MatchupData): string[] {
  const { ahead, behind } = matchup.standings;
  const name = matchup.champion.name;
  const parts = [
    ...(ahead.games === 0
      ? []
      : [`${played(ahead.wins, ahead.games)} when ahead at 15 minutes`]),
    ...(behind.games === 0
      ? []
      : [`${played(behind.wins, behind.games)} when behind`]),
  ];
  return parts.length === 0 ? [] : [`${name} won ${parts.join(" and ")}.`];
}
