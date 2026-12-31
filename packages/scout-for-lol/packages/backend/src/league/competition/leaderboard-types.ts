import type { CachedLeaderboard, CompetitionId } from "@scout-for-lol/data";
import type { LeaderboardEntry } from "#src/league/competition/processors/types.ts";

/**
 * A leaderboard entry once ranks have been assigned.
 *
 * The ranking helper consumes it and the leaderboard imports that helper back.
 */

export type RankedLeaderboardEntry = LeaderboardEntry & {
  rank: number;
};

/** A rank competition's players with no rank, by {@link CachedLeaderboard}. */
export type UnrankedPlayers = NonNullable<CachedLeaderboard["unrecorded"]>;

/** Everyone in a competition: the ones with a score, ranked, and the others. */
export type Standings = {
  entries: RankedLeaderboardEntry[];
  unrecorded: UnrankedPlayers;
};

/** Standings as they are stored, for the pages and Explore to read. */
export function cachedStandings(
  competitionId: CompetitionId,
  { entries, unrecorded }: Standings,
  calculatedAt: Date,
): CachedLeaderboard {
  return {
    version: "v1",
    competitionId,
    calculatedAt: calculatedAt.toISOString(),
    entries,
    ...(unrecorded.length === 0 ? {} : { unrecorded }),
  };
}
