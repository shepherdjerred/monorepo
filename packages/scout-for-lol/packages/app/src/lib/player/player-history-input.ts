import type { PersonRef } from "@scout-for-lol/data";
import type { PlayerProfileFilters } from "#src/lib/player/player-profile-filters.ts";

/** Games the feed reads, and how many it shows before "See all games". */
export const FEED_LIMIT = 20;

/** What `profileSummary` reads: the page's filters for one player. */
export function playerSummaryInput(
  playerId: PersonRef,
  filters: PlayerProfileFilters,
) {
  return {
    playerId,
    games: filters.games,
    ...(filters.queues === undefined ? {} : { queues: filters.queues }),
  };
}

/** What `matchHistory` reads: the newest games under the page's filters. */
export function playerHistoryInput(
  playerId: PersonRef,
  filters: PlayerProfileFilters,
) {
  return {
    playerId,
    limit: FEED_LIMIT,
    games: filters.games,
    ...(filters.queues === undefined ? {} : { queues: filters.queues }),
  };
}
