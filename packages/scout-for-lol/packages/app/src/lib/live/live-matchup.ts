import { getChampionById, type Lane } from "@scout-for-lol/data";
import {
  laneOf,
  laneOpponent,
  liveFriends,
  type LiveGameData,
  type LiveParticipant,
} from "#src/lib/live/live-game.ts";
import {
  aheadLine,
  recordLead,
  type MatchupOutput,
} from "#src/lib/matchup/matchup-page.ts";
import { sideTips, type TipSide } from "#src/lib/tips/tip-selection.ts";
import type { OutputTip } from "@scout-for-lol/data/tips/output/champion-tips.ts";

/** One champion of the lobby's matchup. */
export type LiveMatchupSide = {
  championId: number;
  /** The Data Dragon key, which names the generated tips file. */
  key: string;
  name: string;
};

/** A friend's champion against the champion in the same lane on the other team. */
export type LiveMatchup = {
  champion: LiveMatchupSide;
  opponent: LiveMatchupSide;
  lane: Lane;
};

function sideOf(participant: LiveParticipant): LiveMatchupSide | undefined {
  const entry = getChampionById(participant.championId);
  return entry === undefined
    ? undefined
    : { championId: entry.id, key: entry.key, name: entry.name };
}

/**
 * The matchup the lobby is about: the first friend, in lobby order, whose lane
 * is known and has exactly one player facing it. Undefined when no friend does,
 * or for a champion the registry does not know.
 */
export function liveMatchupOf(game: LiveGameData): LiveMatchup | undefined {
  for (const friend of liveFriends(game)) {
    const lane = laneOf(friend);
    const opposite = laneOpponent(game, friend);
    if (lane === null || opposite === undefined) continue;
    const champion = sideOf(friend);
    const opponent = sideOf(opposite);
    if (champion !== undefined && opponent !== undefined) {
      return { champion, opponent, lane };
    }
  }
  return undefined;
}

/**
 * The one tip the panel shows: the friend's champion's first tip for playing
 * into the opponent. Tips judged wrong and hidden are never shown; none when
 * the friend's champion has no file or no set for the pair.
 */
export function liveMatchupTip(
  matchup: LiveMatchup,
  file: TipSide["file"],
): OutputTip | undefined {
  return sideTips(
    { key: matchup.champion.key, name: matchup.champion.name, file },
    matchup.opponent,
    matchup.lane,
  )[0];
}

export type LiveLaneLine = { lead: string; sub?: string };

/**
 * How the lane has gone for the viewer's servers: the viewer's own record in
 * the matchup, else their friends', with how often they were ahead at 15
 * minutes. Undefined while the lane results are not in the lake yet, when the
 * read failed, or when nobody has played the matchup.
 */
export function liveLaneLine(
  matchup: MatchupOutput | undefined,
): LiveLaneLine | undefined {
  if (matchup?.status !== "available") return undefined;
  const [tally, who] =
    matchup.you.games > 0
      ? ([matchup.you, "you"] as const)
      : ([matchup.friends, "friends"] as const);
  if (tally.games === 0) return undefined;
  const ahead = aheadLine(tally);
  return {
    lead: recordLead(tally, who),
    ...(ahead === undefined ? {} : { sub: ahead }),
  };
}
