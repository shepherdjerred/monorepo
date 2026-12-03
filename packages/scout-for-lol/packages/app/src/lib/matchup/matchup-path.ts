import type { Lane } from "@scout-for-lol/data";

/**
 * Where the in-app Matchup page lives: one champion against another in a lane,
 * read from the first champion's side. Pages that list a matchup (the Champion
 * page's matchup rows, the Live lobby) link here. It mirrors the public site's
 * `/champions/<champion>/<lane>/vs/<opponent>`.
 */
export function matchupPath(
  championId: number,
  opponentChampionId: number,
  lane: Lane,
): string {
  return `/champions/${championId.toString()}/${lane}/vs/${opponentChampionId.toString()}`;
}
