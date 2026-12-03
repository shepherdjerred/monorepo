import type { RouterOutputs } from "#src/lib/query/trpc.ts";
import {
  liveFriends,
  type LiveGameData,
  type LiveParticipant,
} from "#src/lib/live/live-game.ts";

/** One friend's record on one champion: a row of `consumerChampion.compare`. */
export type FriendChampionRow =
  RouterOutputs["consumerChampion"]["compare"]["rows"][number];

/** The one friend a lobby panel can speak for: exactly one friend in the game. */
export function onlyLiveFriend(
  game: LiveGameData | undefined,
): LiveParticipant | undefined {
  if (game === undefined) return undefined;
  const friends = liveFriends(game);
  return friends.length === 1 ? friends[0] : undefined;
}

export type FriendRecordLine = {
  /** "Won 65% of 34 games." */
  record: string;
  /** "Ahead at 15 minutes in 62% of them."; none without lane data. */
  lane?: string;
};

function wholePercent(part: number, whole: number): string {
  return `${Math.round((part / whole) * 100).toString()}%`;
}

/**
 * How the friend does on the champion they are playing, over every game
 * Scout holds: "Won 65% of 34 games. Ahead at 15 minutes in 62% of them." The
 * lane line needs lane data, so it is left out while the lake has none; when
 * only some of the games have a 15:00 checkpoint it names how many.
 */
export function friendRecordLine(
  row: FriendChampionRow | undefined,
): FriendRecordLine | undefined {
  if (row === undefined || row.games === 0) return undefined;
  const games = `${row.games.toString()} ${row.games === 1 ? "game" : "games"}`;
  const record = `Won ${wholePercent(row.wins, row.games)} of ${games}.`;
  const lane = row.ahead15;
  if (lane === null || lane.games === 0) return { record };
  const of =
    lane.games === row.games
      ? "of them"
      : `of ${lane.games.toString()} ${lane.games === 1 ? "game" : "games"}`;
  return {
    record,
    lane: `Ahead at 15 minutes in ${wholePercent(lane.ahead, lane.games)} ${of}.`,
  };
}
