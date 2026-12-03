import { laneToString, type Lane } from "@scout-for-lol/data";
import type { GameSentenceRowProps } from "@scout-for-lol/design-system/domain/rows/game-sentence-row";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type MatchupOutput = RouterOutputs["consumerChampion"]["matchup"];
/** The matchup the lake could answer: its absence is the `unavailable` case. */
export type MatchupData = Extract<MatchupOutput, { status: "available" }>;
export type MatchupTally = MatchupData["you"];
export type MatchupRecentGame = MatchupData["recent"][number];

const DAY_MS = 86_400_000;

/** "Mid lane", "Jungle lane": the one line of context the hero keeps. */
export function laneLine(lane: Lane): string {
  return `${laneToString(lane)} lane`;
}

/**
 * "2 days ago", "3 weeks ago", or the date for a game older than that, so an
 * old game's line does not change as the weeks pass.
 */
export function agoText(playedAtMs: number, nowMs: number): string {
  const days = Math.max(0, Math.floor((nowMs - playedAtMs) / DAY_MS));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days.toString()} days ago`;
  if (days < 60) return `${Math.floor(days / 7).toString()} weeks ago`;
  return new Date(playedAtMs).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** "Ahead at 15 minutes in 1 of 5": only the games that have a 15:00 frame count. */
export function aheadLine(tally: MatchupTally): string | undefined {
  const { games, ahead } = tally.ahead15;
  return games === 0
    ? undefined
    : `Ahead at 15 minutes in ${ahead.toString()} of ${games.toString()}.`;
}

/** "You've won 1 of 5", or "Friends have won 3 of 8". */
export function recordLead(tally: MatchupTally, who: "you" | "friends") {
  const record = `won ${tally.wins.toString()} of ${tally.games.toString()}`;
  return who === "you" ? `You've ${record}` : `Friends have ${record}`;
}

const STANDING_TEXT: Record<NonNullable<MatchupRecentGame["at15"]>, string> = {
  ahead: "ahead at 15 minutes",
  even: "even at 15 minutes",
  behind: "behind at 15 minutes",
};

/** "2 days ago, behind at 15 minutes"; just the time when there is no 15:00 frame. */
export function recentDetail(game: MatchupRecentGame, nowMs: number): string {
  const ago = agoText(game.playedAtMs, nowMs);
  return game.at15 === null ? ago : `${ago}, ${STANDING_TEXT[game.at15]}`;
}

/** What a game sentence row needs for one of the viewer's games in the matchup. */
export function recentRow(
  game: MatchupRecentGame,
  championId: number,
  nowMs: number,
): GameSentenceRowProps {
  return {
    result: game.win ? "win" : "loss",
    champion: championId,
    kda: { kills: game.kills, deaths: game.deaths, assists: game.assists },
    ...(game.lpDelta === null ? {} : { lpChange: game.lpDelta }),
    detail: recentDetail(game, nowMs),
  };
}
