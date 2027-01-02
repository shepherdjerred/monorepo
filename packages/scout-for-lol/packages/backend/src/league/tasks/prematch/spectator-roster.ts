import {
  type RawCurrentGameInfo,
  resolveQueueTypeFromGame,
  mayHavePartialRoster,
} from "@scout-for-lol/data";

/**
 * Whether a short roster is still filling, or is simply the roster.
 *
 * `gameLength` is negative during the loading screen and counts up once play
 * starts, so a positive value says the snapshot is as complete as Riot intends
 * to make it. The two cases look identical by participant count but
 * are not the same fact, and conflating them hides a real gap: Riot omits
 * bots from the Spectator roster entirely, so a custom played against nine of
 * them reports one participant for as long as the game lasts. Retrying that on
 * every 30-second tick is not waiting for anything.
 *
 * Both still defer — a one-participant payload cannot render a loading screen,
 * whose schema needs at least two players with someone on each side — but
 * telling them apart is what makes the difference visible instead of silent.
 */
export function rosterIsAsCompleteAsItWillGet(
  gameInfo: RawCurrentGameInfo,
): boolean {
  return gameInfo.gameLength >= 0;
}

/**
 * Whether a short roster is a custom that has started, and so is final.
 *
 * A custom is legitimately smaller than ten — 1v1 and 2v2 duels, 3v3s, any
 * ad-hoc size — so "fewer than ten" says nothing about whether it is still
 * loading. Play having started does ({@link rosterIsAsCompleteAsItWillGet}):
 * Riot has listed every human it ever will. With somebody on each side the
 * loading screen can render, so there is nothing left to wait for.
 *
 * A side holding only bots is empty here, because Riot never lists bots; that
 * case is the local client's to finish (`clientRosterCompletion`).
 */
export function isStartedCustomRosterFinal(
  gameInfo: RawCurrentGameInfo,
): boolean {
  if (!rosterIsAsCompleteAsItWillGet(gameInfo)) return false;
  const queueType = resolveQueueTypeFromGame(
    gameInfo.gameQueueConfigId,
    gameInfo.gameMode,
    gameInfo.gameType,
  );
  if (!mayHavePartialRoster(queueType)) return false;
  const teams = new Set(
    gameInfo.participants.map((participant) => participant.teamId),
  );
  return teams.has(100) && teams.has(200);
}
