import type { PersonId } from "@scout-for-lol/data";
export type CompareSideName = "left" | "right";

/** The Compare page for two players, by the ids their player pages use. */
export function comparePath(
  leftPlayerId: PersonId,
  rightPlayerId: PersonId,
): string {
  return `/compare/${leftPlayerId.toString()}/${rightPlayerId.toString()}`;
}

/** A player's page. */
export function playerPath(playerId: PersonId): string {
  return `/players/${playerId.toString()}`;
}

/** One game, as the player's own page shows it. */
export function matchPath(playerId: PersonId, matchId: string): string {
  return `${playerPath(playerId)}/matches/${matchId}`;
}
